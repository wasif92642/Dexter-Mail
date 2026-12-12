package com.dextor.mail.mail;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.RemoteInput;
import androidx.core.content.ContextCompat;

import com.dextor.mail.MainActivity;
import com.dextor.mail.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class Notifier {
    public static final String CH_MAIL = "new_mail";
    public static final String CH_SERVICE = "push_service";
    public static final String CH_QUIET = "quiet_mail";
    public static final String CH_TASKS = "reminders";
    public static final String EXTRA_SCREEN = "dexter_screen";
    public static final String EXTRA_ACCOUNT = "dexter_accountId";
    public static final String EXTRA_FOLDER = "dexter_folder";
    public static final String EXTRA_UID = "dexter_uid";

    private Notifier() {}

    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        NotificationChannel mail = new NotificationChannel(CH_MAIL, "New email", NotificationManager.IMPORTANCE_HIGH);
        mail.setDescription("Pop-up alerts for new messages");
        mail.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        mail.enableVibration(true);
        mail.setVibrationPattern(new long[]{0, 250, 120, 250});
        mail.enableLights(true);
        mail.setLightColor(Color.rgb(99, 102, 241));
        mail.setShowBadge(true);
        mail.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
        nm.createNotificationChannel(mail);

        NotificationChannel quiet = new NotificationChannel(CH_QUIET, "Quiet email", NotificationManager.IMPORTANCE_LOW);
        quiet.setDescription("New mail during quiet hours or from non-VIP senders (no sound, no pop-up)");
        quiet.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(quiet);

        NotificationChannel tasks = new NotificationChannel(CH_TASKS, "Reminders", NotificationManager.IMPORTANCE_HIGH);
        tasks.setDescription("Task reminders, follow-ups and the morning briefing");
        tasks.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        tasks.enableVibration(true);
        nm.createNotificationChannel(tasks);

        NotificationChannel svc = new NotificationChannel(CH_SERVICE, "Instant push connection", NotificationManager.IMPORTANCE_MIN);
        svc.setDescription("Shown while instant push is enabled");
        svc.setShowBadge(false);
        nm.createNotificationChannel(svc);
    }

    static boolean allowed(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        return NotificationManagerCompat.from(ctx).areNotificationsEnabled();
    }

    static int idFor(String accountId, long uid) { return (accountId + ":" + uid).hashCode(); }

    static PendingIntent openIntent(Context ctx, String accountId, String folder, long uid) {
        Intent i = new Intent(ctx, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (accountId != null) {
            i.putExtra(EXTRA_ACCOUNT, accountId);
            i.putExtra(EXTRA_FOLDER, folder);
            i.putExtra(EXTRA_UID, uid);
        }
        int req = accountId == null ? 0 : idFor(accountId, uid);
        return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static PendingIntent actionIntent(Context ctx, String action, String accountId, long uid) {
        Intent i = new Intent(ctx, NotificationActionReceiver.class);
        i.setAction(action);
        i.putExtra(EXTRA_ACCOUNT, accountId);
        i.putExtra(EXTRA_UID, uid);
        return PendingIntent.getBroadcast(ctx, idFor(accountId, uid) + action.hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @SuppressLint("MissingPermission") // checked by allowed()
    public static int notifyNew(Context ctx, JSONObject account, List<JSONObject> all, int unreadTotal) {
        ensureChannels(ctx);
        if (!allowed(ctx)) return 0;
        // VIP-only mode and quiet hours
        JSONObject np = AccountStore.jsonObject(ctx, "notify_prefs");
        boolean vipOnly = np.optBoolean("vipOnly", false);
        JSONArray vips = np.optJSONArray("vips");
        boolean quietNow = inQuietHours(np.optJSONObject("quiet"));
        List<JSONObject> messages = new java.util.ArrayList<>();
        boolean anyLoud = false;
        for (JSONObject m : all) {
            boolean vip = isVip(vips, m.optJSONArray("from"));
            if (vipOnly && !vip) continue;
            boolean loud = vip || !quietNow;
            try { m.put("_loud", loud); } catch (Exception ignored) {}
            anyLoud |= loud;
            messages.add(m);
        }
        if (messages.isEmpty()) return 0;
        NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
        String accountId = account.optString("id");
        String group = "acct_" + accountId;
        int color = parseColor(account.optString("color"), Color.rgb(99, 102, 241));
        String accountLabel = account.optString("label").isEmpty() ? account.optString("email") : account.optString("label");

        // Cap to the 8 newest to avoid flooding after being offline.
        int start = Math.max(0, messages.size() - 8);
        for (int k = start; k < messages.size(); k++) {
            JSONObject m = messages.get(k);
            long uid = m.optLong("uid");
            String sender = senderName(m.optJSONArray("from"));
            String subject = m.optString("subject").isEmpty() ? "(no subject)" : m.optString("subject");
            String preview = m.optString("preview");

            boolean loud = m.optBoolean("_loud", true);
            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, loud ? CH_MAIL : CH_QUIET)
                    .setSmallIcon(R.drawable.ic_stat_mail)
                    .setLargeIcon(avatar(sender, color))
                    .setColor(color)
                    .setContentTitle(sender)
                    .setContentText(subject)
                    .setSubText(accountLabel)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(subject + (preview.isEmpty() ? "" : "\n" + preview)))
                    .setPriority(loud ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_LOW)
                    .setCategory(NotificationCompat.CATEGORY_EMAIL)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC) // full content on the lock screen
                    .setDefaults(loud ? NotificationCompat.DEFAULT_ALL : 0)
                    .setSilent(!loud)
                    .setWhen(m.optLong("date", System.currentTimeMillis()))
                    .setShowWhen(true)
                    .setAutoCancel(true)
                    .setGroup(group)
                    .setContentIntent(openIntent(ctx, accountId, "INBOX", uid));
            // Android shows up to 3 actions: Copy code (OTP mails) or Reply, then Mark read, Delete.
            String code = findCode(subject + "\n" + preview);
            if (code != null) {
                Intent copy = new Intent(ctx, NotificationActionReceiver.class).setAction(NotificationActionReceiver.ACTION_COPY)
                        .putExtra(EXTRA_ACCOUNT, accountId).putExtra(EXTRA_UID, uid).putExtra(NotificationActionReceiver.EXTRA_CODE, code);
                b.addAction(0, "Copy " + code, PendingIntent.getBroadcast(ctx, idFor(accountId, uid) + 7,
                        copy, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            } else {
                b.addAction(replyAction(ctx, accountId, uid, m, subject));
            }
            b.addAction(0, "Mark read", actionIntent(ctx, NotificationActionReceiver.ACTION_READ, accountId, uid))
             .addAction(0, "Delete", actionIntent(ctx, NotificationActionReceiver.ACTION_DELETE, accountId, uid));
            try {
                nm.notify(accountId, (int) uid, b.build());
            } catch (SecurityException ignored) {}
        }

        // Group summary (bundles notifications per account)
        NotificationCompat.InboxStyle inbox = new NotificationCompat.InboxStyle();
        for (int k = messages.size() - 1; k >= Math.max(0, messages.size() - 6); k--) {
            JSONObject m = messages.get(k);
            inbox.addLine(senderName(m.optJSONArray("from")) + "  " + m.optString("subject"));
        }
        inbox.setSummaryText(accountLabel);
        NotificationCompat.Builder summary = new NotificationCompat.Builder(ctx, anyLoud ? CH_MAIL : CH_QUIET)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setColor(color)
                .setContentTitle(unreadTotal + " unread")
                .setContentText(accountLabel)
                .setStyle(inbox)
                .setNumber(unreadTotal)
                .setGroup(group)
                .setGroupSummary(true)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setContentIntent(openIntent(ctx, null, null, 0));
        try {
            nm.notify(group, 0, summary.build());
        } catch (SecurityException ignored) {}
        return messages.size();
    }

    static boolean isVip(JSONArray vips, JSONArray from) {
        if (vips == null || from == null || from.length() == 0) return false;
        String email = from.optJSONObject(0) != null ? from.optJSONObject(0).optString("email").toLowerCase() : "";
        if (email.isEmpty()) return false;
        for (int i = 0; i < vips.length(); i++) {
            String v = vips.optString(i).trim().toLowerCase();
            if (v.isEmpty()) continue;
            if (v.startsWith("@") ? email.endsWith(v) : email.equals(v)) return true;
        }
        return false;
    }

    /** quiet = {enabled, start:"22:00", end:"07:00"} */
    static boolean inQuietHours(JSONObject q) {
        if (q == null || !q.optBoolean("enabled", false)) return false;
        int start = minutes(q.optString("start", "22:00")), end = minutes(q.optString("end", "07:00"));
        java.util.Calendar c = java.util.Calendar.getInstance();
        int now = c.get(java.util.Calendar.HOUR_OF_DAY) * 60 + c.get(java.util.Calendar.MINUTE);
        return start <= end ? (now >= start && now < end) : (now >= start || now < end);
    }

    static int minutes(String hhmm) {
        try { String[] p = hhmm.split(":"); return Integer.parseInt(p[0]) * 60 + Integer.parseInt(p[1]); } catch (Exception e) { return 0; }
    }

    static PendingIntent screenIntent(Context ctx, String screen, int req) {
        Intent i = new Intent(ctx, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (screen != null) i.putExtra(EXTRA_SCREEN, screen);
        return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Reminder-style notification (tasks, follow-ups, briefing). */
    @SuppressLint("MissingPermission")
    public static void reminder(Context ctx, String tag, int id, String title, String text, String screen, NotificationCompat.Action... actions) {
        ensureChannels(ctx);
        if (!allowed(ctx)) return;
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CH_TASKS)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setColor(Color.rgb(99, 102, 241))
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(screenIntent(ctx, screen, (tag + id).hashCode()));
        for (NotificationCompat.Action a : actions) b.addAction(a);
        try { NotificationManagerCompat.from(ctx).notify(tag, id, b.build()); } catch (SecurityException ignored) {}
    }

    /** Posts a sample new-mail notification so the user can verify pop-ups and lock screen. */
    @SuppressLint("MissingPermission")
    public static boolean test(Context ctx) {
        ensureChannels(ctx);
        if (!allowed(ctx)) return false;
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CH_MAIL)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setLargeIcon(avatar("Dexter Mail", Color.rgb(99, 102, 241)))
                .setColor(Color.rgb(99, 102, 241))
                .setContentTitle("Dexter Mail")
                .setContentText("Test notification - if you see this as a pop-up, alerts work!")
                .setSubText("Test")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_EMAIL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(openIntent(ctx, null, null, 0));
        try { NotificationManagerCompat.from(ctx).notify("test", 1, b.build()); return true; } catch (SecurityException e) { return false; }
    }

    public static int mailChannelImportance(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return 4;
        ensureChannels(ctx);
        NotificationChannel ch = ctx.getSystemService(NotificationManager.class).getNotificationChannel(CH_MAIL);
        return ch == null ? -1 : ch.getImportance();
    }

    static NotificationCompat.Action replyAction(Context ctx, String accountId, long uid, JSONObject m, String subject) {
        JSONObject from = m.optJSONArray("from") != null ? m.optJSONArray("from").optJSONObject(0) : null;
        Intent i = new Intent(ctx, NotificationActionReceiver.class).setAction(NotificationActionReceiver.ACTION_REPLY)
                .putExtra(EXTRA_ACCOUNT, accountId).putExtra(EXTRA_UID, uid)
                .putExtra(NotificationActionReceiver.EXTRA_TO, from != null ? from.optString("email") : "")
                .putExtra(NotificationActionReceiver.EXTRA_SUBJECT, subject)
                .putExtra(NotificationActionReceiver.EXTRA_MSGID, m.optString("messageId"));
        // RemoteInput needs a mutable PendingIntent so the system can attach the typed text.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, idFor(accountId, uid) + 3, i, flags);
        RemoteInput input = new RemoteInput.Builder(NotificationActionReceiver.KEY_REPLY).setLabel("Reply…").build();
        return new NotificationCompat.Action.Builder(0, "Reply", pi).addRemoteInput(input).setAllowGeneratedReplies(true).build();
    }

    private static final Pattern CODE_NEAR = Pattern.compile("(?i)(?:code|otp|passcode|pin|verification)[^0-9A-Z]{0,40}\\b([0-9]{4,8}|[A-Z0-9]{6,8})\\b");
    private static final Pattern CODE_LONE = Pattern.compile("\\b(\\d{6})\\b");
    private static final Pattern CODE_HINT = Pattern.compile("(?i)code|otp|verif|passcode|pin|one[- ]time|security|login|sign[- ]?in|confirm");

    /** Detects one-time / verification codes (same logic as the web UI). */
    static String findCode(String text) {
        if (text == null || !CODE_HINT.matcher(text).find()) return null;
        Matcher m = CODE_NEAR.matcher(text);
        if (m.find() && m.group(1).matches(".*\\d.*")) return m.group(1);
        m = CODE_LONE.matcher(text);
        return m.find() ? m.group(1) : null;
    }

    /** Simple confirmation notification (scheduled send results, quick reply errors). */
    @SuppressLint("MissingPermission")
    public static void info(Context ctx, int id, String title, String text) {
        ensureChannels(ctx);
        if (!allowed(ctx)) return;
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CH_MAIL)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setContentTitle(title).setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setSilent(true).setAutoCancel(true)
                .setContentIntent(openIntent(ctx, null, null, 0));
        try { NotificationManagerCompat.from(ctx).notify("info", id, b.build()); } catch (SecurityException ignored) {}
    }

    /** Removes all new-mail notifications of an account (after "mark all read"). */
    public static void cancelAccount(Context ctx, String accountId) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) return;
        for (android.service.notification.StatusBarNotification sbn : nm.getActiveNotifications()) {
            String tag = sbn.getTag();
            if (accountId.equals(tag) || ("acct_" + accountId).equals(tag)) nm.cancel(tag, sbn.getId());
        }
    }

    public static void cancel(Context ctx, String accountId, long uid) {
        NotificationManagerCompat.from(ctx).cancel(accountId, (int) uid);
    }

    static String senderName(JSONArray from) {
        if (from == null || from.length() == 0) return "Unknown sender";
        JSONObject f = from.optJSONObject(0);
        if (f == null) return "Unknown sender";
        String n = f.optString("name");
        return n.isEmpty() ? f.optString("email") : n;
    }

    static int parseColor(String s, int def) {
        try { return Color.parseColor(s); } catch (Exception e) { return def; }
    }

    /** Round avatar bitmap with the sender's initials. */
    static Bitmap avatar(String name, int color) {
        int size = 128;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(color);
        c.drawCircle(size / 2f, size / 2f, size / 2f, p);
        String[] parts = name.replaceAll("[\"']", "").trim().split("[\\s.@_-]+");
        StringBuilder ini = new StringBuilder();
        if (parts.length > 0 && !parts[0].isEmpty()) ini.append(parts[0].charAt(0));
        if (parts.length > 1 && !parts[1].isEmpty()) ini.append(parts[1].charAt(0));
        p.setColor(Color.WHITE);
        p.setTextSize(52);
        p.setTypeface(Typeface.DEFAULT_BOLD);
        p.setTextAlign(Paint.Align.CENTER);
        float y = size / 2f - (p.descent() + p.ascent()) / 2f;
        c.drawText(ini.toString().toUpperCase(), size / 2f, y, p);
        return bmp;
    }
}
