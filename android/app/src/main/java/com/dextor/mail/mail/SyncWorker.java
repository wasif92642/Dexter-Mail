package com.dextor.mail.mail;

import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

/** Periodic background check for new mail (works even when the app is closed). */
public class SyncWorker extends Worker {
    private static final String PERIODIC = "dexter_mail_sync";
    private static final String ONCE = "dexter_mail_sync_now";

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        for (JSONObject a : AccountStore.accounts(ctx)) {
            if (!a.optBoolean("notify", true)) continue;
            try {
                MailClient.checkNewMail(ctx, a, null);
            } catch (Exception ignored) {
                // One bad account must not block the others; retried next period.
            }
        }
        return Result.success();
    }

    static Constraints constraints() {
        return new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
    }

    /** Applies the current sync settings: schedules/cancels periodic work and the push service. */
    public static void apply(Context ctx) {
        Context app = ctx.getApplicationContext();
        WorkManager wm = WorkManager.getInstance(app);
        boolean enabled = AccountStore.syncEnabled(app) && !AccountStore.accounts(app).isEmpty();
        if (enabled) {
            int minutes = Math.max(15, AccountStore.syncInterval(app));
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(SyncWorker.class, minutes, TimeUnit.MINUTES)
                    .setConstraints(constraints()).build();
            wm.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, req);
            HeartbeatReceiver.schedule(app, AccountStore.realtime(app) ? 9 : minutes);
        } else {
            wm.cancelUniqueWork(PERIODIC);
            HeartbeatReceiver.cancel(app);
        }

        Intent svc = new Intent(app, PushService.class);
        if (enabled && AccountStore.realtime(app)) {
            svc.setAction(PushService.ACTION_RESTART);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) app.startForegroundService(svc);
                else app.startService(svc);
            } catch (Exception ignored) {
                // Starting a foreground service from the background can be refused; the periodic worker still runs.
            }
        } else {
            app.stopService(svc);
        }
    }

    public static void runNow(Context ctx) {
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(SyncWorker.class).setConstraints(constraints()).build();
        WorkManager.getInstance(ctx.getApplicationContext()).enqueueUniqueWork(ONCE, ExistingWorkPolicy.REPLACE, req);
    }
}
