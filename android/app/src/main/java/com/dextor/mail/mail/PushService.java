package com.dextor.mail.mail;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.dextor.mail.R;
import com.sun.mail.imap.IMAPFolder;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

import javax.mail.Folder;
import javax.mail.MessagingException;
import javax.mail.Store;

/**
 * Foreground service that keeps an IMAP IDLE connection per account so new mail
 * notifications arrive within seconds. Falls back to 2-minute polling when the
 * server does not support IDLE.
 */
public class PushService extends Service {
    public static final String ACTION_RESTART = "com.dextor.mail.PUSH_RESTART";
    private static final int NOTIF_ID = 4242;

    private final List<Watcher> watchers = new ArrayList<>();

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notifier.ensureChannels(this);
        Notification n = new NotificationCompat.Builder(this, Notifier.CH_SERVICE)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setContentTitle("Instant email push is on")
                .setContentText("Listening for new mail")
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setOngoing(true)
                .setContentIntent(Notifier.openIntent(this, null, null, 0))
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIF_ID, n);
        }
        restartWatchers();
        return START_STICKY;
    }

    private synchronized void restartWatchers() {
        stopWatchers();
        for (JSONObject a : AccountStore.accounts(this)) {
            if (!a.optBoolean("notify", true)) continue;
            Watcher w = new Watcher(getApplicationContext(), a);
            watchers.add(w);
            w.start();
        }
        // HeartbeatReceiver restarts the watchers every 9 min, even during sleep.
    }

    private synchronized void stopWatchers() {
        for (Watcher w : watchers) w.shutdown();
        watchers.clear();
    }

    @Override
    public void onDestroy() {
        stopWatchers();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) { return null; }

    static boolean online(Context ctx) {
        ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
        if (cm == null) return true;
        NetworkCapabilities caps = cm.getNetworkCapabilities(cm.getActiveNetwork());
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    /** One thread per account running the IDLE loop. */
    static class Watcher extends Thread {
        private final Context ctx;
        private final JSONObject account;
        private volatile boolean running = true;
        private volatile Store store;
        private volatile IMAPFolder inbox;

        Watcher(Context ctx, JSONObject account) {
            super("idle-" + account.optString("email"));
            this.ctx = ctx;
            this.account = account;
            setDaemon(true);
        }

        void shutdown() {
            running = false;
            interrupt();
            Store s = store;
            if (s != null) new Thread(() -> { try { s.close(); } catch (Exception ignored) {} }).start();
        }

        @Override
        public void run() {
            long backoff = 15_000;
            while (running) {
                try {
                    if (!online(ctx)) { Thread.sleep(30_000); continue; }
                    store = MailClient.connect(account);
                    inbox = (IMAPFolder) store.getFolder("INBOX");
                    inbox.open(Folder.READ_ONLY);
                    MailClient.checkNewMail(ctx, account, store);
                    backoff = 15_000;
                    boolean idleSupported = true;
                    while (running && inbox.isOpen()) {
                        if (idleSupported) {
                            try {
                                inbox.idle(true);
                            } catch (MessagingException e) {
                                String m = String.valueOf(e.getMessage()).toLowerCase();
                                if (m.contains("idle not supported")) idleSupported = false;
                                else throw e;
                            }
                        } else {
                            Thread.sleep(120_000);
                        }
                        if (!running) break;
                        PowerManager.WakeLock lock = HeartbeatReceiver.wakeLock(ctx);
                        try {
                            MailClient.checkNewMail(ctx, account, store);
                        } finally {
                            lock.release();
                        }
                    }
                } catch (InterruptedException ie) {
                    break;
                } catch (Exception e) {
                    // Connection dropped or login failed: back off and retry.
                    try { Thread.sleep(backoff); } catch (InterruptedException ie) { break; }
                    backoff = Math.min(backoff * 2, 5 * 60_000);
                } finally {
                    MailClient.closeQuietly(inbox);
                    inbox = null;
                    if (store != null) try { store.close(); } catch (Exception ignored) {}
                    store = null;
                }
            }
        }
    }
}
