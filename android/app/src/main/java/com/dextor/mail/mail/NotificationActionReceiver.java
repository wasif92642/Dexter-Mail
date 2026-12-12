package com.dextor.mail.mail;

import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.widget.Toast;

import androidx.core.app.RemoteInput;

import org.json.JSONObject;

/** Handles notification buttons: Reply (inline), Copy code, Mark read, Delete. */
public class NotificationActionReceiver extends BroadcastReceiver {
    public static final String ACTION_READ = "com.dextor.mail.ACTION_READ";
    public static final String ACTION_DELETE = "com.dextor.mail.ACTION_DELETE";
    public static final String ACTION_REPLY = "com.dextor.mail.ACTION_REPLY";
    public static final String ACTION_COPY = "com.dextor.mail.ACTION_COPY";
    public static final String ACTION_TASK_DONE = "com.dextor.mail.ACTION_TASK_DONE";
    public static final String ACTION_TASK_LATER = "com.dextor.mail.ACTION_TASK_LATER";
    public static final String EXTRA_TASK = "dexter_task";
    public static final String KEY_REPLY = "reply_text";
    public static final String EXTRA_CODE = "dexter_code";
    public static final String EXTRA_TO = "dexter_to";
    public static final String EXTRA_SUBJECT = "dexter_subject";
    public static final String EXTRA_MSGID = "dexter_msgid";

    @Override
    public void onReceive(Context context, Intent intent) {
        String taskId = intent.getStringExtra(EXTRA_TASK);
        if (taskId != null) {
            Context app = context.getApplicationContext();
            androidx.core.app.NotificationManagerCompat.from(app).cancel("task", taskId.hashCode());
            if (ACTION_TASK_DONE.equals(intent.getAction())) {
                Reminders.updateTask(app, taskId, true, 0);
                Toast.makeText(app, "Task done \u2705", Toast.LENGTH_SHORT).show();
            } else if (ACTION_TASK_LATER.equals(intent.getAction())) {
                long due = System.currentTimeMillis() + 60 * 60 * 1000L;
                Reminders.updateTask(app, taskId, false, due);
                Reminders.schedule(app, "task", taskId, due);
                Toast.makeText(app, "Reminding you in 1 hour", Toast.LENGTH_SHORT).show();
            }
            return;
        }
        final String accountId = intent.getStringExtra(Notifier.EXTRA_ACCOUNT);
        final long uid = intent.getLongExtra(Notifier.EXTRA_UID, -1);
        final String action = intent.getAction();
        if (accountId == null || uid < 0) return;
        final Context app = context.getApplicationContext();

        if (ACTION_COPY.equals(action)) {
            String code = intent.getStringExtra(EXTRA_CODE);
            ClipboardManager cm = (ClipboardManager) app.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && code != null) {
                cm.setPrimaryClip(ClipData.newPlainText("Verification code", code));
                Toast.makeText(app, "Copied " + code, Toast.LENGTH_SHORT).show();
            }
            Notifier.cancel(app, accountId, uid);
            markReadAsync(app, accountId, uid, goAsync());
            return;
        }

        String replyText = null;
        if (ACTION_REPLY.equals(action)) {
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            CharSequence cs = results != null ? results.getCharSequence(KEY_REPLY) : null;
            if (cs == null || TextUtils.isEmpty(cs.toString().trim())) return;
            replyText = cs.toString().trim();
        }

        Notifier.cancel(app, accountId, uid);
        final PendingResult pending = goAsync();
        final String text = replyText;
        new Thread(() -> {
            try {
                if (ACTION_READ.equals(action)) {
                    MailClient.setFlags(app, accountId, "INBOX", new long[]{uid}, true, null);
                } else if (ACTION_DELETE.equals(action)) {
                    MailClient.deleteMessages(app, accountId, "INBOX", new long[]{uid});
                } else if (ACTION_REPLY.equals(action)) {
                    sendReply(app, accountId, uid, intent, text);
                }
            } catch (Exception e) {
                if (ACTION_REPLY.equals(action)) {
                    Notifier.info(app, (int) uid, "Reply not sent", String.valueOf(e.getMessage()));
                }
            } finally {
                pending.finish();
            }
        }).start();
    }

    private static void sendReply(Context app, String accountId, long uid, Intent intent, String text) throws Exception {
        String subject = intent.getStringExtra(EXTRA_SUBJECT);
        if (subject == null) subject = "";
        String base = subject.replaceAll("(?i)^((re|fwd?|aw|wg):\\s*)+", "");
        String msgId = intent.getStringExtra(EXTRA_MSGID);
        JSONObject a = AccountStore.account(app, accountId);
        String sig = a != null ? a.optString("signature") : "";
        String body = text + (sig.isEmpty() ? "" : "\n\n" + sig);

        JSONObject o = new JSONObject();
        o.put("accountId", accountId);
        o.put("to", intent.getStringExtra(EXTRA_TO));
        o.put("subject", "Re: " + base);
        o.put("text", body);
        o.put("html", "<div style=\"font-family:sans-serif;font-size:14px\">" + TextUtils.htmlEncode(body).replace("\n", "<br>") + "</div>");
        if (msgId != null && !msgId.isEmpty()) {
            o.put("inReplyTo", msgId);
            o.put("references", msgId);
        }
        MailClient.send(app, o);
        MailClient.setFlags(app, accountId, "INBOX", new long[]{uid}, true, null);
        new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(app, "Reply sent", Toast.LENGTH_SHORT).show());
    }

    private static void markReadAsync(Context app, String accountId, long uid, PendingResult pending) {
        new Thread(() -> {
            try { MailClient.setFlags(app, accountId, "INBOX", new long[]{uid}, true, null); } catch (Exception ignored) {}
            finally { pending.finish(); }
        }).start();
    }
}
