package com.dextor.mail.mail;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import javax.mail.Flags;
import javax.mail.Folder;
import javax.mail.Message;
import javax.mail.Store;

/**
 * Inbox rules applied to newly arrived mail.
 * Rule JSON: {id, enabled, accountId?, field: from|subject|to|any, contains: "a, b", action: move|read|flag|delete|mute, folder?}
 */
final class Automation {
    private Automation() {}

    /** Applies rules and returns UIDs that should not trigger a notification. */
    static Set<Long> applyRules(Context ctx, JSONObject account, Store s, List<JSONObject> msgs) {
        Set<Long> muted = new HashSet<>();
        JSONArray rules = AccountStore.jsonArray(ctx, "rules");
        if (rules.length() == 0 || msgs.isEmpty()) return muted;
        String accountId = account.optString("id");

        Map<String, List<Long>> moves = new HashMap<>();
        List<Long> read = new ArrayList<>(), flag = new ArrayList<>(), del = new ArrayList<>();
        for (JSONObject m : msgs) {
            long uid = m.optLong("uid");
            for (int i = 0; i < rules.length(); i++) {
                JSONObject r = rules.optJSONObject(i);
                if (r == null || !r.optBoolean("enabled", true)) continue;
                String acc = r.optString("accountId");
                if (!acc.isEmpty() && !acc.equals(accountId)) continue;
                if (!matches(r, m)) continue;
                switch (r.optString("action")) {
                    case "move": {
                        String folder = r.optString("folder").trim();
                        if (!folder.isEmpty()) {
                            List<Long> l = moves.get(folder);
                            if (l == null) { l = new ArrayList<>(); moves.put(folder, l); }
                            l.add(uid);
                            muted.add(uid);
                        }
                        break;
                    }
                    case "read": read.add(uid); muted.add(uid); break;
                    case "flag": flag.add(uid); break;
                    case "delete": del.add(uid); muted.add(uid); break;
                    case "mute": muted.add(uid); break;
                    default: break;
                }
                break; // first matching rule wins
            }
        }
        if (moves.isEmpty() && read.isEmpty() && flag.isEmpty() && del.isEmpty()) return muted;

        Folder inbox = null;
        try {
            inbox = s.getFolder("INBOX");
            inbox.open(Folder.READ_WRITE);
            if (!read.isEmpty()) inbox.setFlags(MailClient.byUids(inbox, toArray(read)), new Flags(Flags.Flag.SEEN), true);
            if (!flag.isEmpty()) inbox.setFlags(MailClient.byUids(inbox, toArray(flag)), new Flags(Flags.Flag.FLAGGED), true);
            for (Map.Entry<String, List<Long>> e : moves.entrySet()) {
                Folder target = s.getFolder(e.getKey());
                if (!target.exists()) {
                    target.create(Folder.HOLDS_MESSAGES);
                    try { target.setSubscribed(true); } catch (Exception ignored) {}
                }
                MailClient.moveInternal(s, inbox, MailClient.byUids(inbox, toArray(e.getValue())), target);
            }
            if (!del.isEmpty()) {
                Message[] d = MailClient.byUids(inbox, toArray(del));
                Folder trash = MailClient.folderByRole(s, "trash");
                if (trash != null) MailClient.moveInternal(s, inbox, d, trash);
                else { inbox.setFlags(d, new Flags(Flags.Flag.DELETED), true); inbox.expunge(); }
            }
        } catch (Exception ignored) {
            // Rules are best-effort; never block notifications because of them.
        } finally {
            MailClient.closeQuietly(inbox);
        }
        return muted;
    }

    static boolean matches(JSONObject r, JSONObject m) {
        String field = r.optString("field", "from");
        String hay;
        switch (field) {
            case "subject": hay = m.optString("subject"); break;
            case "to": hay = addrText(m.optJSONArray("to")) + " " + addrText(m.optJSONArray("cc")); break;
            case "any": hay = addrText(m.optJSONArray("from")) + " " + m.optString("subject") + " " + addrText(m.optJSONArray("to")) + " " + m.optString("preview"); break;
            default: hay = addrText(m.optJSONArray("from"));
        }
        hay = hay.toLowerCase(Locale.ROOT);
        for (String term : r.optString("contains").toLowerCase(Locale.ROOT).split(",")) {
            String t = term.trim();
            if (!t.isEmpty() && hay.contains(t)) return true;
        }
        return false;
    }

    static String addrText(JSONArray a) {
        if (a == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < a.length(); i++) {
            JSONObject o = a.optJSONObject(i);
            if (o != null) sb.append(o.optString("name")).append(' ').append(o.optString("email")).append(' ');
        }
        return sb.toString();
    }

    static long[] toArray(List<Long> l) {
        long[] out = new long[l.size()];
        for (int i = 0; i < l.size(); i++) out[i] = l.get(i);
        return out;
    }
}
