package com.dextor.mail.mail;

import android.Manifest;
import android.app.PendingIntent;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.concurrent.TimeUnit;

import javax.mail.Folder;

/** Time-based jobs: task reminders, snooze wake-ups, follow-up checks and the morning briefing. */
public class Reminders extends Worker {
    public Reminders(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    static String name(String type, String id) { return "rem_" + type + "_" + id; }

    public static void schedule(Context ctx, String type, String id, long at) {
        OneTimeWorkRequest.Builder b = new OneTimeWorkRequest.Builder(Reminders.class)
                .setInitialDelay(Math.max(0, at - System.currentTimeMillis()), TimeUnit.MILLISECONDS)
                .setInputData(new Data.Builder().putString("type", type).putString("id", id).build());
        if (!"task".equals(type)) b.setConstraints(SyncWorker.constraints());
        WorkManager.getInstance(ctx.getApplicationContext()).enqueueUniqueWork(name(type, id), ExistingWorkPolicy.REPLACE, b.build());
    }

    public static void cancel(Context ctx, String type, String id) {
        WorkManager.getInstance(ctx.getApplicationContext()).cancelUniqueWork(name(type, id));
    }

    // ---------- record helpers (kv JSON arrays) ----------

    static synchronized JSONObject take(Context ctx, String key, String id, boolean remove) {
        JSONArray arr = AccountStore.jsonArray(ctx, key);
        JSONArray rest = new JSONArray();
        JSONObject found = null;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o != null && id.equals(o.optString("id"))) { found = o; if (!remove) rest.put(o); }
            else if (o != null) rest.put(o);
        }
        if (remove) AccountStore.set(ctx, key, rest.toString());
        return found;
    }

    static synchronized void add(Context ctx, String key, JSONObject rec) {
        JSONArray arr = AccountStore.jsonArray(ctx, key);
        arr.put(rec);
        AccountStore.set(ctx, key, arr.toString());
    }

    /** Updates a task in the shared "tasks" list. */
    static synchronized void updateTask(Context ctx, String id, boolean done, long newDue) {
        JSONArray arr = AccountStore.jsonArray(ctx, "tasks");
        try {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject t = arr.optJSONObject(i);
                if (t == null || !id.equals(t.optString("id"))) continue;
                if (done) { t.put("done", true); t.put("doneAt", System.currentTimeMillis()); }
                if (newDue > 0) t.put("due", newDue);
            }
        } catch (Exception ignored) {}
        AccountStore.set(ctx, "tasks", arr.toString());
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        String type = getInputData().getString("type");
        String id = getInputData().getString("id");
        if (type == null || id == null) return Result.failure();
        try {
            switch (type) {
                case "task": taskReminder(ctx, id); break;
                case "snooze": {
                    JSONObject rec = take(ctx, "snoozes", id, false);
                    if (rec != null) {
                        MailClient.unsnooze(ctx, rec);
                        take(ctx, "snoozes", id, true);
                    }
                    break;
                }
                case "followup": {
                    JSONObject rec = take(ctx, "followups", id, false);
                    if (rec != null) {
                        boolean replied = MailClient.hasReply(ctx, rec.optString("accountId"), rec.optString("messageId"));
                        if (!replied) {
                            Notifier.reminder(ctx, "followup", id.hashCode(), "No reply yet",
                                    rec.optString("to") + " hasn't replied to “" + rec.optString("subject") + "”. Time to follow up?", "tasks");
                        }
                        take(ctx, "followups", id, true);
                    }
                    break;
                }
                case "briefing":
                    briefing(ctx);
                    scheduleBriefing(ctx);
                    break;
                default: break;
            }
            return Result.success();
        } catch (Exception e) {
            return getRunAttemptCount() < 5 ? Result.retry() : Result.failure();
        }
    }

    static void taskReminder(Context ctx, String id) {
        JSONArray arr = AccountStore.jsonArray(ctx, "tasks");
        for (int i = 0; i < arr.length(); i++) {
            JSONObject t = arr.optJSONObject(i);
            if (t == null || !id.equals(t.optString("id")) || t.optBoolean("done")) continue;
            String note = t.optString("note");
            JSONObject src = t.optJSONObject("source");
            String text = !note.isEmpty() ? note : src != null ? "From email: " + src.optString("subject") : "Task due now";
            Notifier.reminder(ctx, "task", id.hashCode(), "✅ " + t.optString("title"), text, "tasks",
                    action(ctx, NotificationActionReceiver.ACTION_TASK_DONE, id, "Done"),
                    action(ctx, NotificationActionReceiver.ACTION_TASK_LATER, id, "In 1 hour"));
        }
    }

    static NotificationCompat.Action action(Context ctx, String act, String taskId, String label) {
        Intent i = new Intent(ctx, NotificationActionReceiver.class).setAction(act).putExtra(NotificationActionReceiver.EXTRA_TASK, taskId);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, (act + taskId).hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Action(0, label, pi);
    }

    // ---------- Morning briefing ----------

    /** briefing = {enabled, hour, minute} */
    public static void scheduleBriefing(Context ctx) {
        JSONObject b = AccountStore.jsonObject(ctx, "briefing");
        if (!b.optBoolean("enabled", false)) { cancel(ctx, "briefing", "daily"); return; }
        Calendar c = Calendar.getInstance();
        c.set(Calendar.HOUR_OF_DAY, b.optInt("hour", 8));
        c.set(Calendar.MINUTE, b.optInt("minute", 0));
        c.set(Calendar.SECOND, 0);
        if (c.getTimeInMillis() <= System.currentTimeMillis() + 60_000) c.add(Calendar.DAY_OF_MONTH, 1);
        schedule(ctx, "briefing", "daily", c.getTimeInMillis());
    }

    static void briefing(Context ctx) {
        int unread = 0;
        for (JSONObject a : AccountStore.accounts(ctx)) {
            try {
                unread += MailClient.withStore(ctx, a.optString("id"), s -> {
                    Folder f = s.getFolder("INBOX");
                    return Math.max(0, f.getUnreadMessageCount());
                });
            } catch (Exception ignored) {}
        }
        Calendar end = Calendar.getInstance();
        end.set(Calendar.HOUR_OF_DAY, 23);
        end.set(Calendar.MINUTE, 59);
        long endOfDay = end.getTimeInMillis();
        int due = 0;
        JSONArray tasks = AccountStore.jsonArray(ctx, "tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null && !t.optBoolean("done") && t.optLong("due", 0) > 0 && t.optLong("due") <= endOfDay) due++;
        }
        int events = countEventsToday(ctx, endOfDay);
        StringBuilder sb = new StringBuilder();
        sb.append("📥 ").append(unread).append(" unread");
        sb.append(" · ✅ ").append(due).append(due == 1 ? " task due" : " tasks due");
        if (events >= 0) sb.append(" · 📅 ").append(events).append(events == 1 ? " event" : " events");
        sb.append("\nTap for your daily briefing.");
        Notifier.reminder(ctx, "briefing", 1, "Good morning ☀️", sb.toString(), "briefing");
    }

    static int countEventsToday(Context ctx, long endOfDay) {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) return -1;
        Uri.Builder b = CalendarContract.Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(b, System.currentTimeMillis());
        ContentUris.appendId(b, endOfDay);
        try (Cursor c = ctx.getContentResolver().query(b.build(), new String[]{CalendarContract.Instances._ID}, null, null, null)) {
            return c == null ? 0 : c.getCount();
        } catch (Exception e) {
            return -1;
        }
    }
}
