// Implements the app's Mail API (src/lib/mail.ts) and the background jobs. Desktop counterpart of
// MailPlugin, SyncWorker, PushService, ScheduledSend and Reminders. No Electron imports, so tests can run it in Node.
const crypto = require('node:crypto');
const imap = require('./mailclient.cjs');
const vault = require('./vault.cjs');

const TICK = 20000;
const uuid = () => crypto.randomUUID();
const jsonOr = (s, def) => { try { return s ? JSON.parse(s) : def; } catch { return def; } };
const publicView = ({ password: _p, ...a }) => a;

/**
 * host = { notify({title, body, silent, onClick}), emit(event, data), saveFile(name, text), openAttachment(name, data),
 *          openCalendarFile(ics), openNotificationSettings(), badge(unread) }
 */
function createBackend(store, host) {
  const db = store.data;
  const clients = new Map();
  const watchers = new Map();
  const running = new Set();
  const checking = new Map();
  let timer = null;
  let launch = {};
  let share = null;

  const account = (id) => {
    const a = db.accounts.find((x) => x.id === id);
    if (!a) throw new Error('Account not found');
    return a;
  };
  const kv = (key, def) => jsonOr(db.kv[key], def);
  const setKv = (key, value) => { db.kv[key] = JSON.stringify(value); store.save(); };

  // ---------------- Connections ----------------

  async function client(accountId) {
    let p = clients.get(accountId);
    if (p) {
      const c = await p.catch(() => null);
      if (c?.usable) return c;
      if (clients.get(accountId) === p) clients.delete(accountId);
    }
    if (!clients.has(accountId)) clients.set(accountId, imap.connect(account(accountId)));
    p = clients.get(accountId);
    try { return await p; } catch (e) { if (clients.get(accountId) === p) clients.delete(accountId); throw e; }
  }

  /** Runs an operation, retrying once if the cached connection turned out to be closed. */
  async function withClient(accountId, fn) {
    try {
      return await fn(await client(accountId));
    } catch (e) {
      if (e.code !== 'NoConnection') throw e;
      drop(accountId);
      return fn(await client(accountId));
    }
  }

  function drop(accountId) {
    clients.get(accountId)?.then((c) => c.logout()).catch(() => {});
    clients.delete(accountId);
  }

  // ---------------- New mail ----------------

  function quietNow(q) {
    if (!q?.enabled) return false;
    const minutes = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
    const d = new Date(), now = d.getHours() * 60 + d.getMinutes(), from = minutes(q.start), to = minutes(q.end);
    return from <= to ? now >= from && now < to : now >= from || now < to;
  }

  const isVip = (vips, email = '') => (vips || []).some((v) => {
    const x = v.trim().toLowerCase(), e = email.toLowerCase();
    return x.startsWith('@') ? e.endsWith(x) : e === x;
  });

  function announce(a, messages) {
    const prefs = kv('notify_prefs', {});
    const quiet = quietNow(prefs.quiet);
    const list = messages.filter((m) => !prefs.vipOnly || isVip(prefs.vips, m.from[0]?.email));
    const label = a.label || a.email;
    for (const m of list.slice(-3)) {
      host.notify({
        title: `${m.from[0]?.name || m.from[0]?.email || 'New email'} · ${label}`,
        body: `${m.subject || '(no subject)'}\n${m.preview || ''}`,
        silent: quiet && !isVip(prefs.vips, m.from[0]?.email),
        onClick: () => host.emit('openMessage', { accountId: a.id, folder: 'INBOX', uid: m.uid }),
      });
    }
    if (list.length > 3) host.notify({ title: `${list.length - 3} more new emails`, body: label, silent: true });
    return list.length;
  }

  async function checkAccount(a) {
    let c;
    try {
      c = await imap.connect(a);
      const { state, fresh } = await imap.newMail(c, db.state[a.id]);
      db.state[a.id] = state;
      let count = 0;
      if (fresh.length) {
        const muted = await imap.applyRules(c, a.id, kv('rules', []), fresh);
        const visible = fresh.filter((m) => !muted.has(m.uid));
        if (a.notify !== false) count = announce(a, visible);
        host.emit('newMail', { accountId: a.id });
      }
      db.checks[a.id] = { at: Date.now(), count };
      store.save();
      return count;
    } catch (e) {
      db.checks[a.id] = { at: Date.now(), count: 0, error: e.message };
      store.save();
      throw e;
    } finally { c?.logout().catch(() => {}); }
  }

  /** One check per account at a time, so push and the timer never notify twice. */
  function check(a) {
    const next = (checking.get(a.id) || Promise.resolve()).catch(() => {}).then(() => checkAccount(a));
    checking.set(a.id, next);
    return next;
  }

  const checkAll = () => Promise.all(db.accounts.map((a) => check(a).catch(() => 0)));

  // ---------------- Instant push (IMAP IDLE) ----------------

  function unwatch() {
    for (const w of watchers.values()) { w.stopped = true; clearTimeout(w.retry); w.client?.close(); }
    watchers.clear();
  }

  function watch() {
    unwatch();
    if (!timer || !db.sync.enabled || !db.sync.realtime) return;
    for (const a of db.accounts) {
      const w = { stopped: false };
      watchers.set(a.id, w);
      const again = () => { clearTimeout(w.retry); if (!w.stopped) w.retry = setTimeout(start, 60000); };
      const start = async () => {
        try {
          const c = await imap.connect(a);
          if (w.stopped) return c.close();
          w.client = c;
          c.on('close', again);
          await c.mailboxOpen('INBOX', { readOnly: true });
          c.on('exists', () => check(a).catch(() => {}));
          await check(a);
        } catch { if (!w.client?.usable) again(); }
      };
      start();
    }
  }

  // ---------------- Timed jobs ----------------

  async function once(key, fn) {
    if (running.has(key)) return;
    running.add(key);
    try { await fn(); } catch (e) { console.error(key, e.message); } finally { running.delete(key); }
  }

  async function sendScheduled(rec) {
    rec.sending = true;
    try {
      const m = rec.message;
      await imap.send(account(m.accountId), m, () => client(m.accountId));
      db.scheduled = db.scheduled.filter((x) => x !== rec);
      host.notify({ title: 'Scheduled email sent', body: `${m.subject || '(no subject)'} → ${m.to}` });
    } catch (e) {
      rec.attempts = (rec.attempts || 0) + 1;
      rec.retryAt = Date.now() + 60000 * 2 ** rec.attempts;
      if (rec.attempts >= 5) {
        rec.failed = true;
        host.notify({ title: 'Scheduled email failed', body: `${rec.message.subject}: ${e.message}\nOpen Scheduled to edit or cancel it.` });
      }
    } finally {
      rec.sending = false;
      store.save();
    }
  }

  function taskReminder(id) {
    const t = kv('tasks', []).find((x) => x.id === id);
    if (!t || t.done) return;
    host.notify({
      title: `✅ ${t.title}`, body: t.note || (t.source ? `From email: ${t.source.subject}` : 'Task due now'),
      onClick: () => host.emit('openMessage', { screen: 'tasks' }),
    });
  }

  async function wakeSnoozed(rec) {
    await withClient(rec.accountId, (c) => imap.unsnooze(c, rec.messageId));
    setKv('snoozes', kv('snoozes', []).filter((x) => x.id !== rec.id));
    host.emit('newMail', { accountId: rec.accountId });
    host.notify({ title: 'Snoozed email is back', body: rec.subject });
  }

  async function followUp(rec) {
    if (!(await withClient(rec.accountId, (c) => imap.hasReply(c, rec.messageId)))) {
      host.notify({ title: 'No reply yet', body: `${rec.to} hasn't replied to “${rec.subject}”. Time to follow up?`, onClick: () => host.emit('openMessage', { screen: 'tasks' }) });
    }
    setKv('followups', kv('followups', []).filter((x) => x.id !== rec.id));
  }

  async function briefing() {
    const b = kv('briefing', {});
    const d = new Date();
    const at = new Date().setHours(b.hour ?? 8, b.minute ?? 0, 0, 0);
    // Only near the chosen time: opening the computer in the evening should not show a "good morning".
    if (!b.enabled || b.lastDay === d.toDateString() || d.getTime() < at || d.getTime() - at > 4 * 3600000) return;
    setKv('briefing', { ...b, lastDay: d.toDateString() });
    let unread = 0;
    for (const a of db.accounts) {
      try { unread += (await withClient(a.id, (c) => c.status('INBOX', { unseen: true }))).unseen || 0; } catch { /* offline */ }
    }
    const end = new Date().setHours(23, 59, 59, 999);
    const due = kv('tasks', []).filter((t) => !t.done && t.due && t.due <= end).length;
    const events = kv('events', []).filter((e) => e.begin >= Date.now() && e.begin <= end).length;
    host.notify({
      title: 'Good morning ☀️', body: `📥 ${unread} unread · ✅ ${due} task${due === 1 ? '' : 's'} due · 📅 ${events} event${events === 1 ? '' : 's'}`,
      onClick: () => host.emit('openMessage', { screen: 'briefing' }),
    });
  }

  function tick() {
    const now = Date.now();
    for (const rec of db.scheduled) {
      if (!rec.sending && !rec.failed && rec.at <= now && (rec.retryAt || 0) <= now) once(`send:${rec.id}`, () => sendScheduled(rec));
    }
    for (const [id, at] of Object.entries(db.reminders)) {
      if (at <= now) { delete db.reminders[id]; store.save(); taskReminder(id); }
    }
    for (const r of kv('snoozes', [])) if (r.until <= now) once(`snooze:${r.id}`, () => wakeSnoozed(r));
    for (const r of kv('followups', [])) if (r.at <= now) once(`followup:${r.id}`, () => followUp(r));
    once('briefing', briefing);
    const due = (a) => now - (db.checks[a.id]?.at || 0) >= db.sync.intervalMinutes * 60000;
    if (db.sync.enabled) for (const a of db.accounts) if (due(a)) once(`check:${a.id}`, () => check(a));
  }

  function start() {
    timer = setInterval(tick, TICK);
    watch();
    tick();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    unwatch();
    for (const id of [...clients.keys()]) drop(id);
  }

  // ---------------- The API ----------------

  const api = {
    async saveAccount({ account: input, test = true }) {
      const a = { ...input, id: input.id || uuid() };
      const existing = db.accounts.find((x) => x.id === a.id);
      if (!a.password && existing) a.password = existing.password;
      if (!a.username) a.username = a.email;
      if (test) await imap.testAccount(a);
      db.accounts = existing ? db.accounts.map((x) => (x.id === a.id ? a : x)) : [...db.accounts, a];
      store.save();
      drop(a.id);
      watch();
      return { id: a.id };
    },
    async testAccount({ account: a }) { await imap.testAccount(a); return { imap: 'OK', smtp: 'OK' }; },
    async listAccounts() { return { accounts: db.accounts.map(publicView) }; },
    async deleteAccount({ id }) {
      drop(id);
      db.accounts = db.accounts.filter((a) => a.id !== id);
      delete db.state[id];
      delete db.checks[id];
      store.save();
      watch();
    },

    listFolders: ({ accountId }) => withClient(accountId, async (c) => {
      const folders = await imap.listFolders(c);
      host.badge(folders.find((f) => f.role === 'inbox')?.unread || 0, accountId);
      return { folders };
    }),
    createFolder: ({ accountId, name }) => withClient(accountId, (c) => imap.createFolder(c, name)),
    listMessages: ({ accountId, folder = 'INBOX', offset = 0, limit = 30 }) => withClient(accountId, (c) => imap.listMessages(c, folder, offset, limit)),
    search: ({ accountId, folder = 'INBOX', query = '', limit = 100 }) => withClient(accountId, async (c) => ({ messages: await imap.search(c, folder, query, limit) })),
    getMessage: ({ accountId, folder = 'INBOX', uid, peek = false }) => withClient(accountId, (c) => imap.getMessage(c, folder, uid, peek)),
    async openAttachment({ accountId, folder, uid, index = 0 }) {
      const { name, data } = await withClient(accountId, (c) => imap.attachment(c, folder, uid, index));
      await host.openAttachment(name, data);
    },
    getAttachmentData: ({ accountId, folder, uid, index = 0 }) => withClient(accountId, (c) => imap.attachmentData(c, folder, uid, index)),
    listAttachments: ({ accountId, folder = 'INBOX', limit = 200 }) => withClient(accountId, async (c) => ({ items: await imap.listAttachments(c, folder, limit) })),
    setFlags: ({ accountId, folder, uids, seen, flagged }) => withClient(accountId, (c) => imap.setFlags(c, folder, uids, seen, flagged)),
    markAllRead: ({ accountId, folder = 'INBOX' }) => withClient(accountId, async (c) => ({ count: await imap.markAllRead(c, folder) })),
    moveMessages: ({ accountId, folder, uids, target }) => withClient(accountId, (c) => imap.moveMessages(c, folder, uids, target)),
    deleteMessages: ({ accountId, folder, uids }) => withClient(accountId, (c) => imap.deleteMessages(c, folder, uids)),
    deleteFromSender: ({ accountId, folder = 'INBOX', email }) => withClient(accountId, async (c) => ({ count: await imap.deleteFromSender(c, folder, email) })),
    async send(o) { return { messageId: await imap.send(account(o.accountId), o, () => client(o.accountId)) }; },
    saveDraft: (o) => withClient(o.accountId, (c) => imap.saveDraft(account(o.accountId), o, c)),

    async scheduleSend({ message, at }) {
      const id = uuid();
      db.scheduled.push({ id, at, message });
      store.save();
      return { id };
    },
    async listScheduled() {
      return { items: db.scheduled.map(({ id, at, message: m }) => ({ id, at, to: m.to, subject: m.subject, accountId: m.accountId })) };
    },
    async cancelScheduled({ id }) {
      const rec = db.scheduled.find((x) => x.id === id);
      if (rec?.sending) throw new Error('This email is being sent right now');
      db.scheduled = db.scheduled.filter((x) => x !== rec);
      store.save();
      return { message: rec?.message ?? null };
    },

    async snooze({ accountId, folder = 'INBOX', uid, until }) {
      const found = await withClient(accountId, (c) => imap.snooze(c, folder, uid));
      const rec = { id: uuid(), accountId, until, ...found };
      setKv('snoozes', [...kv('snoozes', []), rec]);
      return rec;
    },
    async listSnoozed() { return { items: kv('snoozes', []) }; },
    async unsnooze({ id }) {
      const rec = kv('snoozes', []).find((x) => x.id === id);
      if (!rec) throw new Error('Snoozed item not found');
      await withClient(rec.accountId, (c) => imap.unsnooze(c, rec.messageId));
      setKv('snoozes', kv('snoozes', []).filter((x) => x.id !== id));
    },
    async scheduleFollowup(o) {
      const id = uuid();
      setKv('followups', [...kv('followups', []), { ...o, id }]);
      return { id };
    },
    async listFollowups() { return { items: kv('followups', []) }; },
    async cancelFollowup({ id }) { setKv('followups', kv('followups', []).filter((x) => x.id !== id)); },
    async scheduleReminder({ id, at }) { db.reminders[id] = at; store.save(); },
    async cancelReminder({ id }) { delete db.reminders[id]; store.save(); },
    async setBriefing(b) { setKv('briefing', { enabled: b.enabled, hour: b.hour, minute: b.minute }); },
    async getBriefing() {
      const { enabled = false, hour = 8, minute = 0 } = kv('briefing', {});
      return { enabled, hour, minute };
    },

    async setSyncSettings({ enabled, intervalMinutes, realtime }) {
      db.sync = { enabled: !!enabled, intervalMinutes: Math.max(15, intervalMinutes || 15), realtime: !!realtime };
      store.save();
      watch();
    },
    async getSyncSettings() { return db.sync; },
    async syncNow() { checkAll(); },
    async checkNow() {
      const results = {};
      await Promise.all(db.accounts.map(async (a) => {
        try { results[a.id] = { ok: true, count: await check(a) }; } catch (e) { results[a.id] = { ok: false, error: e.message }; }
      }));
      return { results };
    },

    // ---- calendar: the desktop keeps its own events (it has no phone calendar to read) ----
    async addToCalendar(o) {
      if (!o.start) return;
      const e = { id: Date.now(), title: o.title || '(no title)', begin: o.start, end: o.end || o.start + 3600000, allDay: !!o.allDay, location: o.location || '' };
      setKv('events', [...kv('events', []), e]);
      const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
      const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
      const text = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');
      await host.openCalendarFile([
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dexter Mail//EN', 'BEGIN:VEVENT', `UID:${uuid()}@dexter`, `DTSTAMP:${stamp(Date.now())}`,
        e.allDay ? `DTSTART;VALUE=DATE:${day(e.begin)}` : `DTSTART:${stamp(e.begin)}`,
        e.allDay ? `DTEND;VALUE=DATE:${day(e.end)}` : `DTEND:${stamp(e.end)}`,
        `SUMMARY:${text(e.title)}`, `LOCATION:${text(e.location)}`, `DESCRIPTION:${text(o.description || '')}`, 'END:VEVENT', 'END:VCALENDAR', '',
      ].join('\r\n'));
    },
    async deleteCalendarEvent({ id }) { setKv('events', kv('events', []).filter((e) => e.id !== id)); },
    async getAgenda({ from = Date.now(), to = Date.now() + 7 * 86400000 } = {}) {
      const events = kv('events', []).filter((e) => e.end >= from && e.begin <= to).sort((a, b) => a.begin - b.begin)
        .map((e) => ({ ...e, color: '#6366f1', calendar: 'Dexter Mail' }));
      return { events, granted: true };
    },

    async dictate() { throw new Error('Click in a text box and press Windows + H to dictate.'); },
    async authenticate() { return { ok: true, available: false }; },
    async getLaunchMessage() { const l = launch; launch = {}; return { ...l, share: !!share }; },
    async getSharedContent() { const s = share || {}; share = null; return s; },
    async shareFile({ name, text }) { await host.saveFile(name, text); },

    // ---- setup transfer ----
    async sealConfig({ passphrase, payload }) {
      return { data: vault.seal(passphrase, { ...JSON.parse(payload), accounts: db.accounts }) };
    },
    async openConfig({ passphrase, data }) {
      const { accounts = [], ...rest } = vault.open(passphrase, data);
      let added = 0, updated = 0;
      const idMap = {};
      for (const input of accounts) {
        const a = { ...input };
        let existing = db.accounts.find((x) => x.id === a.id);
        if (!existing) {
          existing = db.accounts.find((x) => x.email.toLowerCase() === a.email.toLowerCase() && x.imapHost.toLowerCase() === a.imapHost.toLowerCase());
          if (existing) { idMap[a.id] = existing.id; a.id = existing.id; }
        }
        if (existing) {
          updated++;
          if (!a.password) a.password = existing.password;
          db.accounts = db.accounts.map((x) => (x === existing ? a : x));
        } else {
          added++;
          db.accounts.push(a);
        }
        drop(a.id);
      }
      store.save();
      watch();
      return { payload: JSON.stringify(rest), accounts: { added, updated }, idMap };
    },

    async secureSet({ key, value }) { db.kv[key] = value; store.save(); },
    async secureGet({ key }) { return { value: db.kv[key] ?? null }; },

    // ---- notifications & system ----
    async requestNotificationPermission() { return { granted: true }; },
    async notificationStatus() {
      return {
        permission: true, enabled: true, channelImportance: 4, batteryUnrestricted: true, manufacturer: 'Computer', sdk: 0,
        realtime: db.sync.realtime, syncEnabled: db.sync.enabled, checks: db.checks,
      };
    },
    async testNotification() {
      host.notify({ title: 'Dexter Mail', body: 'Notifications are working.' });
      return { posted: true };
    },
    async openNotificationSettings() { await host.openNotificationSettings(); },
    async requestBatteryExemption() {},
    async openAutostartSettings() { return { opened: false }; },
    async getInsets() { return {}; },
  };

  return {
    api, start, stop, tick, checkAll,
    openFromOutside(content) { share = content; host.emit('share', {}); },
  };
}

module.exports = { createBackend };
