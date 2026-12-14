// End-to-end tests of the desktop mail engine against local fake IMAP and SMTP servers. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hoodiecrow = require('hoodiecrow-imap');
const { SMTPServer } = require('smtp-server');
const { createBackend } = require('../backend.cjs');
const { openStore } = require('../store.cjs');

const PLAIN_MAIL = [
  'From: Alice <alice@example.com>', 'To: me@example.com', 'Subject: Project kickoff', 'Message-ID: <a1@example.com>',
  'Date: Mon, 7 Dec 2026 10:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '', 'Can we meet on Friday?', '',
].join('\r\n');

const RICH_MAIL = [
  'From: =?UTF-8?B?Qm9iIMOc?= <bob@example.com>', 'To: me@example.com', 'Subject: Report attached', 'Message-ID: <b2@example.com>',
  'List-Unsubscribe: <https://example.com/u>', 'Date: Tue, 8 Dec 2026 10:00:00 +0000', 'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="mix"', '',
  '--mix', 'Content-Type: multipart/related; boundary="rel"', '',
  '--rel', 'Content-Type: text/html; charset=iso-8859-1', 'Content-Transfer-Encoding: quoted-printable', '', '<p>Caf=E9 <img src=3D"cid:logo"></p>',
  '--rel', 'Content-Type: image/png', 'Content-ID: <logo>', 'Content-Transfer-Encoding: base64', '', 'iVBORw0KGgo=',
  '--rel--',
  '--mix', 'Content-Type: text/plain; name="notes.txt"', 'Content-Disposition: attachment; filename="notes.txt"', '', 'revenue grew',
  '--mix--', '',
].join('\r\n');

function memoryStore() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dexter-test-')), 'store.bin');
  return openStore(file, { encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() });
}

function fakeHost() {
  const h = { notifications: [], events: [], files: {}, notify: (n) => h.notifications.push(n), emit: (e, d) => h.events.push([e, d]),
    badge() {}, saveFile: async (n, t) => { h.files[n] = t; }, openAttachment: async (n, d) => { h.files[n] = d; },
    openCalendarFile: async (t) => { h.ics = t; }, openNotificationSettings: async () => {} };
  return h;
}

const listen = (server) => new Promise((r) => { server.listen(0, '127.0.0.1', function () { r((this.address?.() || server.server.address()).port); }); });

async function until(fn, what) {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`Timed out: ${what}`);
}

test('desktop mail engine', async (t) => {
  const imapServer = hoodiecrow({
    plugins: ['AUTH-PLAIN', 'SPECIAL-USE', 'MOVE', 'UIDPLUS', 'IDLE', 'UNSELECT'],
    storage: {
      INBOX: { messages: [{ raw: PLAIN_MAIL, internaldate: '07-Dec-2026 10:00:00 +0000' }, { raw: RICH_MAIL, internaldate: '08-Dec-2026 10:00:00 +0000' }] },
      '': {
        separator: '/',
        folders: {
          Drafts: { 'special-use': '\\Drafts' }, Sent: { 'special-use': '\\Sent' }, 'Sent Items': {},
          Trash: { 'special-use': '\\Trash' }, 'Deleted Items': {}, Junk: { 'special-use': '\\Junk' },
        },
      },
    },
  });
  const sent = [];
  const smtp = new SMTPServer({
    allowInsecureAuth: true, disabledCommands: ['STARTTLS'],
    onAuth: (auth, _s, cb) => (auth.password === 'testpass' ? cb(null, { user: auth.username }) : cb(new Error('bad login'))),
    onData(stream, session, cb) {
      let raw = '';
      stream.on('data', (d) => { raw += d; });
      stream.on('end', () => { sent.push({ raw, to: session.envelope.rcptTo.map((r) => r.address) }); cb(); });
    },
  });
  const imapPort = await new Promise((r) => { imapServer.listen(0, function () { r(imapServer.server.address().port); }); });
  const smtpPort = await new Promise((r) => { smtp.listen(0, '127.0.0.1', () => r(smtp.server.address().port)); });

  const host = fakeHost();
  const store = memoryStore();
  const backend = createBackend(store, host);
  const { api } = backend;
  t.after(() => { backend.stop(); smtp.close(); imapServer.close(); });

  const account = {
    id: '', name: 'Me', label: 'Test', email: 'me@example.com', username: 'testuser', password: 'testpass', color: '#000', notify: true,
    imapHost: '127.0.0.1', imapPort, imapSecurity: 'none', smtpHost: '127.0.0.1', smtpPort, smtpSecurity: 'none',
  };
  let accountId;
  const folder = async (name) => (await api.listFolders({ accountId })).folders.find((f) => f.fullName === name);
  const inbox = async () => (await api.listMessages({ accountId, folder: 'INBOX', offset: 0, limit: 40 })).messages;
  const bySubject = async (s, f = 'INBOX') => (await api.listMessages({ accountId, folder: f, offset: 0, limit: 40 })).messages.find((m) => m.subject === s);

  await t.test('adds an account and never returns its password', async () => {
    await assert.rejects(api.saveAccount({ account: { ...account, password: 'wrong' }, test: true }), /IMAP login failed/);
    accountId = (await api.saveAccount({ account, test: true })).id;
    const { accounts } = await api.listAccounts();
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].password, undefined);
  });

  await t.test('picks one main folder per role and keeps the duplicates', async () => {
    const { folders } = await api.listFolders({ accountId });
    assert.deepEqual(folders.filter((f) => f.role === 'sent').map((f) => [f.fullName, f.special]).sort(), [['Sent Items', false], ['Sent', true]]);
    const { organizeFolders, roleFolder } = await import('../../src/lib/folders.ts');
    assert.equal(roleFolder(folders, 'sent').fullName, 'Sent');
    assert.equal(roleFolder(folders, 'trash').fullName, 'Trash');
    const { main, duplicates } = organizeFolders(folders);
    assert.deepEqual(main.map((r) => r.label), ['Inbox', 'Drafts', 'Sent', 'Junk', 'Trash']);
    assert.deepEqual(duplicates.map((r) => r.label).sort(), ['Deleted Items', 'Sent Items']);
  });

  await t.test('reads headers, bodies, inline images and attachments', async () => {
    const list = await inbox();
    assert.deepEqual(list.map((m) => m.subject), ['Report attached', 'Project kickoff']);
    assert.equal(list[0].from[0].name, 'Bob Ü');
    assert.equal(list[0].bulk, true);
    assert.equal(list[0].hasAttachments, true);
    const msg = await api.getMessage({ accountId, folder: 'INBOX', uid: list[0].uid, peek: true });
    assert.match(msg.html, /Café <img src="data:image\/png;base64,iVBOR/);
    assert.deepEqual(msg.attachments.map((a) => a.name), ['notes.txt']);
    assert.equal(msg.unsubscribe, '<https://example.com/u>');
    assert.equal((await inbox())[0].seen, false, 'peek leaves it unread');
    await api.getMessage({ accountId, folder: 'INBOX', uid: list[0].uid });
    assert.equal((await inbox())[0].seen, true);
    const data = await api.getAttachmentData({ accountId, folder: 'INBOX', uid: list[0].uid, index: 0 });
    assert.equal(data.text.trim(), 'revenue grew');
    await api.openAttachment({ accountId, folder: 'INBOX', uid: list[0].uid, index: 0 });
    assert.ok(host.files['notes.txt']);
    assert.equal((await api.listAttachments({ accountId })).items[0].name, 'notes.txt');
  });

  await t.test('searches, flags, moves and deletes', async () => {
    const found = (await api.search({ accountId, folder: 'INBOX', query: 'kickoff' })).messages;
    assert.equal(found.length, 1);
    const uids = [found[0].uid];
    await api.setFlags({ accountId, folder: 'INBOX', uids, flagged: true, seen: true });
    assert.equal((await bySubject('Project kickoff')).flagged, true);
    await api.createFolder({ accountId, name: 'Clients' });
    await api.moveMessages({ accountId, folder: 'INBOX', uids, target: 'Clients' });
    assert.equal(await bySubject('Project kickoff'), undefined);
    let moved = await bySubject('Project kickoff', 'Clients');
    await api.deleteMessages({ accountId, folder: 'Clients', uids: [moved.uid] });
    moved = await bySubject('Project kickoff', 'Trash');
    assert.ok(moved, 'deleted mail goes to the main Trash');
    await api.moveMessages({ accountId, folder: 'Trash', uids: [moved.uid], target: 'INBOX' });
    assert.ok((await api.markAllRead({ accountId, folder: 'INBOX' })).count >= 0);
  });

  await t.test('sends, forwards, keeps a Sent copy and saves drafts', async () => {
    const original = await bySubject('Report attached');
    await api.send({
      accountId, to: 'carol@example.com; dan@example.com', bcc: 'hidden@example.com', subject: 'Fwd: Report', text: 'see attached', html: '<p>see attached</p>',
      attachments: [{ name: 'a.txt', mime: 'text/plain', base64: Buffer.from('hi').toString('base64') }],
      forwardOf: { folder: 'INBOX', uid: original.uid },
    });
    assert.deepEqual(sent.at(-1).to.sort(), ['carol@example.com', 'dan@example.com', 'hidden@example.com']);
    assert.doesNotMatch(sent.at(-1).raw, /hidden@example\.com/);
    assert.match(sent.at(-1).raw, /notes\.txt/);
    assert.match(sent.at(-1).raw, /a\.txt/);
    assert.equal((await folder('Sent')).total, 1);
    assert.equal((await folder('Sent Items')).total, 0);
    await api.saveDraft({ accountId, to: '', subject: 'Draft one', text: 'x', html: '<p>x</p>' });
    assert.equal((await folder('Drafts')).total, 1);
  });

  await t.test('snoozes, wakes and detects replies', async () => {
    const msg = await bySubject('Project kickoff');
    const rec = await api.snooze({ accountId, folder: 'INBOX', uid: msg.uid, until: Date.now() + 3600000 });
    assert.equal(await bySubject('Project kickoff'), undefined);
    await api.unsnooze({ id: rec.id });
    assert.equal((await bySubject('Project kickoff')).seen, false);
  });

  await t.test('notifies new mail once and applies rules', async () => {
    await api.secureSet({ key: 'rules', value: JSON.stringify([{ id: 'r1', enabled: true, accountId: '', field: 'subject', contains: 'spammy', action: 'move', folder: 'Junk' }]) });
    assert.equal((await api.checkNow()).results[accountId].ok, true);
    host.notifications.length = 0;
    const { ImapFlow } = require('imapflow');
    const c = new ImapFlow({ host: '127.0.0.1', port: imapPort, secure: false, doSTARTTLS: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });
    await c.connect();
    await c.append('INBOX', PLAIN_MAIL.replace('Project kickoff', 'Fresh news'));
    await c.append('INBOX', PLAIN_MAIL.replace('Project kickoff', 'spammy offer'));
    await c.logout();
    assert.equal((await api.checkNow()).results[accountId].count, 1);
    assert.equal(host.notifications.length, 1);
    assert.match(host.notifications[0].body, /Fresh news\nCan we meet/);
    assert.equal(await bySubject('spammy offer'), undefined);
    assert.ok(await bySubject('spammy offer', 'Junk'));
    assert.equal((await api.checkNow()).results[accountId].count, 0);
  });

  await t.test('sends scheduled mail when due', async () => {
    const before = sent.length;
    await api.scheduleSend({ message: { accountId, to: 'later@example.com', subject: 'Later', text: 'x', html: 'x' }, at: Date.now() - 1 });
    assert.equal((await api.listScheduled()).items.length, 1);
    backend.tick();
    backend.tick();
    await until(async () => (await api.listScheduled()).items.length === 0, 'scheduled send');
    assert.equal(sent.length, before + 1);
  });

  await t.test('keeps its own calendar events', async () => {
    const start = Date.now() + 3600000;
    await api.addToCalendar({ title: 'Lunch; downtown', start });
    assert.match(host.ics, /SUMMARY:Lunch\\; downtown/);
    const { events } = await api.getAgenda({ from: Date.now(), to: Date.now() + 86400000 });
    assert.equal(events.length, 1);
  });

  await t.test('moves the whole setup to another computer', async () => {
    await api.secureSet({ key: 'ai_config', value: JSON.stringify({ provider: 'openai', keys: { openai: 'sk-test' } }) });
    const { data } = await api.sealConfig({ passphrase: 'correct horse', payload: JSON.stringify({ local: { theme: 'dark' }, secure: { ai_config: store.data.kv.ai_config } }) });
    assert.doesNotMatch(data, /testpass|sk-test|me@example\.com/);

    const other = createBackend(memoryStore(), fakeHost());
    await assert.rejects(other.api.openConfig({ passphrase: 'wrong password', data }), /Wrong password/);
    const res = await other.api.openConfig({ passphrase: 'correct horse', data });
    assert.deepEqual(res.accounts, { added: 1, updated: 0 });
    assert.equal(JSON.parse(res.payload).local.theme, 'dark');
    assert.equal(JSON.parse(res.payload).accounts, undefined);
    assert.ok((await other.api.listFolders({ accountId })).folders.length, 'the imported password works');
    other.stop();

    const same = createBackend(memoryStore(), fakeHost());
    const { id } = await same.api.saveAccount({ account: { ...account, password: 'old' }, test: false });
    const merged = await same.api.openConfig({ passphrase: 'correct horse', data });
    assert.deepEqual(merged.accounts, { added: 0, updated: 1 });
    assert.deepEqual(merged.idMap, { [accountId]: id });
    same.stop();
  });
});
