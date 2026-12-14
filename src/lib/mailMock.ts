import { openInBrowser, sealInBrowser } from './mailMockVault';
// In-browser demo backend so the UI can be developed with `npm run dev` without a phone.
import type { Account, Folder, Followup, MailPluginApi, MessageBody, MessageHeader, OutgoingMessage, ScheduledMail, SnoozeRec, SyncSettings } from './mail';

const store = new Map<string, string>();
let accounts: Account[] = [
  {
    id: 'demo1', label: 'Work', name: 'Demo User', email: 'demo@example.com', color: '#6366f1',
    imapHost: 'imap.example.com', imapPort: 993, imapSecurity: 'ssl',
    smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecurity: 'ssl',
    username: 'demo@example.com', notify: true, signature: 'Best regards,\nDemo',
  },
];
const scheduled: (ScheduledMail & { message: OutgoingMessage })[] = [];
const snoozed: SnoozeRec[] = [];
const followups: Followup[] = [];
let briefing = { enabled: false, hour: 8, minute: 0 };
let sync: SyncSettings = { enabled: true, intervalMinutes: 15, realtime: false };

const folders: Folder[] = [
  { fullName: 'INBOX', name: 'Inbox', role: 'inbox', unread: 3, total: 40, depth: 0, selectable: true },
  { fullName: 'Sent', name: 'Sent', role: 'sent', unread: 0, total: 12, depth: 0, selectable: true },
  { fullName: 'Drafts', name: 'Drafts', role: 'drafts', unread: 0, total: 1, depth: 0, selectable: true },
  { fullName: 'Junk', name: 'Junk', role: 'junk', unread: 2, total: 5, depth: 0, selectable: true },
  { fullName: 'Trash', name: 'Trash', role: 'trash', unread: 0, total: 3, depth: 0, selectable: true },
  { fullName: 'Archive', name: 'Archive', role: 'archive', unread: 0, total: 99, depth: 0, selectable: true },
  { fullName: 'Clients', name: 'Clients', role: 'other', unread: 1, total: 8, depth: 0, selectable: true },
  { fullName: 'Clients/Acme', name: 'Acme', role: 'other', unread: 1, total: 4, depth: 1, selectable: true },
];

const senders = ['Alice Johnson', 'GitHub', 'Bob Smith', 'Stripe', 'Carol White', 'Google'];
const subjects = ['Project kickoff next week', 'Your pull request was merged', 'Invoice #4821', 'Payment received', 'Lunch on Friday?', 'Security alert'];

const msgs: MessageHeader[] = Array.from({ length: 40 }, (_, i) => ({
  uid: 1000 - i,
  subject: subjects[i % subjects.length],
  from: [{ name: senders[i % senders.length], email: `${senders[i % senders.length].split(' ')[0].toLowerCase()}@example.com` }],
  to: [{ name: 'Demo User', email: 'demo@example.com' }],
  cc: [],
  date: Date.now() - i * 3_600_000 * 5,
  seen: i > 2,
  flagged: i % 7 === 0,
  answered: false,
  hasAttachments: i % 4 === 0,
  bulk: i % 3 === 1,
  preview: 'Hi there, just following up on our earlier conversation about the timeline and next steps…',
  messageId: `<demo-${i}@example.com>`,
}));

const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

export const mailMock: MailPluginApi = {
  async saveAccount({ account }) {
    const id = account.id || 'acc' + Date.now();
    const { password: _pw, ...rest } = account;
    accounts = accounts.filter((a) => a.id !== id).concat({ ...rest, id });
    await wait(600);
    return { id };
  },
  async testAccount() { await wait(800); return { imap: 'OK', smtp: 'OK' }; },
  async listAccounts() { return { accounts }; },
  async deleteAccount({ id }) { accounts = accounts.filter((a) => a.id !== id); },
  async listFolders() { await wait(); return { folders }; },
  async listMessages({ offset, limit }) { await wait(); return { messages: msgs.slice(offset, offset + limit), total: msgs.length }; },
  async search({ query }) {
    await wait();
    const q = query.toLowerCase();
    return { messages: msgs.filter((m) => m.subject.toLowerCase().includes(q) || m.from[0].name!.toLowerCase().includes(q)) };
  },
  async getMessage({ uid, peek }) {
    await wait();
    const h = msgs.find((m) => m.uid === uid)!;
    if (!peek) h.seen = true;
    const body: MessageBody = {
      ...h,
      replyTo: [],
      html: h.subject === 'Security alert' ? '<p>Your verification code is <b>482913</b>. It expires in 10 minutes.</p>' : `<p>Hi Demo,</p><p>This is a <b>demo message</b> shown when running in a desktop browser. On Android the real message from your IMAP server appears here.</p><p>Thanks,<br>${h.from[0].name}</p>`,
      unsubscribe: h.from[0].name === 'GitHub' ? '<https://example.com/unsub>' : undefined,
      attachments: h.hasAttachments ? [{ index: 0, name: 'report.pdf', mime: 'application/pdf', size: 182_000 }] : [],
    };
    return body;
  },
  async openAttachment() { alert('Attachments open on the device.'); },
  async setFlags({ uids, seen, flagged }) {
    msgs.forEach((m) => { if (uids.includes(m.uid)) { if (seen !== undefined) m.seen = seen; if (flagged !== undefined) m.flagged = flagged; } });
  },
  async moveMessages({ uids }) { remove(uids); },
  async deleteMessages({ uids }) { remove(uids); },
  async send(o) { console.log('[mock] send', o); await wait(800); return { messageId: `<mock-${Date.now()}@example.com>` }; },
  async saveDraft(o) { console.log('[mock] draft', o); },
  async createFolder({ name }) { folders.push({ fullName: name, name, role: 'other', unread: 0, total: 0, depth: 0, selectable: true }); },
  async markAllRead() { let n = 0; msgs.forEach((m) => { if (!m.seen) { m.seen = true; n++; } }); return { count: n }; },
  async scheduleSend({ message, at }) {
    const id = 's' + Date.now();
    scheduled.push({ id, at, to: message.to, subject: message.subject, accountId: message.accountId, message });
    return { id };
  },
  async listScheduled() { return { items: scheduled.map(({ message: _m, ...r }) => r) }; },
  async cancelScheduled({ id }) {
    const i = scheduled.findIndex((x) => x.id === id);
    return { message: i >= 0 ? scheduled.splice(i, 1)[0].message : null };
  },
  async setSyncSettings(s) { sync = s; },
  async getSyncSettings() { return sync; },
  async syncNow() { await wait(); },
  async requestNotificationPermission() { return { granted: true }; },
  async secureSet({ key, value }) { store.set(key, value); localStorage.setItem('mock_' + key, value); },
  async secureGet({ key }) { return { value: store.get(key) ?? localStorage.getItem('mock_' + key) }; },
  async getLaunchMessage() { return {}; },
  async addListener() { return { remove: async () => {} }; },
  async getAttachmentData() { return { name: 'report.txt', mime: 'text/plain', size: 40, text: 'Quarterly revenue grew 12%. Costs fell 3%.' }; },
  async listAttachments() {
    return { items: msgs.filter((m) => m.hasAttachments).map((m) => ({ uid: m.uid, index: 0, folder: 'INBOX', name: m.uid % 8 === 0 ? 'photo.jpg' : 'report.pdf', mime: m.uid % 8 === 0 ? 'image/jpeg' : 'application/pdf', size: 182000, subject: m.subject, from: m.from, date: m.date })) };
  },
  async deleteFromSender({ email }) { const before = msgs.length; for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].from[0].email === email) msgs.splice(i, 1); return { count: before - msgs.length }; },
  async snooze({ uid, until }) {
    const m = msgs.find((x) => x.uid === uid)!; remove([uid]);
    const rec = { id: 'z' + Date.now(), accountId: 'demo1', messageId: m.messageId || '', subject: m.subject, from: m.from, until };
    snoozed.push(rec); return rec;
  },
  async listSnoozed() { return { items: snoozed }; },
  async unsnooze({ id }) { const i = snoozed.findIndex((s) => s.id === id); if (i >= 0) snoozed.splice(i, 1); },
  async scheduleFollowup(o) { const id = 'f' + Date.now(); followups.push({ ...o, id }); return { id }; },
  async listFollowups() { return { items: followups }; },
  async cancelFollowup({ id }) { const i = followups.findIndex((s) => s.id === id); if (i >= 0) followups.splice(i, 1); },
  async scheduleReminder() {},
  async cancelReminder() {},
  async setBriefing(b) { briefing = b; },
  async getBriefing() { return briefing; },
  async addToCalendar(o) { alert(`Add to calendar: ${o.title}`); },
  async openCalendarEvent() {},
  async getAgenda() {
    const d = new Date(); d.setHours(10, 0, 0, 0);
    return { granted: true, events: [
      { id: 1, title: 'Team stand-up', begin: d.getTime(), end: d.getTime() + 1_800_000, allDay: false, location: 'Zoom', color: '#6366f1', calendar: 'Work' },
      { id: 2, title: 'Client call - Acme', begin: d.getTime() + 5 * 3_600_000, end: d.getTime() + 6 * 3_600_000, allDay: false, location: '', color: '#ec4899', calendar: 'Work' },
      { id: 3, title: 'Dentist', begin: d.getTime() + 86_400_000, end: d.getTime() + 86_400_000 + 3_600_000, allDay: false, location: 'City clinic', color: '#14b8a6', calendar: 'Personal' },
    ] };
  },
  async dictate() { return { text: prompt('(demo) Say something:') || '' }; },
  async authenticate() { return { ok: true, available: false }; },
  async getSharedContent() { return {}; },
  async shareFile({ name, text }) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text])); a.download = name; a.click(); },
  async checkNow() { await wait(600); return { results: { demo1: { ok: true, count: 0 } } }; },
  async notificationStatus() {
    return { permission: true, enabled: true, channelImportance: 4, batteryUnrestricted: false, manufacturer: 'Browser', sdk: 0, realtime: true, syncEnabled: true,
      checks: { demo1: { at: Date.now() - 120_000, count: 0 } } };
  },
  async testNotification() { return { posted: true }; },
  async openNotificationSettings() {},
  async requestBatteryExemption() {},
  async openAutostartSettings() { return { opened: false }; },
  async sealConfig({ passphrase, payload }) { return { data: await sealInBrowser(passphrase, JSON.parse(payload), accounts) }; },
  async openConfig({ passphrase, data }) {
    const payload = await openInBrowser(passphrase, data);
    const incoming = (payload.accounts || []) as Account[];
    delete payload.accounts;
    let added = 0;
    for (const a of incoming) {
      if (!accounts.some((x) => x.id === a.id)) added++;
      const { password: _pw, ...rest } = a;
      accounts = accounts.filter((x) => x.id !== a.id).concat(rest);
    }
    return { payload: JSON.stringify(payload), accounts: { added, updated: incoming.length - added }, idMap: {} };
  },
  async getInsets() { return {}; },
  async setSystemBars() {},
};

function remove(uids: number[]) {
  for (let i = msgs.length - 1; i >= 0; i--) if (uids.includes(msgs[i].uid)) msgs.splice(i, 1);
}
