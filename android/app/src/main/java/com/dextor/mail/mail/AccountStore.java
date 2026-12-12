package com.dextor.mail.mail;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKey;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Stores accounts (including passwords), AI keys and sync state in
 * EncryptedSharedPreferences backed by the Android Keystore.
 */
public final class AccountStore {
    private static final String FILE = "dexter_secure";
    private static SharedPreferences prefs;

    private AccountStore() {}

    public static synchronized SharedPreferences prefs(Context ctx) {
        if (prefs == null) {
            try {
                MasterKey key = new MasterKey.Builder(ctx.getApplicationContext())
                        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build();
                prefs = EncryptedSharedPreferences.create(ctx.getApplicationContext(), FILE, key,
                        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM);
            } catch (Exception e) {
                throw new RuntimeException("Secure storage unavailable: " + e.getMessage(), e);
            }
        }
        return prefs;
    }

    // ---------- Accounts ----------

    public static synchronized List<JSONObject> accounts(Context ctx) {
        List<JSONObject> out = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(prefs(ctx).getString("accounts", "[]"));
            for (int i = 0; i < arr.length(); i++) out.add(arr.getJSONObject(i));
        } catch (JSONException ignored) {}
        return out;
    }

    public static synchronized JSONObject account(Context ctx, String id) {
        for (JSONObject a : accounts(ctx)) if (id.equals(a.optString("id"))) return a;
        return null;
    }

    public static synchronized void saveAccount(Context ctx, JSONObject account) {
        List<JSONObject> list = accounts(ctx);
        JSONArray arr = new JSONArray();
        boolean replaced = false;
        for (JSONObject a : list) {
            if (a.optString("id").equals(account.optString("id"))) { arr.put(account); replaced = true; }
            else arr.put(a);
        }
        if (!replaced) arr.put(account);
        prefs(ctx).edit().putString("accounts", arr.toString()).apply();
    }

    public static synchronized void deleteAccount(Context ctx, String id) {
        JSONArray arr = new JSONArray();
        for (JSONObject a : accounts(ctx)) if (!a.optString("id").equals(id)) arr.put(a);
        prefs(ctx).edit().putString("accounts", arr.toString())
                .remove("lastUid_" + id).remove("uidValidity_" + id).apply();
    }

    /** Account JSON safe to hand to the web layer (password removed). */
    public static JSONObject publicView(JSONObject a) {
        try {
            JSONObject c = new JSONObject(a.toString());
            c.remove("password");
            return c;
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    // ---------- Generic secure key/value ----------

    public static String get(Context ctx, String key) { return prefs(ctx).getString("kv_" + key, null); }

    public static void set(Context ctx, String key, String value) { prefs(ctx).edit().putString("kv_" + key, value).apply(); }

    // ---------- Sync state ----------

    public static long lastUid(Context ctx, String accountId) { return prefs(ctx).getLong("lastUid_" + accountId, -1); }

    public static long uidValidity(Context ctx, String accountId) { return prefs(ctx).getLong("uidValidity_" + accountId, -1); }

    public static void setSyncState(Context ctx, String accountId, long uidValidity, long lastUid) {
        prefs(ctx).edit().putLong("uidValidity_" + accountId, uidValidity).putLong("lastUid_" + accountId, lastUid).apply();
    }

    public static boolean syncEnabled(Context ctx) { return prefs(ctx).getBoolean("sync_enabled", true); }

    public static int syncInterval(Context ctx) { return prefs(ctx).getInt("sync_interval", 15); }

    public static boolean realtime(Context ctx) { return prefs(ctx).getBoolean("sync_realtime", true); }

    // ---------- JSON helpers for data shared with the web layer (tasks, rules, …) ----------

    public static JSONArray jsonArray(Context ctx, String key) {
        try { String v = get(ctx, key); return v == null ? new JSONArray() : new JSONArray(v); }
        catch (JSONException e) { return new JSONArray(); }
    }

    public static JSONObject jsonObject(Context ctx, String key) {
        try { String v = get(ctx, key); return v == null ? new JSONObject() : new JSONObject(v); }
        catch (JSONException e) { return new JSONObject(); }
    }

    public static synchronized void setCheck(Context ctx, String id, int count, String error) {
        JSONObject c = jsonObject(ctx, "checks");
        try {
            JSONObject o = new JSONObject();
            o.put("at", System.currentTimeMillis());
            o.put("count", count);
            if (error != null) o.put("error", error);
            c.put(id, o);
        } catch (JSONException ignored) {}
        set(ctx, "checks", c.toString());
    }

    public static void setSync(Context ctx, boolean enabled, int interval, boolean realtime) {
        prefs(ctx).edit().putBoolean("sync_enabled", enabled).putInt("sync_interval", interval)
                .putBoolean("sync_realtime", realtime).apply();
    }
}
