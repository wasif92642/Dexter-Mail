package com.dextor.mail.mail;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * "Send later": messages are stored in private app storage and sent by WorkManager
 * at the chosen time, even if the app is closed or the phone restarted.
 */
public class ScheduledSend extends Worker {
    private static final String KEY_ID = "id";

    public ScheduledSend(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static File dir(Context ctx) {
        File d = new File(ctx.getFilesDir(), "scheduled");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static String workName(String id) { return "scheduled_" + id; }

    public static String schedule(Context ctx, JSONObject message, long at) throws Exception {
        String id = UUID.randomUUID().toString();
        JSONObject rec = new JSONObject();
        rec.put("id", id);
        rec.put("at", at);
        rec.put("message", message);
        try (FileOutputStream os = new FileOutputStream(new File(dir(ctx), id + ".json"))) {
            os.write(rec.toString().getBytes(StandardCharsets.UTF_8));
        }
        long delay = Math.max(0, at - System.currentTimeMillis());
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(ScheduledSend.class)
                .setInitialDelay(delay, TimeUnit.MILLISECONDS)
                .setConstraints(SyncWorker.constraints())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .setInputData(new Data.Builder().putString(KEY_ID, id).build())
                .build();
        WorkManager.getInstance(ctx.getApplicationContext()).enqueueUniqueWork(workName(id), ExistingWorkPolicy.REPLACE, req);
        return id;
    }

    static JSONObject read(Context ctx, String id) {
        File f = new File(dir(ctx), id + ".json");
        if (!f.exists()) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            return new JSONObject(new String(MailClient.readBytes(in), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    public static JSONArray list(Context ctx) {
        JSONArray out = new JSONArray();
        File[] files = dir(ctx).listFiles();
        if (files == null) return out;
        for (File f : files) {
            String id = f.getName().replace(".json", "");
            JSONObject rec = read(ctx, id);
            if (rec == null) continue;
            JSONObject m = rec.optJSONObject("message");
            JSONObject item = new JSONObject();
            try {
                item.put("id", id);
                item.put("at", rec.optLong("at"));
                item.put("to", m != null ? m.optString("to") : "");
                item.put("subject", m != null ? m.optString("subject") : "");
                item.put("accountId", m != null ? m.optString("accountId") : "");
            } catch (Exception ignored) {}
            out.put(item);
        }
        return out;
    }

    /** Cancels and returns the stored message (so it can be edited), or null. */
    public static JSONObject cancel(Context ctx, String id) {
        WorkManager.getInstance(ctx.getApplicationContext()).cancelUniqueWork(workName(id));
        JSONObject rec = read(ctx, id);
        new File(dir(ctx), id + ".json").delete();
        return rec != null ? rec.optJSONObject("message") : null;
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        String id = getInputData().getString(KEY_ID);
        if (id == null) return Result.failure();
        JSONObject rec = read(ctx, id);
        if (rec == null) return Result.success(); // cancelled
        JSONObject m = rec.optJSONObject("message");
        try {
            MailClient.send(ctx, m);
            new File(dir(ctx), id + ".json").delete();
            Notifier.info(ctx, id.hashCode(), "Scheduled email sent", m.optString("subject", "(no subject)") + " → " + m.optString("to"));
            return Result.success();
        } catch (Exception e) {
            if (getRunAttemptCount() < 4) return Result.retry();
            Notifier.info(ctx, id.hashCode(), "Scheduled email failed", m.optString("subject") + ": " + e.getMessage()
                    + "\nOpen Dexter Mail → Scheduled to edit or cancel it.");
            return Result.failure();
        }
    }
}
