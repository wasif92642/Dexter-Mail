package com.dextor.mail.mail;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.MailTo;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.CalendarContract;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import android.util.Base64;
import android.graphics.Color;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import androidx.activity.result.ActivityResult;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
        name = "Mail",
        permissions = {
                @Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS}),
                @Permission(alias = "calendar", strings = {Manifest.permission.READ_CALENDAR})
        }
)
public class MailPlugin extends Plugin {
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private JSObject launchMessage;
    private Intent pendingShare;

    interface Task { Object run() throws Exception; }

    /** Runs blocking work off the UI thread and resolves/rejects the call. */
    private void bg(PluginCall call, Task task) {
        pool.execute(() -> {
            try {
                Object r = task.run();
                if (r instanceof JSObject) call.resolve((JSObject) r);
                else if (r instanceof JSONObject) call.resolve(JSObject.fromJSONObject((JSONObject) r));
                else call.resolve();
            } catch (Exception e) {
                String msg = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                call.reject(msg, e);
            }
        });
    }

    private Context ctx() { return getContext().getApplicationContext(); }

    private static JSObject obj(String k, Object v) {
        JSObject o = new JSObject();
        o.put(k, v);
        return o;
    }

    private JSObject lastInsets = new JSObject();

    /** Draws the app edge-to-edge behind transparent system bars and passes the bar sizes to CSS. */
    private void setupEdgeToEdge() {
        final Activity act = getActivity();
        act.runOnUiThread(() -> {
            Window w = act.getWindow();
            WindowCompat.setDecorFitsSystemWindows(w, false);
            w.setStatusBarColor(Color.TRANSPARENT);
            w.setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 29) {
                w.setStatusBarContrastEnforced(false);
                w.setNavigationBarContrastEnforced(false);
            }
            final View wv = getBridge().getWebView();
            ViewCompat.setOnApplyWindowInsetsListener(wv, (v, insets) -> {
                Insets sys = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                boolean kb = insets.isVisible(WindowInsetsCompat.Type.ime());
                // Shrink the WebView above the keyboard (adjustResize does not work edge-to-edge).
                if (v.getLayoutParams() instanceof ViewGroup.MarginLayoutParams) {
                    ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) v.getLayoutParams();
                    int bottom = kb ? ime.bottom : 0;
                    if (lp.bottomMargin != bottom) { lp.bottomMargin = bottom; v.setLayoutParams(lp); }
                }
                float d = v.getResources().getDisplayMetrics().density;
                JSObject o = new JSObject();
                o.put("top", Math.round(sys.top / d));
                o.put("bottom", kb ? 0 : Math.round(sys.bottom / d));
                o.put("left", Math.round(sys.left / d));
                o.put("right", Math.round(sys.right / d));
                o.put("keyboard", kb);
                lastInsets = o;
                String js = "(function(s){s.setProperty('--sat','" + o.optInt("top") + "px');s.setProperty('--sab','" + o.optInt("bottom")
                        + "px');s.setProperty('--sal','" + o.optInt("left") + "px');s.setProperty('--sar','" + o.optInt("right")
                        + "px');document.documentElement.classList.toggle('kb'," + kb + ");})(document.documentElement.style)";
                ((WebView) v).evaluateJavascript(js, null);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(wv);
        });
    }

    @PluginMethod
    public void getInsets(PluginCall call) {
        getActivity().runOnUiThread(() -> ViewCompat.requestApplyInsets(getBridge().getWebView()));
        call.resolve(lastInsets);
    }

    /** dark=true → light icons on a dark app; dark=false → dark icons on a light app. */
    @PluginMethod
    public void setSystemBars(PluginCall call) {
        final boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        getActivity().runOnUiThread(() -> {
            Window w = getActivity().getWindow();
            WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
            c.setAppearanceLightStatusBars(!dark);
            c.setAppearanceLightNavigationBars(!dark);
            call.resolve();
        });
    }

    @Override
    public void load() {
        setupEdgeToEdge();
        Notifier.ensureChannels(ctx());
        pool.execute(() -> {
            try { SyncWorker.apply(ctx()); Reminders.scheduleBriefing(ctx()); } catch (Exception ignored) {}
        });
        Intent i = getActivity().getIntent();
        launchMessage = extractOpen(i);
        if (launchMessage != null) i.removeExtra(Notifier.EXTRA_ACCOUNT);
        if (isShare(i)) {
            pendingShare = new Intent(i);
            i.setAction(Intent.ACTION_MAIN);
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        JSObject d = extractOpen(intent);
        if (d != null) notifyListeners("openMessage", d, true);
        if (isShare(intent)) {
            pendingShare = new Intent(intent);
            notifyListeners("share", new JSObject(), true);
        }
    }

    private static JSObject extractOpen(Intent i) {
        if (i == null) return null;
        if (i.hasExtra(Notifier.EXTRA_SCREEN)) {
            JSObject d = obj("screen", i.getStringExtra(Notifier.EXTRA_SCREEN));
            i.removeExtra(Notifier.EXTRA_SCREEN);
            return d;
        }
        if (!i.hasExtra(Notifier.EXTRA_ACCOUNT)) return null;
        JSObject d = new JSObject();
        d.put("accountId", i.getStringExtra(Notifier.EXTRA_ACCOUNT));
        d.put("folder", i.getStringExtra(Notifier.EXTRA_FOLDER));
        d.put("uid", i.getLongExtra(Notifier.EXTRA_UID, 0));
        return d;
    }

    private static boolean isShare(Intent i) {
        if (i == null || i.getAction() == null) return false;
        String a = i.getAction();
        if (Intent.ACTION_SEND.equals(a) || Intent.ACTION_SEND_MULTIPLE.equals(a)) return true;
        return (Intent.ACTION_SENDTO.equals(a) || Intent.ACTION_VIEW.equals(a)) && i.getData() != null && "mailto".equals(i.getData().getScheme());
    }

    private static long[] uids(PluginCall call) throws JSONException {
        JSArray arr = call.getArray("uids");
        long[] out = new long[arr.length()];
        for (int i = 0; i < arr.length(); i++) out[i] = arr.getLong(i);
        return out;
    }

    // ================= Accounts =================

    @PluginMethod
    public void saveAccount(PluginCall call) {
        bg(call, () -> {
            JSONObject a = new JSONObject(call.getObject("account").toString());
            boolean test = Boolean.TRUE.equals(call.getBoolean("test", true));
            String id = a.optString("id");
            if (id.isEmpty()) { id = UUID.randomUUID().toString(); a.put("id", id); }
            JSONObject existing = AccountStore.account(ctx(), id);
            if (a.optString("password").isEmpty() && existing != null) a.put("password", existing.optString("password"));
            if (a.optString("username").isEmpty()) a.put("username", a.optString("email"));
            if (test) MailClient.testAccount(a);
            AccountStore.saveAccount(ctx(), a);
            MailClient.dropStore(id);
            SyncWorker.apply(ctx());
            return obj("id", id);
        });
    }

    @PluginMethod
    public void testAccount(PluginCall call) {
        bg(call, () -> {
            MailClient.testAccount(new JSONObject(call.getObject("account").toString()));
            JSObject r = new JSObject();
            r.put("imap", "OK");
            r.put("smtp", "OK");
            return r;
        });
    }

    @PluginMethod
    public void listAccounts(PluginCall call) {
        bg(call, () -> {
            JSONArray arr = new JSONArray();
            for (JSONObject a : AccountStore.accounts(ctx())) arr.put(AccountStore.publicView(a));
            return obj("accounts", arr);
        });
    }

    @PluginMethod
    public void deleteAccount(PluginCall call) {
        bg(call, () -> {
            String id = call.getString("id");
            MailClient.dropStore(id);
            AccountStore.deleteAccount(ctx(), id);
            SyncWorker.apply(ctx());
            return null;
        });
    }

    // ================= Folders & messages =================

    @PluginMethod
    public void listFolders(PluginCall call) {
        bg(call, () -> obj("folders", MailClient.listFolders(ctx(), call.getString("accountId"))));
    }

    @PluginMethod
    public void createFolder(PluginCall call) {
        bg(call, () -> { MailClient.createFolder(ctx(), call.getString("accountId"), call.getString("name")); return null; });
    }

    @PluginMethod
    public void listMessages(PluginCall call) {
        bg(call, () -> MailClient.listMessages(ctx(), call.getString("accountId"), call.getString("folder", "INBOX"),
                call.getInt("offset", 0), call.getInt("limit", 30)));
    }

    @PluginMethod
    public void search(PluginCall call) {
        bg(call, () -> obj("messages", MailClient.search(ctx(), call.getString("accountId"), call.getString("folder", "INBOX"),
                call.getString("query", ""), call.getInt("limit", 100))));
    }

    @PluginMethod
    public void getMessage(PluginCall call) {
        bg(call, () -> MailClient.getMessage(ctx(), call.getString("accountId"), call.getString("folder", "INBOX"),
                call.getData().getLong("uid"), call.getBoolean("peek", false)));
    }

    @PluginMethod
    public void openAttachment(PluginCall call) {
        bg(call, () -> {
            MailClient.openAttachment(getContext(), call.getString("accountId"), call.getString("folder"),
                    call.getData().getLong("uid"), call.getInt("index", 0));
            return null;
        });
    }

    @PluginMethod
    public void getAttachmentData(PluginCall call) {
        bg(call, () -> MailClient.getAttachmentData(ctx(), call.getString("accountId"), call.getString("folder"),
                call.getData().getLong("uid"), call.getInt("index", 0)));
    }

    @PluginMethod
    public void listAttachments(PluginCall call) {
        bg(call, () -> obj("items", MailClient.listAttachments(ctx(), call.getString("accountId"),
                call.getString("folder", "INBOX"), call.getInt("limit", 200))));
    }

    @PluginMethod
    public void setFlags(PluginCall call) {
        bg(call, () -> {
            MailClient.setFlags(ctx(), call.getString("accountId"), call.getString("folder"), uids(call),
                    call.getData().has("seen") ? call.getBoolean("seen") : null,
                    call.getData().has("flagged") ? call.getBoolean("flagged") : null);
            return null;
        });
    }

    @PluginMethod
    public void markAllRead(PluginCall call) {
        bg(call, () -> obj("count", MailClient.markAllRead(ctx(), call.getString("accountId"), call.getString("folder", "INBOX"))));
    }

    @PluginMethod
    public void moveMessages(PluginCall call) {
        bg(call, () -> {
            MailClient.moveMessages(ctx(), call.getString("accountId"), call.getString("folder"), uids(call), call.getString("target"));
            return null;
        });
    }

    @PluginMethod
    public void deleteMessages(PluginCall call) {
        bg(call, () -> {
            MailClient.deleteMessages(ctx(), call.getString("accountId"), call.getString("folder"), uids(call));
            return null;
        });
    }

    @PluginMethod
    public void deleteFromSender(PluginCall call) {
        bg(call, () -> obj("count", MailClient.deleteFromSender(ctx(), call.getString("accountId"),
                call.getString("folder", "INBOX"), call.getString("email"))));
    }

    @PluginMethod
    public void send(PluginCall call) {
        bg(call, () -> obj("messageId", MailClient.send(ctx(), new JSONObject(call.getData().toString()))));
    }

    @PluginMethod
    public void saveDraft(PluginCall call) {
        bg(call, () -> { MailClient.saveDraft(ctx(), new JSONObject(call.getData().toString())); return null; });
    }

    // ================= Scheduled send =================

    @PluginMethod
    public void scheduleSend(PluginCall call) {
        bg(call, () -> obj("id", ScheduledSend.schedule(ctx(), new JSONObject(call.getObject("message").toString()), call.getData().getLong("at"))));
    }

    @PluginMethod
    public void listScheduled(PluginCall call) {
        bg(call, () -> obj("items", ScheduledSend.list(ctx())));
    }

    @PluginMethod
    public void cancelScheduled(PluginCall call) {
        bg(call, () -> {
            JSONObject m = ScheduledSend.cancel(ctx(), call.getString("id"));
            return obj("message", m == null ? JSONObject.NULL : m);
        });
    }

    // ================= Snooze, follow-ups, task reminders, briefing =================

    @PluginMethod
    public void snooze(PluginCall call) {
        bg(call, () -> {
            long until = call.getData().getLong("until");
            JSONObject rec = MailClient.snooze(ctx(), call.getString("accountId"), call.getString("folder", "INBOX"),
                    call.getData().getLong("uid"), until);
            Reminders.add(ctx(), "snoozes", rec);
            Reminders.schedule(ctx(), "snooze", rec.optString("id"), until);
            return rec;
        });
    }

    @PluginMethod
    public void listSnoozed(PluginCall call) {
        bg(call, () -> obj("items", AccountStore.jsonArray(ctx(), "snoozes")));
    }

    @PluginMethod
    public void unsnooze(PluginCall call) {
        bg(call, () -> {
            String id = call.getString("id");
            JSONObject rec = Reminders.take(ctx(), "snoozes", id, false);
            if (rec == null) throw new Exception("Snoozed item not found");
            Reminders.cancel(ctx(), "snooze", id);
            MailClient.unsnooze(ctx(), rec);
            Reminders.take(ctx(), "snoozes", id, true);
            return null;
        });
    }

    @PluginMethod
    public void scheduleFollowup(PluginCall call) {
        bg(call, () -> {
            JSONObject rec = new JSONObject(call.getData().toString());
            String id = UUID.randomUUID().toString();
            rec.put("id", id);
            Reminders.add(ctx(), "followups", rec);
            Reminders.schedule(ctx(), "followup", id, rec.optLong("at"));
            return obj("id", id);
        });
    }

    @PluginMethod
    public void listFollowups(PluginCall call) {
        bg(call, () -> obj("items", AccountStore.jsonArray(ctx(), "followups")));
    }

    @PluginMethod
    public void cancelFollowup(PluginCall call) {
        bg(call, () -> {
            Reminders.cancel(ctx(), "followup", call.getString("id"));
            Reminders.take(ctx(), "followups", call.getString("id"), true);
            return null;
        });
    }

    /** Task reminders: tasks themselves are stored by the web layer under the secure key "tasks". */
    @PluginMethod
    public void scheduleReminder(PluginCall call) {
        bg(call, () -> { Reminders.schedule(ctx(), "task", call.getString("id"), call.getData().getLong("at")); return null; });
    }

    @PluginMethod
    public void cancelReminder(PluginCall call) {
        bg(call, () -> {
            Reminders.cancel(ctx(), "task", call.getString("id"));
            NotificationManagerCompat.from(ctx()).cancel("task", call.getString("id").hashCode());
            return null;
        });
    }

    @PluginMethod
    public void setBriefing(PluginCall call) {
        bg(call, () -> {
            AccountStore.set(ctx(), "briefing", call.getData().toString());
            Reminders.scheduleBriefing(ctx());
            return null;
        });
    }

    @PluginMethod
    public void getBriefing(PluginCall call) {
        bg(call, () -> {
            JSONObject b = AccountStore.jsonObject(ctx(), "briefing");
            if (!b.has("enabled")) { b.put("enabled", false); b.put("hour", 8); b.put("minute", 0); }
            return b;
        });
    }

    // ================= Calendar =================

    @PluginMethod
    public void addToCalendar(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_INSERT).setData(CalendarContract.Events.CONTENT_URI);
        JSObject d = call.getData();
        if (d.has("title")) i.putExtra(CalendarContract.Events.TITLE, d.optString("title"));
        if (d.has("start")) i.putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, d.optLong("start"));
        if (d.has("end")) i.putExtra(CalendarContract.EXTRA_EVENT_END_TIME, d.optLong("end"));
        if (d.optBoolean("allDay", false)) i.putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, true);
        if (d.has("location")) i.putExtra(CalendarContract.Events.EVENT_LOCATION, d.optString("location"));
        if (d.has("description")) i.putExtra(CalendarContract.Events.DESCRIPTION, d.optString("description"));
        try {
            getActivity().startActivity(i);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No calendar app found on this phone");
        }
    }

    @PluginMethod
    public void openCalendarEvent(PluginCall call) {
        Uri uri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, call.getData().optLong("id"));
        Intent i = new Intent(Intent.ACTION_VIEW).setData(uri);
        i.putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, call.getData().optLong("begin"));
        i.putExtra(CalendarContract.EXTRA_EVENT_END_TIME, call.getData().optLong("end"));
        try { getActivity().startActivity(i); call.resolve(); } catch (ActivityNotFoundException e) { call.reject("No calendar app found"); }
    }

    @PluginMethod
    public void getAgenda(PluginCall call) {
        if (getPermissionState("calendar") != PermissionState.GRANTED) {
            if (Boolean.FALSE.equals(call.getBoolean("ask", true))) {
                JSObject r = obj("events", new JSONArray());
                r.put("granted", false);
                call.resolve(r);
                return;
            }
            requestPermissionForAlias("calendar", call, "agendaPermissionResult");
            return;
        }
        loadAgenda(call);
    }

    @PermissionCallback
    private void agendaPermissionResult(PluginCall call) {
        if (getPermissionState("calendar") == PermissionState.GRANTED) loadAgenda(call);
        else call.reject("Calendar permission was denied");
    }

    private void loadAgenda(PluginCall call) {
        bg(call, () -> {
            long now = System.currentTimeMillis();
            long from = call.getData().optLong("from", now);
            long to = call.getData().optLong("to", now + 7L * 86_400_000L);
            Uri.Builder b = CalendarContract.Instances.CONTENT_URI.buildUpon();
            ContentUris.appendId(b, from);
            ContentUris.appendId(b, to);
            String[] proj = {
                    CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN,
                    CalendarContract.Instances.END, CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.EVENT_LOCATION,
                    CalendarContract.Instances.CALENDAR_COLOR, CalendarContract.Instances.CALENDAR_DISPLAY_NAME};
            JSONArray events = new JSONArray();
            try (Cursor c = getContext().getContentResolver().query(b.build(), proj, null, null, CalendarContract.Instances.BEGIN + " ASC")) {
                while (c != null && c.moveToNext()) {
                    JSONObject e = new JSONObject();
                    e.put("id", c.getLong(0));
                    e.put("title", c.getString(1) == null ? "(no title)" : c.getString(1));
                    e.put("begin", c.getLong(2));
                    e.put("end", c.getLong(3));
                    e.put("allDay", c.getInt(4) == 1);
                    e.put("location", c.getString(5) == null ? "" : c.getString(5));
                    e.put("color", String.format("#%06X", 0xFFFFFF & c.getInt(6)));
                    e.put("calendar", c.getString(7) == null ? "" : c.getString(7));
                    events.put(e);
                }
            }
            JSObject r = obj("events", events);
            r.put("granted", true);
            return r;
        });
    }

    // ================= Voice, biometrics, sharing =================

    @PluginMethod
    public void dictate(PluginCall call) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_PROMPT, call.getString("prompt", "Speak your email"));
        String lang = call.getString("language");
        if (lang != null && !lang.isEmpty()) i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        try {
            startActivityForResult(call, i, "dictateResult");
        } catch (ActivityNotFoundException e) {
            call.reject("Voice typing isn't available. Install or enable the Google app.");
        }
    }

    @ActivityCallback
    private void dictateResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) { call.reject("cancelled"); return; }
        ArrayList<String> r = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        call.resolve(obj("text", r != null && !r.isEmpty() ? r.get(0) : ""));
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            int auth = Build.VERSION.SDK_INT >= 30
                    ? (BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                    : BiometricManager.Authenticators.BIOMETRIC_WEAK;
            if (BiometricManager.from(getContext()).canAuthenticate(auth) != BiometricManager.BIOMETRIC_SUCCESS) {
                JSObject r = obj("ok", true);
                r.put("available", false);
                call.resolve(r);
                return;
            }
            BiometricPrompt.PromptInfo.Builder b = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Unlock Dexter Mail")
                    .setSubtitle(call.getString("reason", "Confirm it's you"))
                    .setAllowedAuthenticators(auth);
            if (Build.VERSION.SDK_INT < 30) b.setNegativeButtonText("Cancel");
            BiometricPrompt prompt = new BiometricPrompt((FragmentActivity) getActivity(), ContextCompat.getMainExecutor(getContext()),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            JSObject r = obj("ok", true);
                            r.put("available", true);
                            call.resolve(r);
                        }

                        @Override
                        public void onAuthenticationError(int code, CharSequence msg) {
                            JSObject r = obj("ok", false);
                            r.put("available", true);
                            r.put("error", String.valueOf(msg));
                            call.resolve(r);
                        }
                    });
            prompt.authenticate(b.build());
        });
    }

    @PluginMethod
    public void getSharedContent(PluginCall call) {
        final Intent i = pendingShare;
        pendingShare = null;
        bg(call, () -> {
            JSObject d = new JSObject();
            if (i == null) return d;
            Uri data = i.getData();
            if (data != null && "mailto".equals(data.getScheme())) {
                MailTo mt = MailTo.parse(data.toString());
                if (mt.getTo() != null) d.put("to", mt.getTo());
                if (mt.getCc() != null) d.put("cc", mt.getCc());
                if (mt.getSubject() != null) d.put("subject", mt.getSubject());
                if (mt.getBody() != null) d.put("text", mt.getBody());
            }
            String[] emails = i.getStringArrayExtra(Intent.EXTRA_EMAIL);
            if (emails != null && emails.length > 0) d.put("to", String.join(", ", emails));
            if (i.getStringExtra(Intent.EXTRA_SUBJECT) != null) d.put("subject", i.getStringExtra(Intent.EXTRA_SUBJECT));
            CharSequence text = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (text != null) d.put("text", text.toString());
            ArrayList<Uri> uris = new ArrayList<>();
            if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) {
                ArrayList<Uri> list = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) uris.addAll(list);
            } else if (Intent.ACTION_SEND.equals(i.getAction())) {
                Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM);
                if (u != null) uris.add(u);
            }
            JSONArray files = new JSONArray();
            ContentResolver cr = getContext().getContentResolver();
            for (Uri u : uris) {
                try {
                    String name = "file";
                    long size = -1;
                    try (Cursor c = cr.query(u, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
                        if (c != null && c.moveToFirst()) { name = c.getString(0); size = c.getLong(1); }
                    } catch (Exception ignored) {}
                    if (size > 25L * 1024 * 1024) continue;
                    byte[] bytes;
                    try (InputStream in = cr.openInputStream(u)) { bytes = MailClient.readBytes(in); }
                    JSONObject f = new JSONObject();
                    f.put("name", name);
                    String mime = cr.getType(u);
                    f.put("mime", mime == null ? "application/octet-stream" : mime);
                    f.put("size", bytes.length);
                    f.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    files.put(f);
                } catch (Exception ignored) {}
            }
            d.put("files", files);
            return d;
        });
    }

    /** Writes text to a file and opens the Android share sheet (backups / exports). */
    @PluginMethod
    public void shareFile(PluginCall call) {
        bg(call, () -> {
            String name = call.getString("name", "export.txt").replaceAll("[\\\\/:*?\"<>|]", "_");
            File dir = new File(getContext().getCacheDir(), "exports");
            if (!dir.exists() && !dir.mkdirs()) throw new Exception("Cannot create export folder");
            File f = new File(dir, name);
            try (FileOutputStream os = new FileOutputStream(f)) { os.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8)); }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
            Intent send = new Intent(Intent.ACTION_SEND).setType(call.getString("mime", "application/json"));
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Save or share " + name);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            return null;
        });
    }

    // ================= Sync & notifications =================

    @PluginMethod
    public void setSyncSettings(PluginCall call) {
        bg(call, () -> {
            AccountStore.setSync(ctx(), Boolean.TRUE.equals(call.getBoolean("enabled", true)),
                    call.getInt("intervalMinutes", 15), Boolean.TRUE.equals(call.getBoolean("realtime", true)));
            SyncWorker.apply(ctx());
            return null;
        });
    }

    @PluginMethod
    public void getSyncSettings(PluginCall call) {
        bg(call, () -> {
            JSObject r = new JSObject();
            r.put("enabled", AccountStore.syncEnabled(ctx()));
            r.put("intervalMinutes", AccountStore.syncInterval(ctx()));
            r.put("realtime", AccountStore.realtime(ctx()));
            return r;
        });
    }

    @PluginMethod
    public void syncNow(PluginCall call) {
        SyncWorker.runNow(ctx());
        call.resolve();
    }

    /** Checks every account right now and reports the result per account. */
    @PluginMethod
    public void checkNow(PluginCall call) {
        bg(call, () -> {
            JSONObject results = new JSONObject();
            for (JSONObject a : AccountStore.accounts(ctx())) {
                JSONObject r = new JSONObject();
                try {
                    r.put("ok", true);
                    r.put("count", MailClient.checkNewMail(ctx(), a, null));
                } catch (Exception e) {
                    r.put("ok", false);
                    r.put("error", MailClient.rootMessage(e));
                }
                results.put(a.optString("id"), r);
            }
            return obj("results", results);
        });
    }

    @PluginMethod
    public void notificationStatus(PluginCall call) {
        bg(call, () -> {
            Context c = ctx();
            JSObject r = new JSObject();
            boolean perm = Build.VERSION.SDK_INT < 33
                    || ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED;
            r.put("permission", perm);
            r.put("enabled", NotificationManagerCompat.from(c).areNotificationsEnabled());
            r.put("channelImportance", Notifier.mailChannelImportance(c));
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            r.put("batteryUnrestricted", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
            r.put("manufacturer", Build.MANUFACTURER);
            r.put("sdk", Build.VERSION.SDK_INT);
            r.put("realtime", AccountStore.realtime(c));
            r.put("syncEnabled", AccountStore.syncEnabled(c));
            r.put("checks", AccountStore.jsonObject(c, "checks"));
            return r;
        });
    }

    @PluginMethod
    public void testNotification(PluginCall call) {
        call.resolve(obj("posted", Notifier.test(ctx())));
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Context c = getContext();
        Intent i;
        String channel = call.getString("channel");
        if (channel != null && Build.VERSION.SDK_INT >= 26) {
            Notifier.ensureChannels(c);
            i = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, c.getPackageName())
                    .putExtra(Settings.EXTRA_CHANNEL_ID, channel);
        } else {
            i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, c.getPackageName());
        }
        startSafely(i, call);
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
        try {
            getActivity().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            startSafely(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS), call);
        }
    }

    /** Opens the manufacturer's "Autostart / background launch" screen where one exists. */
    @PluginMethod
    public void openAutostartSettings(PluginCall call) {
        String[][] candidates = {
                {"com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"},
                {"com.transsion.phonemaster", "com.cyin.himgr.autostart.AutoStartActivity"},
                {"com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"},
                {"com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"},
                {"com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"},
                {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"},
                {"com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"},
                {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
                {"com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"},
                {"com.oneplus.security", "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity"},
                {"com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"},
                {"com.asus.mobilemanager", "com.asus.mobilemanager.autostart.AutoStartActivity"},
        };
        for (String[] c : candidates) {
            try {
                Intent i = new Intent().setComponent(new ComponentName(c[0], c[1])).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(i);
                call.resolve(obj("opened", true));
                return;
            } catch (Exception ignored) {}
        }
        Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        try { getActivity().startActivity(details); } catch (Exception ignored) {}
        call.resolve(obj("opened", false));
    }

    private void startSafely(Intent i, PluginCall call) {
        try {
            getActivity().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName())));
                call.resolve();
            } catch (Exception e2) { call.reject("Could not open settings"); }
        }
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationPermissionResult");
            return;
        }
        resolvePermission(call);
    }

    @PermissionCallback
    private void notificationPermissionResult(PluginCall call) {
        resolvePermission(call);
    }

    private void resolvePermission(PluginCall call) {
        call.resolve(obj("granted", NotificationManagerCompat.from(ctx()).areNotificationsEnabled()));
    }

    @PluginMethod
    public void getLaunchMessage(PluginCall call) {
        JSObject r = launchMessage != null ? launchMessage : new JSObject();
        launchMessage = null;
        r.put("share", pendingShare != null);
        call.resolve(r);
    }

    // ================= Setup transfer (config file) =================

    private static String b64(byte[] b) { return Base64.encodeToString(b, Base64.NO_WRAP); }

    /** Adds the accounts (with passwords) to the settings from the web layer and encrypts everything. */
    @PluginMethod
    public void sealConfig(PluginCall call) {
        bg(call, () -> {
            JSONObject payload = new JSONObject(call.getString("payload", "{}"));
            JSONArray accounts = new JSONArray();
            for (JSONObject a : AccountStore.accounts(ctx())) accounts.put(a);
            payload.put("accounts", accounts);
            byte[] salt = ConfigVault.random(16), iv = ConfigVault.random(12);
            byte[] data = ConfigVault.seal(call.getString("passphrase"), salt, iv, payload.toString().getBytes(StandardCharsets.UTF_8));
            JSONObject file = new JSONObject();
            file.put("app", "Dexter Mail");
            file.put("kind", "config");
            file.put("format", 1);
            file.put("iterations", ConfigVault.ITERATIONS);
            file.put("salt", b64(salt));
            file.put("iv", b64(iv));
            file.put("data", b64(data));
            return obj("data", file.toString());
        });
    }

    /** Decrypts a config file, stores its accounts and returns the remaining settings. */
    @PluginMethod
    public void openConfig(PluginCall call) {
        bg(call, () -> {
            JSONObject file = new JSONObject(call.getString("data", "{}"));
            if (file.optInt("format") != 1) throw new Exception("This config file needs a newer version of Dexter Mail");
            byte[] plain;
            try {
                plain = ConfigVault.open(call.getString("passphrase"), file.getInt("iterations"),
                        Base64.decode(file.getString("salt"), Base64.DEFAULT), Base64.decode(file.getString("iv"), Base64.DEFAULT),
                        Base64.decode(file.getString("data"), Base64.DEFAULT));
            } catch (java.security.GeneralSecurityException e) {
                throw new Exception("Wrong password, or the file is damaged");
            }
            JSONObject payload = new JSONObject(new String(plain, StandardCharsets.UTF_8));
            JSONArray incoming = payload.optJSONArray("accounts");
            payload.remove("accounts");
            int added = 0, updated = 0;
            JSONObject idMap = new JSONObject();
            for (int i = 0; incoming != null && i < incoming.length(); i++) {
                JSONObject a = incoming.getJSONObject(i);
                JSONObject existing = AccountStore.account(ctx(), a.optString("id"));
                if (existing == null) {
                    for (JSONObject x : AccountStore.accounts(ctx())) {
                        if (x.optString("email").equalsIgnoreCase(a.optString("email"))
                                && x.optString("imapHost").equalsIgnoreCase(a.optString("imapHost"))) { existing = x; break; }
                    }
                    if (existing != null) {
                        idMap.put(a.optString("id"), existing.optString("id"));
                        a.put("id", existing.optString("id"));
                    }
                }
                if (existing == null) added++;
                else {
                    updated++;
                    if (a.optString("password").isEmpty()) a.put("password", existing.optString("password"));
                }
                AccountStore.saveAccount(ctx(), a);
                MailClient.dropStore(a.optString("id"));
            }
            SyncWorker.apply(ctx());
            JSObject counts = new JSObject();
            counts.put("added", added);
            counts.put("updated", updated);
            JSObject r = obj("payload", payload.toString());
            r.put("accounts", counts);
            r.put("idMap", idMap);
            return r;
        });
    }

    // ================= Secure storage (AI keys, tasks, rules …) =================

    @PluginMethod
    public void secureSet(PluginCall call) {
        bg(call, () -> { AccountStore.set(ctx(), call.getString("key"), call.getString("value")); return null; });
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        bg(call, () -> {
            String v = AccountStore.get(ctx(), call.getString("key"));
            return obj("value", v == null ? JSONObject.NULL : v);
        });
    }
}
