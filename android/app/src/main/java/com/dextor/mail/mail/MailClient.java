package com.dextor.mail.mail;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import androidx.core.content.FileProvider;

import com.sun.mail.imap.IMAPFolder;
import com.sun.mail.imap.IMAPMessage;
import com.sun.mail.imap.IMAPStore;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;

import javax.activation.DataHandler;
import javax.mail.Address;
import javax.mail.FetchProfile;
import javax.mail.Flags;
import javax.mail.Folder;
import javax.mail.Message;
import javax.mail.MessagingException;
import javax.mail.Multipart;
import javax.mail.Part;
import javax.mail.Session;
import javax.mail.Store;
import javax.mail.Transport;
import javax.mail.UIDFolder;
import javax.mail.internet.InternetAddress;
import javax.mail.internet.MimeBodyPart;
import javax.mail.internet.MimeMessage;
import javax.mail.internet.MimeMultipart;
import javax.mail.internet.MimeUtility;
import javax.mail.search.BodyTerm;
import javax.mail.search.FromStringTerm;
import javax.mail.search.OrTerm;
import javax.mail.search.RecipientStringTerm;
import javax.mail.search.SearchTerm;
import javax.mail.search.SubjectTerm;
import javax.mail.util.ByteArrayDataSource;

/** IMAP + SMTP operations. All methods block and must run off the main thread. */
public final class MailClient {
    private static final Map<String, Store> stores = new HashMap<>();

    private MailClient() {}

    // ================= Connections =================

    static Properties imapProps(JSONObject a) {
        Properties p = new Properties();
        String sec = a.optString("imapSecurity", "ssl");
        String proto = "ssl".equals(sec) ? "imaps" : "imap";
        p.put("mail.store.protocol", proto);
        p.put("mail." + proto + ".host", a.optString("imapHost"));
        p.put("mail." + proto + ".port", String.valueOf(a.optInt("imapPort", 993)));
        p.put("mail." + proto + ".connectiontimeout", "20000");
        p.put("mail." + proto + ".timeout", "60000");
        p.put("mail." + proto + ".partialfetch", "true");
        p.put("mail." + proto + ".fetchsize", "1048576");
        if ("ssl".equals(sec)) p.put("mail.imaps.ssl.checkserveridentity", "true");
        if ("starttls".equals(sec)) {
            p.put("mail.imap.starttls.enable", "true");
            p.put("mail.imap.starttls.required", "true");
            p.put("mail.imap.ssl.checkserveridentity", "true");
        }
        return p;
    }

    static Properties smtpProps(JSONObject a) {
        Properties p = new Properties();
        String sec = a.optString("smtpSecurity", "ssl");
        String proto = "ssl".equals(sec) ? "smtps" : "smtp";
        p.put("mail.transport.protocol", proto);
        p.put("mail." + proto + ".host", a.optString("smtpHost"));
        p.put("mail." + proto + ".port", String.valueOf(a.optInt("smtpPort", 465)));
        p.put("mail." + proto + ".auth", "true");
        p.put("mail." + proto + ".connectiontimeout", "20000");
        p.put("mail." + proto + ".timeout", "60000");
        if ("ssl".equals(sec)) p.put("mail.smtps.ssl.checkserveridentity", "true");
        if ("starttls".equals(sec)) {
            p.put("mail.smtp.starttls.enable", "true");
            p.put("mail.smtp.starttls.required", "true");
            p.put("mail.smtp.ssl.checkserveridentity", "true");
        }
        return p;
    }

    static String user(JSONObject a) {
        String u = a.optString("username");
        return u.isEmpty() ? a.optString("email") : u;
    }

    /** Opens a brand new IMAP connection (caller owns it). */
    static Store connect(JSONObject a) throws MessagingException {
        Properties p = imapProps(a);
        Session s = Session.getInstance(p);
        Store store = s.getStore(p.getProperty("mail.store.protocol"));
        store.connect(a.optString("imapHost"), a.optInt("imapPort", 993), user(a), a.optString("password"));
        return store;
    }

    /** Shared, cached IMAP connection for UI calls. */
    static Store store(Context ctx, String accountId) throws Exception {
        synchronized (stores) {
            Store s = stores.get(accountId);
            if (s != null && s.isConnected()) return s;
            JSONObject a = requireAccount(ctx, accountId);
            s = connect(a);
            stores.put(accountId, s);
            return s;
        }
    }

    static void dropStore(String accountId) {
        synchronized (stores) {
            Store s = stores.remove(accountId);
            if (s != null) try { s.close(); } catch (Exception ignored) {}
        }
    }

    static JSONObject requireAccount(Context ctx, String id) throws Exception {
        JSONObject a = AccountStore.account(ctx, id);
        if (a == null) throw new Exception("Account not found");
        return a;
    }

    /** Runs an op, retrying once on a stale connection. */
    interface StoreOp<T> { T run(Store s) throws Exception; }

    static <T> T withStore(Context ctx, String accountId, StoreOp<T> op) throws Exception {
        try {
            return op.run(store(ctx, accountId));
        } catch (javax.mail.FolderClosedException | javax.mail.StoreClosedException e) {
            dropStore(accountId);
            return op.run(store(ctx, accountId));
        }
    }

    public static void testAccount(JSONObject a) throws Exception {
        Store s;
        try {
            s = connect(a);
            s.close();
        } catch (javax.mail.AuthenticationFailedException e) {
            throw new Exception("IMAP login failed – check username/password (Gmail, Yahoo, iCloud & Outlook need an App Password). " + nz(e.getMessage()));
        } catch (MessagingException e) {
            throw new Exception("IMAP connection failed: " + rootMessage(e));
        }
        try {
            Properties p = smtpProps(a);
            Session session = Session.getInstance(p);
            Transport t = session.getTransport(p.getProperty("mail.transport.protocol"));
            t.connect(a.optString("smtpHost"), a.optInt("smtpPort", 465), user(a), a.optString("password"));
            t.close();
        } catch (javax.mail.AuthenticationFailedException e) {
            throw new Exception("SMTP login failed – check username/password. " + nz(e.getMessage()));
        } catch (MessagingException e) {
            throw new Exception("SMTP connection failed: " + rootMessage(e));
        }
    }

    // ================= Folders =================

    /** The role the server itself marked on a folder (RFC 6154), or null. */
    static String markedRole(Folder f) throws MessagingException {
        if (f instanceof IMAPFolder) {
            String[] attrs = ((IMAPFolder) f).getAttributes();
            if (attrs != null) for (String at : attrs) {
                switch (at.toLowerCase(Locale.ROOT)) {
                    case "\\sent": return "sent";
                    case "\\drafts": return "drafts";
                    case "\\trash": return "trash";
                    case "\\junk": return "junk";
                    case "\\archive": return "archive";
                    case "\\all": return "all";
                    case "\\flagged": return "flagged";
                }
            }
        }
        return null;
    }

    static String role(Folder f) throws MessagingException {
        if ("INBOX".equalsIgnoreCase(f.getFullName())) return "inbox";
        String marked = markedRole(f);
        if (marked != null) return marked;
        String n = f.getName().toLowerCase(Locale.ROOT);
        if (n.matches("sent|sent items|sent mail|sent messages|gesendet|enviados|envoyés")) return "sent";
        if (n.matches("drafts?|entwürfe|borradores|brouillons")) return "drafts";
        if (n.matches("trash|deleted|deleted items|deleted messages|bin|papierkorb|corbeille|papelera")) return "trash";
        if (n.matches("junk|spam|junk e-mail|junk email|bulk mail|bulk")) return "junk";
        if (n.matches("archive|archives|all mail")) return "archive";
        return "other";
    }

    static boolean selectable(Folder f) throws MessagingException {
        return (f.getType() & Folder.HOLDS_MESSAGES) != 0;
    }

    public static JSONArray listFolders(Context ctx, String accountId) throws Exception {
        return withStore(ctx, accountId, s -> {
            JSONArray out = new JSONArray();
            Folder[] all = s.getDefaultFolder().list("*");
            for (Folder f : all) {
                JSONObject o = new JSONObject();
                char sep = f.getSeparator();
                String full = f.getFullName();
                int depth = 0;
                for (char c : full.toCharArray()) if (c == sep) depth++;
                boolean sel = selectable(f);
                o.put("fullName", full);
                o.put("name", "INBOX".equalsIgnoreCase(full) ? "Inbox" : f.getName());
                o.put("role", role(f));
                o.put("special", markedRole(f) != null);
                o.put("depth", depth);
                o.put("selectable", sel);
                int unread = 0, total = 0;
                if (sel) {
                    try { unread = f.getUnreadMessageCount(); total = f.getMessageCount(); } catch (MessagingException ignored) {}
                }
                o.put("unread", Math.max(unread, 0));
                if ("inbox".equals(o.optString("role"))) WidgetProvider.update(ctx, accountId, Math.max(unread, 0), null);
                o.put("total", Math.max(total, 0));
                out.put(o);
            }
            return out;
        });
    }

    /**
     * Finds the folder with a given role (sent, trash, …) or null. Servers often have several (Sent, Sent Items…):
     * the server-marked one wins, then the one holding the most mail, then the least nested. Same order as lib/folders.ts.
     */
    static Folder folderByRole(Store s, String wanted) throws MessagingException {
        List<Folder> found = new ArrayList<>();
        for (Folder f : s.getDefaultFolder().list("*")) {
            if (selectable(f) && wanted.equals(role(f))) found.add(f);
        }
        if (found.size() < 2) return found.isEmpty() ? null : found.get(0);
        Folder best = null;
        long bestScore = -1;
        for (Folder f : found) {
            int count = 0;
            try { count = Math.max(0, f.getMessageCount()); } catch (MessagingException ignored) {}
            char sep = f.getSeparator();
            int depth = 0;
            for (char c : f.getFullName().toCharArray()) if (c == sep) depth++;
            long score = (markedRole(f) != null ? 1L << 62 : 0) + ((long) count << 16) + (0xFFFF - depth);
            if (score > bestScore) { best = f; bestScore = score; }
        }
        return best;
    }

    public static void createFolder(Context ctx, String accountId, String name) throws Exception {
        withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(name);
            if (f.exists()) throw new Exception("Folder already exists");
            if (!f.create(Folder.HOLDS_MESSAGES)) throw new Exception("Server refused to create the folder");
            f.setSubscribed(true);
            return null;
        });
    }

    // ================= Message lists =================

    static FetchProfile headerProfile() {
        FetchProfile fp = new FetchProfile();
        fp.add(FetchProfile.Item.ENVELOPE);
        fp.add(FetchProfile.Item.FLAGS);
        fp.add(FetchProfile.Item.CONTENT_INFO);
        fp.add(UIDFolder.FetchProfileItem.UID);
        fp.add("List-Unsubscribe");
        fp.add("Precedence");
        return fp;
    }

    static JSONArray addrs(Address[] list) throws JSONException {
        JSONArray arr = new JSONArray();
        if (list == null) return arr;
        for (Address ad : list) {
            JSONObject o = new JSONObject();
            if (ad instanceof InternetAddress) {
                InternetAddress ia = (InternetAddress) ad;
                if (ia.getPersonal() != null) o.put("name", ia.getPersonal());
                o.put("email", nz(ia.getAddress()));
            } else {
                o.put("email", ad.toString());
            }
            arr.put(o);
        }
        return arr;
    }

    static JSONObject header(UIDFolder uf, Message m) throws Exception {
        JSONObject o = new JSONObject();
        o.put("uid", uf.getUID(m));
        o.put("subject", nz(m.getSubject()));
        o.put("from", addrs(m.getFrom()));
        o.put("to", addrs(m.getRecipients(Message.RecipientType.TO)));
        o.put("cc", addrs(m.getRecipients(Message.RecipientType.CC)));
        Date d = m.getReceivedDate() != null ? m.getReceivedDate() : m.getSentDate();
        o.put("date", d != null ? d.getTime() : 0);
        Flags fl = m.getFlags();
        o.put("seen", fl.contains(Flags.Flag.SEEN));
        o.put("flagged", fl.contains(Flags.Flag.FLAGGED));
        o.put("answered", fl.contains(Flags.Flag.ANSWERED));
        boolean att = false;
        try { att = m.isMimeType("multipart/mixed") || m.isMimeType("application/*"); } catch (Exception ignored) {}
        o.put("hasAttachments", att);
        if (m instanceof MimeMessage) o.put("messageId", nz(((MimeMessage) m).getMessageID()));
        boolean bulk = false;
        try {
            String[] lu = m.getHeader("List-Unsubscribe");
            String[] pr = m.getHeader("Precedence");
            bulk = (lu != null && lu.length > 0) || (pr != null && pr.length > 0 && pr[0].toLowerCase(Locale.ROOT).matches(".*(bulk|list|junk).*"));
        } catch (Exception ignored) {}
        o.put("bulk", bulk);
        return o;
    }

    static JSONArray headers(Folder f, Message[] msgs) throws Exception {
        f.fetch(msgs, headerProfile());
        UIDFolder uf = (UIDFolder) f;
        List<Message> list = new ArrayList<>(Arrays.asList(msgs));
        Collections.reverse(list); // newest first
        JSONArray out = new JSONArray();
        for (Message m : list) {
            try { out.put(header(uf, m)); } catch (Exception ignored) { /* skip malformed */ }
        }
        return out;
    }

    public static JSONObject listMessages(Context ctx, String accountId, String folder, int offset, int limit) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_ONLY);
            try {
                int total = f.getMessageCount();
                JSONObject res = new JSONObject();
                res.put("total", total);
                int end = total - offset;
                if (end < 1) { res.put("messages", new JSONArray()); return res; }
                int start = Math.max(1, end - limit + 1);
                res.put("messages", headers(f, f.getMessages(start, end)));
                return res;
            } finally { closeQuietly(f); }
        });
    }

    public static JSONArray search(Context ctx, String accountId, String folder, String q, int limit) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_ONLY);
            try {
                SearchTerm term = new OrTerm(new SearchTerm[]{
                        new SubjectTerm(q), new FromStringTerm(q),
                        new RecipientStringTerm(Message.RecipientType.TO, q), new BodyTerm(q)});
                Message[] found = f.search(term);
                if (found.length > limit) found = Arrays.copyOfRange(found, found.length - limit, found.length);
                return headers(f, found);
            } finally { closeQuietly(f); }
        });
    }

    // ================= Single message =================

    static class Parsed {
        String html, text, ics;
        final List<Part> attachments = new ArrayList<>();
        final Map<String, String> cids = new HashMap<>();
    }

    static final int K_MULTI = 0, K_HTML = 1, K_TEXT = 2, K_ICS = 3, K_CID = 4, K_ATT = 5;

    /** Classifies a MIME part. Shared by the full parser and the light attachment scanner so indexes match. */
    static int kind(Part p) throws MessagingException {
        if (p.isMimeType("multipart/*")) return K_MULTI;
        boolean attDisp = Part.ATTACHMENT.equalsIgnoreCase(p.getDisposition());
        if (p.isMimeType("message/rfc822")) return K_ATT;
        if (p.isMimeType("text/calendar") || p.isMimeType("application/ics")) return attDisp ? K_ATT : K_ICS;
        boolean isAtt = attDisp || (safeFileName(p) != null && !p.isMimeType("text/*"));
        if (!isAtt && p.isMimeType("text/html")) return K_HTML;
        if (!isAtt && p.isMimeType("text/plain")) return K_TEXT;
        if (!attDisp && p instanceof MimeBodyPart && p.isMimeType("image/*")
                && ((MimeBodyPart) p).getContentID() != null && p.getSize() < 3_000_000) return K_CID;
        return K_ATT;
    }

    static void walk(Part p, Parsed out) throws Exception {
        switch (kind(p)) {
            case K_MULTI: {
                Multipart mp = (Multipart) p.getContent();
                for (int i = 0; i < mp.getCount(); i++) walk(mp.getBodyPart(i), out);
                return;
            }
            case K_HTML: {
                String h = readText(p);
                out.html = out.html == null ? h : out.html + "<hr>" + h;
                return;
            }
            case K_TEXT: {
                String t = readText(p);
                out.text = out.text == null ? t : out.text + "\n\n" + t;
                return;
            }
            case K_ICS:
                if (out.ics == null) out.ics = readText(p);
                return;
            case K_CID: {
                String cid = ((MimeBodyPart) p).getContentID().replaceAll("[<>]", "");
                byte[] bytes = readBytes(p.getInputStream());
                String mime = p.getContentType().split(";")[0].trim();
                out.cids.put(cid, "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP));
                return;
            }
            default:
                if (out.ics == null && (p.isMimeType("text/calendar") || p.isMimeType("application/ics"))) {
                    try { out.ics = readText(p); } catch (Exception ignored) {}
                }
                out.attachments.add(p);
        }
    }

    /** Attachment scan that reads only BODYSTRUCTURE (no downloads). */
    static void collectAttachments(Part p, List<Part> out) throws Exception {
        int k = kind(p);
        if (k == K_MULTI) {
            Multipart mp = (Multipart) p.getContent();
            for (int i = 0; i < mp.getCount(); i++) collectAttachments(mp.getBodyPart(i), out);
        } else if (k == K_ATT) {
            out.add(p);
        }
    }

    static String nameOf(Part p, int index) {
        String name = safeFileName(p);
        if (name != null) return name;
        try { if (p.isMimeType("message/rfc822")) return "message.eml"; } catch (Exception ignored) {}
        return "attachment-" + (index + 1);
    }

    static String mimeOf(Part p) {
        try { return p.getContentType().split(";")[0].trim().toLowerCase(Locale.ROOT); } catch (Exception e) { return "application/octet-stream"; }
    }

    static Parsed parse(Message m) throws Exception {
        Parsed p = new Parsed();
        walk(m, p);
        if (p.html != null && !p.cids.isEmpty()) {
            for (Map.Entry<String, String> e : p.cids.entrySet()) {
                p.html = p.html.replace("cid:" + e.getKey(), e.getValue());
            }
        }
        return p;
    }

    /** peek = read for background processing: leaves the message unread and keeps its notification. */
    public static JSONObject getMessage(Context ctx, String accountId, String folder, long uid, boolean peek) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(peek ? Folder.READ_ONLY : Folder.READ_WRITE);
            try {
                Message m = ((UIDFolder) f).getMessageByUID(uid);
                if (m == null) throw new Exception("Message no longer exists on the server");
                f.fetch(new Message[]{m}, headerProfile());
                if (peek && m instanceof IMAPMessage) ((IMAPMessage) m).setPeek(true);
                JSONObject o = header((UIDFolder) f, m);
                Parsed parsed = parse(m);
                if (parsed.html != null) o.put("html", parsed.html);
                if (parsed.text != null) o.put("text", parsed.text);
                if (parsed.ics != null) o.put("ics", parsed.ics);
                JSONArray atts = new JSONArray();
                for (int i = 0; i < parsed.attachments.size(); i++) {
                    Part p = parsed.attachments.get(i);
                    JSONObject a = new JSONObject();
                    a.put("index", i);
                    String name = safeFileName(p);
                    if (name == null) name = p.isMimeType("message/rfc822") ? "message.eml" : "attachment-" + (i + 1);
                    a.put("name", name);
                    a.put("mime", p.getContentType().split(";")[0].trim().toLowerCase(Locale.ROOT));
                    a.put("size", Math.max(p.getSize(), 0));
                    atts.put(a);
                }
                o.put("attachments", atts);
                o.put("hasAttachments", atts.length() > 0);
                o.put("replyTo", addrs(m.getReplyTo()));
                String[] unsub = m.getHeader("List-Unsubscribe");
                if (unsub != null && unsub.length > 0) o.put("unsubscribe", unsub[0].replaceAll("\\s+", ""));
                String[] unsubPost = m.getHeader("List-Unsubscribe-Post");
                if (unsubPost != null && unsubPost.length > 0) o.put("unsubscribePost", unsubPost[0]);
                String[] refs = m.getHeader("References");
                if (refs != null && refs.length > 0) o.put("references", refs[0].replaceAll("\\s+", " "));
                if (!peek) {
                    if (!m.isSet(Flags.Flag.SEEN)) m.setFlag(Flags.Flag.SEEN, true);
                    o.put("seen", true);
                    Notifier.cancel(ctx, accountId, uid);
                }
                return o;
            } finally { closeQuietly(f); }
        });
    }

    static Part findAttachment(Message m, int index) throws Exception {
        Parsed p = parse(m);
        if (index < 0 || index >= p.attachments.size()) throw new Exception("Attachment not found");
        return p.attachments.get(index);
    }

    public static void openAttachment(Context ctx, String accountId, String folder, long uid, int index) throws Exception {
        withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_ONLY);
            try {
                Message m = ((UIDFolder) f).getMessageByUID(uid);
                Part part = findAttachment(m, index);
                String name = safeFileName(part);
                if (name == null) name = part.isMimeType("message/rfc822") ? "message.eml" : "attachment";
                name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
                File dir = new File(ctx.getCacheDir(), "attachments");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Cannot create cache folder");
                File out = new File(dir, name);
                try (InputStream in = part.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                }
                String mime = part.getContentType().split(";")[0].trim().toLowerCase(Locale.ROOT);
                String ext = MimeTypeMap.getFileExtensionFromUrl(name);
                if ((mime.isEmpty() || mime.equals("application/octet-stream")) && ext != null) {
                    String guess = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
                    if (guess != null) mime = guess;
                }
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", out);
                Intent view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(uri, mime);
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(view, "Open " + name);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(chooser);
                return null;
            } finally { closeQuietly(f); }
        });
    }

    // ================= Flags / move / delete =================

    static Message[] byUids(Folder f, long[] uids) throws MessagingException {
        Message[] msgs = ((UIDFolder) f).getMessagesByUID(uids);
        List<Message> ok = new ArrayList<>();
        for (Message m : msgs) if (m != null) ok.add(m);
        return ok.toArray(new Message[0]);
    }

    public static void setFlags(Context ctx, String accountId, String folder, long[] uids, Boolean seen, Boolean flagged) throws Exception {
        withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_WRITE);
            try {
                Message[] msgs = byUids(f, uids);
                if (seen != null) f.setFlags(msgs, new Flags(Flags.Flag.SEEN), seen);
                if (flagged != null) f.setFlags(msgs, new Flags(Flags.Flag.FLAGGED), flagged);
                if (Boolean.TRUE.equals(seen)) for (long u : uids) Notifier.cancel(ctx, accountId, u);
                return null;
            } finally { closeQuietly(f); }
        });
    }

    static void moveInternal(Store s, Folder from, Message[] msgs, Folder to) throws MessagingException {
        if (msgs.length == 0) return;
        if (s instanceof IMAPStore && ((IMAPStore) s).hasCapability("MOVE")) {
            ((IMAPFolder) from).moveMessages(msgs, to);
        } else {
            from.copyMessages(msgs, to);
            from.setFlags(msgs, new Flags(Flags.Flag.DELETED), true);
            try { ((IMAPFolder) from).expunge(msgs); } catch (MessagingException e) { from.expunge(); }
        }
    }

    public static int markAllRead(Context ctx, String accountId, String folder) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_WRITE);
            try {
                Message[] unread = f.search(new javax.mail.search.FlagTerm(new Flags(Flags.Flag.SEEN), false));
                if (unread.length > 0) f.setFlags(unread, new Flags(Flags.Flag.SEEN), true);
                if ("INBOX".equalsIgnoreCase(folder)) Notifier.cancelAccount(ctx, accountId);
                return unread.length;
            } finally { closeQuietly(f); }
        });
    }

    public static void moveMessages(Context ctx, String accountId, String folder, long[] uids, String target) throws Exception {
        withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_WRITE);
            try {
                moveInternal(s, f, byUids(f, uids), s.getFolder(target));
                for (long u : uids) Notifier.cancel(ctx, accountId, u);
                return null;
            } finally { closeQuietly(f); }
        });
    }

    public static void deleteMessages(Context ctx, String accountId, String folder, long[] uids) throws Exception {
        withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            Folder trash = folderByRole(s, "trash");
            f.open(Folder.READ_WRITE);
            try {
                Message[] msgs = byUids(f, uids);
                boolean inTrash = trash != null && trash.getFullName().equals(f.getFullName());
                if (trash == null || inTrash) {
                    f.setFlags(msgs, new Flags(Flags.Flag.DELETED), true);
                    f.expunge();
                } else {
                    moveInternal(s, f, msgs, trash);
                }
                for (long u : uids) Notifier.cancel(ctx, accountId, u);
                return null;
            } finally { closeQuietly(f); }
        });
    }

    // ================= Sending =================

    static MimeMessage build(Context ctx, JSONObject a, JSONObject o, Session session) throws Exception {
        MimeMessage msg = new MimeMessage(session);
        String name = a.optString("name");
        msg.setFrom(name.isEmpty() ? new InternetAddress(a.optString("email")) : new InternetAddress(a.optString("email"), name, "UTF-8"));
        msg.setRecipients(Message.RecipientType.TO, InternetAddress.parse(normalizeList(o.optString("to")), false));
        if (!o.optString("cc").trim().isEmpty()) msg.setRecipients(Message.RecipientType.CC, InternetAddress.parse(normalizeList(o.optString("cc")), false));
        if (!o.optString("bcc").trim().isEmpty()) msg.setRecipients(Message.RecipientType.BCC, InternetAddress.parse(normalizeList(o.optString("bcc")), false));
        msg.setSubject(o.optString("subject"), "UTF-8");
        msg.setSentDate(new Date());
        if (!o.optString("inReplyTo").isEmpty()) msg.setHeader("In-Reply-To", o.optString("inReplyTo"));
        if (!o.optString("references").isEmpty()) msg.setHeader("References", o.optString("references"));
        msg.setHeader("X-Mailer", "Dexter Mail");

        MimeMultipart alt = new MimeMultipart("alternative");
        MimeBodyPart text = new MimeBodyPart();
        text.setText(o.optString("text"), "UTF-8");
        MimeBodyPart html = new MimeBodyPart();
        html.setContent(o.optString("html"), "text/html; charset=UTF-8");
        alt.addBodyPart(text);
        alt.addBodyPart(html);
        String ics = o.optString("ics");
        if (!ics.isEmpty()) {
            String method = ics.contains("METHOD:REQUEST") ? "REQUEST" : ics.contains("METHOD:CANCEL") ? "CANCEL" : "REPLY";
            MimeBodyPart cal = new MimeBodyPart();
            cal.setDataHandler(new DataHandler(new ByteArrayDataSource(ics.getBytes(StandardCharsets.UTF_8),
                    "text/calendar; charset=UTF-8; method=" + method)));
            alt.addBodyPart(cal);
        }

        List<MimeBodyPart> files = new ArrayList<>();
        JSONArray atts = o.optJSONArray("attachments");
        if (atts != null) for (int i = 0; i < atts.length(); i++) {
            JSONObject at = atts.getJSONObject(i);
            MimeBodyPart bp = new MimeBodyPart();
            byte[] data = Base64.decode(at.optString("base64"), Base64.DEFAULT);
            bp.setDataHandler(new DataHandler(new ByteArrayDataSource(data, at.optString("mime", "application/octet-stream"))));
            bp.setFileName(MimeUtility.encodeText(at.optString("name", "file"), "UTF-8", null));
            bp.setDisposition(Part.ATTACHMENT);
            files.add(bp);
        }
        JSONObject fwd = o.optJSONObject("forwardOf");
        if (fwd != null) files.addAll(forwardedParts(ctx, a.optString("id"), fwd.optString("folder"), fwd.optLong("uid")));

        if (files.isEmpty()) {
            msg.setContent(alt);
        } else {
            MimeMultipart mixed = new MimeMultipart("mixed");
            MimeBodyPart altWrap = new MimeBodyPart();
            altWrap.setContent(alt);
            mixed.addBodyPart(altWrap);
            for (MimeBodyPart bp : files) mixed.addBodyPart(bp);
            msg.setContent(mixed);
        }
        msg.saveChanges();
        return msg;
    }

    static List<MimeBodyPart> forwardedParts(Context ctx, String accountId, String folder, long uid) throws Exception {
        return withStore(ctx, accountId, s -> {
            List<MimeBodyPart> out = new ArrayList<>();
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_ONLY);
            try {
                Message m = ((UIDFolder) f).getMessageByUID(uid);
                if (m == null) return out;
                for (Part p : parse(m).attachments) {
                    MimeBodyPart bp = new MimeBodyPart();
                    String mime = p.getContentType().split(";")[0].trim();
                    bp.setDataHandler(new DataHandler(new ByteArrayDataSource(readBytes(p.getInputStream()), mime)));
                    String name = safeFileName(p);
                    if (name != null) bp.setFileName(MimeUtility.encodeText(name, "UTF-8", null));
                    bp.setDisposition(Part.ATTACHMENT);
                    out.add(bp);
                }
                return out;
            } finally { closeQuietly(f); }
        });
    }

    /** Sends a message and returns its Message-ID. */
    public static String send(Context ctx, JSONObject o) throws Exception {
        String accountId = o.optString("accountId");
        JSONObject a = requireAccount(ctx, accountId);
        Properties p = smtpProps(a);
        Session session = Session.getInstance(p);
        MimeMessage msg = build(ctx, a, o, session);
        Transport t = session.getTransport(p.getProperty("mail.transport.protocol"));
        try {
            t.connect(a.optString("smtpHost"), a.optInt("smtpPort", 465), user(a), a.optString("password"));
            t.sendMessage(msg, msg.getAllRecipients());
        } catch (javax.mail.AuthenticationFailedException e) {
            throw new Exception("SMTP login failed: " + nz(e.getMessage()));
        } catch (MessagingException e) {
            throw new Exception("Sending failed: " + rootMessage(e));
        } finally {
            try { t.close(); } catch (Exception ignored) {}
        }

        // Gmail and Microsoft save sent mail automatically; others need an explicit copy.
        String host = a.optString("smtpHost").toLowerCase(Locale.ROOT);
        if (!host.contains("gmail") && !host.contains("office365") && !host.contains("outlook")) {
            try {
                withStore(ctx, accountId, s -> {
                    Folder sent = folderByRole(s, "sent");
                    if (sent != null) {
                        msg.setFlag(Flags.Flag.SEEN, true);
                        sent.appendMessages(new Message[]{msg});
                    }
                    return null;
                });
            } catch (Exception ignored) { /* sending succeeded; copy is best-effort */ }
        }
        // Mark the original as answered
        if (!o.optString("inReplyTo").isEmpty()) {
            try {
                withStore(ctx, accountId, s -> {
                    Folder inbox = s.getFolder("INBOX");
                    inbox.open(Folder.READ_WRITE);
                    try {
                        Message[] found = inbox.search(new javax.mail.search.HeaderTerm("Message-ID", o.optString("inReplyTo")));
                        if (found.length > 0) inbox.setFlags(found, new Flags(Flags.Flag.ANSWERED), true);
                    } finally { closeQuietly(inbox); }
                    return null;
                });
            } catch (Exception ignored) {}
        }
        return msg.getMessageID();
    }

    public static void saveDraft(Context ctx, JSONObject o) throws Exception {
        String accountId = o.optString("accountId");
        JSONObject a = requireAccount(ctx, accountId);
        Session session = Session.getInstance(new Properties());
        if (o.optString("to").trim().isEmpty()) o.put("to", "");
        MimeMessage msg = buildDraftSafe(ctx, a, o, session);
        withStore(ctx, accountId, s -> {
            Folder drafts = folderByRole(s, "drafts");
            if (drafts == null) {
                drafts = s.getFolder("Drafts");
                if (!drafts.exists()) drafts.create(Folder.HOLDS_MESSAGES);
            }
            msg.setFlag(Flags.Flag.DRAFT, true);
            msg.setFlag(Flags.Flag.SEEN, true);
            drafts.appendMessages(new Message[]{msg});
            return null;
        });
    }

    static MimeMessage buildDraftSafe(Context ctx, JSONObject a, JSONObject o, Session session) throws Exception {
        try {
            return build(ctx, a, o, session);
        } catch (javax.mail.internet.AddressException e) {
            // Drafts may contain incomplete addresses; drop the recipients rather than failing.
            o.put("to", ""); o.put("cc", ""); o.put("bcc", "");
            MimeMessage m = build(ctx, a, o, session);
            m.removeHeader("To");
            return m;
        }
    }

    // ================= New mail detection =================

    /**
     * Checks INBOX for messages newer than the last seen UID and posts notifications.
     * Uses its own connection so it can run from background workers.
     */
    public static int checkNewMail(Context ctx, JSONObject a, Store existing) throws Exception {
        String id = a.optString("id");
        checkLocks.putIfAbsent(id, new Object());
        // Push, heartbeat and worker can overlap; one at a time avoids duplicate alerts.
        synchronized (checkLocks.get(id)) {
            try {
                int n = checkNewMailInner(ctx, a, existing);
                AccountStore.setCheck(ctx, id, n, null);
                return n;
            } catch (Exception e) {
                AccountStore.setCheck(ctx, id, 0, rootMessage(e));
                throw e;
            }
        }
    }

    private static final java.util.concurrent.ConcurrentHashMap<String, Object> checkLocks = new java.util.concurrent.ConcurrentHashMap<>();

    static int checkNewMailInner(Context ctx, JSONObject a, Store existing) throws Exception {
        String id = a.optString("id");
        Store s = existing != null ? existing : connect(a);
        IMAPFolder inbox = (IMAPFolder) s.getFolder("INBOX");
        boolean wasOpen = inbox.isOpen();
        if (!wasOpen) inbox.open(Folder.READ_ONLY);
        int notified = 0;
        try {
            long validity = inbox.getUIDValidity();
            long last = AccountStore.lastUid(ctx, id);
            if (last < 0 || validity != AccountStore.uidValidity(ctx, id)) {
                // First run: remember where we are without notifying old mail.
                int count = inbox.getMessageCount();
                long max = 0;
                if (count > 0) max = inbox.getUID(inbox.getMessage(count));
                AccountStore.setSyncState(ctx, id, validity, max);
                return 0;
            }
            Message[] fresh = inbox.getMessagesByUID(last + 1, UIDFolder.LASTUID);
            if (fresh.length == 0) return 0;
            inbox.fetch(fresh, headerProfile());
            long max = last;
            List<JSONObject> toNotify = new ArrayList<>();
            for (Message m : fresh) {
                long uid = inbox.getUID(m);
                if (uid <= last) continue; // "n:*" returns the last message even if older
                max = Math.max(max, uid);
                if (!m.isSet(Flags.Flag.SEEN)) {
                    JSONObject h = header(inbox, m);
                    h.put("preview", preview(m));
                    toNotify.add(h);
                }
            }
            AccountStore.setSyncState(ctx, id, validity, max);
            java.util.Set<Long> muted = Automation.applyRules(ctx, a, s, toNotify);
            List<JSONObject> visible = new ArrayList<>();
            for (JSONObject h : toNotify) if (!muted.contains(h.optLong("uid"))) visible.add(h);
            int unread = inbox.getUnreadMessageCount();
            WidgetProvider.update(ctx, id, unread, visible);
            if (a.optBoolean("notify", true) && !visible.isEmpty()) {
                notified = Notifier.notifyNew(ctx, a, visible, unread);
            }
            return notified;
        } finally {
            if (!wasOpen) closeQuietly(inbox);
            if (existing == null) try { s.close(); } catch (Exception ignored) {}
        }
    }

    /** First ~160 chars of the plain text body (for notifications). */
    static String preview(Message m) {
        try {
            if (m instanceof IMAPMessage) ((IMAPMessage) m).setPeek(true); // don't mark as read
            Parsed p = parse(m);
            String t = p.text != null ? p.text : p.html != null ? p.html.replaceAll("(?s)<style.*?</style>", " ").replaceAll("<[^>]+>", " ").replace("&nbsp;", " ") : "";
            t = t.replaceAll("\\s+", " ").trim();
            return t.length() > 160 ? t.substring(0, 160) + "…" : t;
        } catch (Exception e) {
            return "";
        }
    }

    // ================= Snooze / follow-ups / cleanup / attachments =================

    public static JSONObject snooze(Context ctx, String accountId, String folder, long uid, long until) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_WRITE);
            try {
                Message m = ((UIDFolder) f).getMessageByUID(uid);
                if (m == null) throw new Exception("Message not found");
                String mid = ((MimeMessage) m).getMessageID();
                if (mid == null) throw new Exception("This message can't be snoozed (it has no Message-ID)");
                JSONObject rec = new JSONObject();
                rec.put("id", java.util.UUID.randomUUID().toString());
                rec.put("accountId", accountId);
                rec.put("messageId", mid);
                rec.put("subject", nz(m.getSubject()));
                rec.put("from", addrs(m.getFrom()));
                rec.put("until", until);
                Folder snoozed = s.getFolder("Snoozed");
                if (!snoozed.exists()) {
                    snoozed.create(Folder.HOLDS_MESSAGES);
                    try { snoozed.setSubscribed(true); } catch (Exception ignored) {}
                }
                f.setFlags(new Message[]{m}, new Flags(Flags.Flag.SEEN), true);
                moveInternal(s, f, new Message[]{m}, snoozed);
                Notifier.cancel(ctx, accountId, uid);
                return rec;
            } finally { closeQuietly(f); }
        });
    }

    public static void unsnooze(Context ctx, JSONObject rec) throws Exception {
        String accountId = rec.optString("accountId");
        withStore(ctx, accountId, s -> {
            Folder sn = s.getFolder("Snoozed");
            if (!sn.exists()) return null;
            sn.open(Folder.READ_WRITE);
            try {
                Message[] found = sn.search(new javax.mail.search.HeaderTerm("Message-ID", rec.optString("messageId")));
                if (found.length > 0) {
                    sn.setFlags(found, new Flags(Flags.Flag.SEEN), false);
                    moveInternal(s, sn, found, s.getFolder("INBOX"));
                }
            } finally { closeQuietly(sn); }
            return null;
        });
        JSONObject a = AccountStore.account(ctx, accountId);
        if (a != null) try { checkNewMail(ctx, a, null); } catch (Exception ignored) {}
    }

    public static boolean hasReply(Context ctx, String accountId, String messageId) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder("INBOX");
            f.open(Folder.READ_ONLY);
            try {
                Message[] r = f.search(new OrTerm(new javax.mail.search.HeaderTerm("In-Reply-To", messageId),
                        new javax.mail.search.HeaderTerm("References", messageId)));
                return r.length > 0;
            } finally { closeQuietly(f); }
        });
    }

    public static int deleteFromSender(Context ctx, String accountId, String folder, String email) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            Folder trash = folderByRole(s, "trash");
            f.open(Folder.READ_WRITE);
            try {
                Message[] found = f.search(new FromStringTerm(email));
                if (found.length == 0) return 0;
                if (trash == null || trash.getFullName().equals(f.getFullName())) {
                    f.setFlags(found, new Flags(Flags.Flag.DELETED), true);
                    f.expunge();
                } else {
                    moveInternal(s, f, found, trash);
                }
                return found.length;
            } finally { closeQuietly(f); }
        });
    }

    public static JSONArray listAttachments(Context ctx, String accountId, String folder, int limit) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_ONLY);
            try {
                JSONArray out = new JSONArray();
                int total = f.getMessageCount();
                if (total == 0) return out;
                Message[] msgs = f.getMessages(Math.max(1, total - limit + 1), total);
                f.fetch(msgs, headerProfile());
                for (int i = msgs.length - 1; i >= 0; i--) {
                    Message m = msgs[i];
                    try {
                        if (!m.isMimeType("multipart/*")) continue;
                        List<Part> parts = new ArrayList<>();
                        collectAttachments(m, parts);
                        if (parts.isEmpty()) continue;
                        long uid = ((UIDFolder) f).getUID(m);
                        Date d = m.getReceivedDate() != null ? m.getReceivedDate() : m.getSentDate();
                        JSONArray from = addrs(m.getFrom());
                        for (int k = 0; k < parts.size(); k++) {
                            Part p = parts.get(k);
                            JSONObject o = new JSONObject();
                            o.put("uid", uid);
                            o.put("index", k);
                            o.put("folder", folder);
                            o.put("name", nameOf(p, k));
                            o.put("mime", mimeOf(p));
                            o.put("size", Math.max(p.getSize(), 0));
                            o.put("subject", nz(m.getSubject()));
                            o.put("from", from);
                            o.put("date", d != null ? d.getTime() : 0);
                            out.put(o);
                        }
                    } catch (Exception ignored) {}
                }
                return out;
            } finally { closeQuietly(f); }
        });
    }

    /** Returns attachment content for AI: text for text/docx, base64 otherwise (max 15 MB). */
    public static JSONObject getAttachmentData(Context ctx, String accountId, String folder, long uid, int index) throws Exception {
        return withStore(ctx, accountId, s -> {
            Folder f = s.getFolder(folder);
            f.open(Folder.READ_ONLY);
            try {
                Message m = ((UIDFolder) f).getMessageByUID(uid);
                if (m == null) throw new Exception("Message not found");
                Part part = findAttachment(m, index);
                String name = nameOf(part, index);
                String mime = mimeOf(part);
                byte[] data = readBytes(part.getInputStream());
                JSONObject o = new JSONObject();
                o.put("name", name);
                o.put("mime", mime);
                o.put("size", data.length);
                String lower = name.toLowerCase(Locale.ROOT);
                if (mime.startsWith("text/") || lower.endsWith(".txt") || lower.endsWith(".csv")) {
                    o.put("text", new String(data, StandardCharsets.UTF_8));
                } else if (lower.endsWith(".docx")) {
                    o.put("text", docxText(data));
                } else if (data.length <= 15 * 1024 * 1024) {
                    o.put("base64", Base64.encodeToString(data, Base64.NO_WRAP));
                } else {
                    throw new Exception("File is too large to analyse (max 15 MB)");
                }
                return o;
            } finally { closeQuietly(f); }
        });
    }

    static String docxText(byte[] data) throws Exception {
        try (java.util.zip.ZipInputStream z = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(data))) {
            java.util.zip.ZipEntry e;
            while ((e = z.getNextEntry()) != null) {
                if ("word/document.xml".equals(e.getName())) {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = z.read(buf)) > 0) bos.write(buf, 0, n);
                    String xml = new String(bos.toByteArray(), StandardCharsets.UTF_8);
                    return xml.replace("</w:p>", "\n").replaceAll("<[^>]+>", "")
                            .replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
                            .replaceAll("\n{3,}", "\n\n").trim();
                }
            }
        }
        return "";
    }

    // ================= Utils =================

    static String readText(Part p) throws Exception {
        try {
            Object c = p.getContent();
            if (c instanceof String) return (String) c;
            if (c instanceof InputStream) return new String(readBytes((InputStream) c), StandardCharsets.UTF_8);
            return String.valueOf(c);
        } catch (java.io.UnsupportedEncodingException e) {
            return new String(readBytes(p.getInputStream()), StandardCharsets.UTF_8);
        }
    }

    static byte[] readBytes(InputStream in) throws Exception {
        try (InputStream is = in; ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toByteArray();
        }
    }

    static String safeFileName(Part p) {
        try {
            String n = p.getFileName();
            return n == null ? null : MimeUtility.decodeText(n);
        } catch (Exception e) {
            return null;
        }
    }

    /** Accepts "a@x.com; b@y.com" as well as comma separated lists. */
    static String normalizeList(String s) {
        return s == null ? "" : s.replace(';', ',').trim();
    }

    static void closeQuietly(Folder f) {
        try { if (f != null && f.isOpen()) f.close(false); } catch (Exception ignored) {}
    }

    static String nz(String s) { return s == null ? "" : s; }

    static String rootMessage(Throwable t) {
        Throwable c = t;
        while (c.getCause() != null && c.getCause() != c) c = c.getCause();
        String m = c.getMessage();
        if (c instanceof java.net.UnknownHostException) return "Server not found (" + m + ")";
        if (c instanceof java.net.SocketTimeoutException) return "Connection timed out";
        if (c instanceof javax.net.ssl.SSLException) return "Secure connection failed – try another security setting/port (" + m + ")";
        if (c instanceof java.net.ConnectException) return "Connection refused – check server and port";
        return m != null ? m : c.getClass().getSimpleName();
    }
}
