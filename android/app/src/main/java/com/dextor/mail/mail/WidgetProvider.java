package com.dextor.mail.mail;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.widget.RemoteViews;

import com.dextor.mail.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Iterator;
import java.util.List;

/** Home-screen widget: total unread + latest new mail. */
public class WidgetProvider extends AppWidgetProvider {
    private static final int[] LINES = {R.id.w_line1, R.id.w_line2, R.id.w_line3, R.id.w_line4};

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        refresh(context);
    }

    /** Records unread count (and new messages, if any) for an account and redraws widgets. */
    public static synchronized void update(Context ctx, String accountId, int unread, List<JSONObject> fresh) {
        try {
            JSONObject state = AccountStore.jsonObject(ctx, "widget");
            JSONObject counts = state.optJSONObject("unread");
            if (counts == null) counts = new JSONObject();
            counts.put(accountId, unread);
            state.put("unread", counts);
            if (fresh != null && !fresh.isEmpty()) {
                JSONArray latest = state.optJSONArray("latest");
                JSONArray next = new JSONArray();
                for (int i = fresh.size() - 1; i >= 0 && next.length() < 4; i--) {
                    JSONObject m = fresh.get(i);
                    JSONObject o = new JSONObject();
                    o.put("sender", Notifier.senderName(m.optJSONArray("from")));
                    o.put("subject", m.optString("subject"));
                    next.put(o);
                }
                if (latest != null) for (int i = 0; i < latest.length() && next.length() < 4; i++) next.put(latest.get(i));
                state.put("latest", next);
            }
            AccountStore.set(ctx, "widget", state.toString());
        } catch (Exception ignored) {}
        refresh(ctx);
    }

    public static void refresh(Context ctx) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            ComponentName cn = new ComponentName(ctx, WidgetProvider.class);
            if (mgr.getAppWidgetIds(cn).length == 0) return;
            JSONObject state = AccountStore.jsonObject(ctx, "widget");
            int total = 0;
            JSONObject counts = state.optJSONObject("unread");
            if (counts != null) {
                for (Iterator<String> it = counts.keys(); it.hasNext(); ) {
                    String id = it.next();
                    if (AccountStore.account(ctx, id) != null) total += counts.optInt(id);
                }
            }
            RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_mail);
            v.setTextViewText(R.id.w_count, total == 0 ? "All read" : total + " unread");
            JSONArray latest = state.optJSONArray("latest");
            for (int i = 0; i < LINES.length; i++) {
                JSONObject m = latest != null ? latest.optJSONObject(i) : null;
                if (m == null) {
                    v.setTextViewText(LINES[i], i == 0 ? "No new mail yet" : "");
                } else {
                    v.setTextViewText(LINES[i], m.optString("sender") + " · " + m.optString("subject"));
                }
            }
            PendingIntent open = Notifier.screenIntent(ctx, null, 9001);
            PendingIntent compose = Notifier.screenIntent(ctx, "compose", 9002);
            v.setOnClickPendingIntent(R.id.w_root, open);
            v.setOnClickPendingIntent(R.id.w_compose, compose);
            mgr.updateAppWidget(cn, v);
        } catch (Exception ignored) {}
    }
}
