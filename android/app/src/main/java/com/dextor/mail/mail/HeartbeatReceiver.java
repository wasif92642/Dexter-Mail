package com.dextor.mail.mail;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

/**
 * Alarm that still fires while the phone sleeps (Doze). An IDLE connection can die
 * silently during sleep or a network change, and in-process timers are paused then,
 * so each beat checks for mail on a fresh connection and rebuilds the IDLE watchers.
 */
public class HeartbeatReceiver extends BroadcastReceiver {

    /** Arms the next beat, replacing any pending one. */
    static void schedule(Context ctx, int minutes) {
        AlarmManager am = ctx.getSystemService(AlarmManager.class);
        if (am == null) return;
        long at = SystemClock.elapsedRealtime() + TimeUnit.MINUTES.toMillis(minutes);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, intent(ctx));
        } else {
            am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, intent(ctx));
        }
    }

    static void cancel(Context ctx) {
        AlarmManager am = ctx.getSystemService(AlarmManager.class);
        if (am != null) am.cancel(intent(ctx));
    }

    private static PendingIntent intent(Context ctx) {
        return PendingIntent.getBroadcast(ctx, 0, new Intent(ctx, HeartbeatReceiver.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Keeps the CPU awake while mail is fetched. Released by the caller or after the timeout. */
    static PowerManager.WakeLock wakeLock(Context ctx) {
        PowerManager.WakeLock lock = ctx.getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "dextor:mailcheck");
        lock.setReferenceCounted(false);
        lock.acquire(60_000);
        return lock;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        Context app = context.getApplicationContext();
        PendingResult pending = goAsync();
        PowerManager.WakeLock lock = wakeLock(app);
        Thread check = new Thread(() -> {
            try {
                SyncWorker.apply(app); // re-arms this alarm and reconnects instant push
                for (JSONObject a : AccountStore.accounts(app)) {
                    if (!a.optBoolean("notify", true)) continue;
                    try { MailClient.checkNewMail(app, a, null); } catch (Exception ignored) {}
                }
            } finally {
                lock.release();
            }
        });
        check.start();
        new Thread(() -> {
            // A broadcast must finish quickly; the wake lock covers a slower check.
            try { check.join(9_000); } catch (InterruptedException ignored) {}
            pending.finish();
        }).start();
    }
}
