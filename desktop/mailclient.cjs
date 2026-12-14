// IMAP + SMTP operations. The desktop counterpart of android/.../MailClient.java; keep behaviour the same.
const zlib = require('node:zlib');
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const libmime = require('libmime');

const HEADER_QUERY = { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true, headers: ['list-unsubscribe', 'precedence'] };
const user = (a) => a.username || a.email;

function imapOptions(a) {
  const sec = a.imapSecurity || 'ssl';
  return {
    host: a.imapHost, port: a.imapPort || 993, secure: sec === 'ssl',
    ...(sec === 'ssl' ? {} : { doSTARTTLS: sec === 'starttls' }),
    auth: { user: user(a), pass: a.password }, logger: false, connectionTimeout: 20000,
  };
}

function smtpTransport(a) {
  const sec = a.smtpSecurity || 'ssl';
  return nodemailer.createTransport({
    host: a.smtpHost, port: a.smtpPort || 465, secure: sec === 'ssl', requireTLS: sec === 'starttls', ignoreTLS: sec === 'none',
    auth: { user: user(a), pass: a.password }, connectionTimeout: 20000, socketTimeout: 60000,
  });
}

function describe(e) {
  if (e.code === 'ENOTFOUND') return 'Server not found';
  if (e.code === 'ETIMEDOUT' || e.code === 'CONNECT_TIMEOUT') return 'Connection timed out';
  if (e.code === 'ECONNREFUSED') return 'Connection refused – check server and port';
  return e.responseText || e.response || e.message || String(e);
}

async function connect(a) {
  const c = new ImapFlow(imapOptions(a));
  c.on('error', () => {}); // failures also reject the running command
  try {
    await c.connect();
  } catch (e) {
    c.close();
    if (e.authenticationFailed) throw new Error(`IMAP login failed – check username/password (Gmail, Yahoo, iCloud & Outlook need an App Password). ${e.responseText || ''}`);
    throw new Error(`IMAP connection failed: ${describe(e)}`);
  }
  return c;
}

async function testAccount(a) {
  const c = await connect(a);
  await c.logout().catch(() => {});
  const t = smtpTransport(a);
  try {
    await t.verify();
  } catch (e) {
    throw new Error(e.code === 'EAUTH' ? `SMTP login failed – check username/password. ${e.response || ''}` : `SMTP connection failed: ${describe(e)}`);
  } finally { t.close(); }
}

// ---------------- Folders ----------------

const ATTRIBUTE_ROLES = { '\\sent': 'sent', '\\drafts': 'drafts', '\\trash': 'trash', '\\junk': 'junk', '\\archive': 'archive', '\\all': 'all', '\\flagged': 'flagged' };
const NAME_ROLES = [
  ['sent', /^(sent|sent items|sent mail|sent messages|gesendet|enviados|envoyés)$/],
  ['drafts', /^(drafts?|entwürfe|borradores|brouillons)$/],
  ['trash', /^(trash|deleted|deleted items|deleted messages|bin|papierkorb|corbeille|papelera)$/],
  ['junk', /^(junk|spam|junk e-mail|junk email|bulk mail|bulk)$/],
  ['archive', /^(archive|archives|all mail)$/],
];

const markedRole = (f) => [...(f.flags || [])].map((x) => ATTRIBUTE_ROLES[x.toLowerCase()]).find(Boolean) || null;
const isInbox = (path) => path.toUpperCase() === 'INBOX';
const roleOf = (f) => (isInbox(f.path) ? 'inbox' : markedRole(f) || NAME_ROLES.find(([, re]) => re.test(f.name.toLowerCase()))?.[0] || 'other');
const selectable = (f) => !f.flags?.has('\\Noselect') && !f.flags?.has('\\NonExistent');
const depthOf = (f) => (f.delimiter ? f.path.split(f.delimiter).length - 1 : 0);

async function countMessages(c, path) {
  try { return await c.status(path, { messages: true, unseen: true }); } catch { return { messages: 0, unseen: 0 }; }
}

async function listFolders(c) {
  const out = [];
  for (const f of await c.list()) {
    const sel = selectable(f);
    const s = sel ? await countMessages(c, f.path) : {};
    out.push({
      fullName: f.path, name: isInbox(f.path) ? 'Inbox' : f.name, role: roleOf(f), special: !!markedRole(f),
      depth: depthOf(f), selectable: sel, unread: s.unseen || 0, total: s.messages || 0,
    });
  }
  return out;
}

/** Same choice as lib/folders.ts: server-marked first, then the most mail, then the least nested. */
async function folderByRole(c, wanted) {
  const found = (await c.list()).filter((f) => selectable(f) && roleOf(f) === wanted);
  if (found.length < 2) return found[0]?.path ?? null;
  const scored = [];
  for (const f of found) scored.push({ path: f.path, marked: !!markedRole(f), count: (await countMessages(c, f.path)).messages || 0, depth: depthOf(f) });
  scored.sort((a, b) => Number(b.marked) - Number(a.marked) || b.count - a.count || a.depth - b.depth);
  return scored[0].path;
}

async function createFolder(c, name) {
  if ((await c.list()).some((f) => f.path === name)) throw new Error('Folder already exists');
  const r = await c.mailboxCreate(name);
  await c.mailboxSubscribe(r.path).catch(() => {});
}

async function ensureFolder(c, name) {
  const existing = (await c.list()).find((f) => f.path === name || f.path.endsWith(`${f.delimiter}${name}`));
  if (existing) return existing.path;
  const r = await c.mailboxCreate(name);
  await c.mailboxSubscribe(r.path).catch(() => {});
  return r.path;
}

async function locked(c, path, readOnly, fn) {
  const lock = await c.getMailboxLock(path, { readOnly });
  try { return await fn(); } finally { lock.release(); }
}

// ---------------- Message lists ----------------

const addrs = (list) => (list || []).map((a) => ({ ...(a.name ? { name: a.name } : {}), email: a.address || '' }));

function parseHeaders(buf) {
  const out = {};
  for (const line of String(buf || '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] ??= line.slice(i + 1).trim();
  }
  return out;
}

function toHeader(m) {
  const env = m.envelope || {};
  const h = parseHeaders(m.headers);
  const type = m.bodyStructure?.type || '';
  const date = m.internalDate || env.date;
  return {
    uid: m.uid, subject: env.subject || '', from: addrs(env.from), to: addrs(env.to), cc: addrs(env.cc),
    date: date ? new Date(date).getTime() : 0,
    seen: m.flags.has('\\Seen'), flagged: m.flags.has('\\Flagged'), answered: m.flags.has('\\Answered'),
    hasAttachments: type === 'multipart/mixed' || type.startsWith('application/'),
    messageId: env.messageId || '',
    bulk: !!h['list-unsubscribe'] || /bulk|list|junk/i.test(h.precedence || ''),
  };
}

async function fetchHeaders(c, range, opts) {
  const out = [];
  for await (const m of c.fetch(range, HEADER_QUERY, opts)) out.push(toHeader(m));
  return out.sort((a, b) => b.uid - a.uid); // newest first
}

const listMessages = (c, folder, offset, limit) => locked(c, folder, true, async () => {
  const total = c.mailbox.exists;
  const end = total - offset;
  if (end < 1) return { total, messages: [] };
  return { total, messages: await fetchHeaders(c, `${Math.max(1, end - limit + 1)}:${end}`) };
});

const search = (c, folder, q, limit) => locked(c, folder, true, async () => {
  const found = (await c.search({ or: [{ subject: q }, { from: q }, { to: q }, { body: q }] }, { uid: true })) || [];
  return found.length ? fetchHeaders(c, found.slice(-limit).join(','), { uid: true }) : [];
});

// ---------------- Message structure ----------------

function fileName(node) {
  const n = node.dispositionParameters?.filename || node.parameters?.name;
  return n ? libmime.decodeWords(n) : null;
}

/** Classifies a MIME part; the same rules as the Android app so attachment numbers match. */
function kind(node) {
  const type = (node.type || 'text/plain').toLowerCase();
  if (type.startsWith('multipart/')) return 'multi';
  const attDisposition = (node.disposition || '').toLowerCase() === 'attachment';
  if (type === 'message/rfc822') return 'att';
  if (type === 'text/calendar' || type === 'application/ics') return attDisposition ? 'att' : 'ics';
  const isAtt = attDisposition || (fileName(node) && !type.startsWith('text/'));
  if (!isAtt && type === 'text/html') return 'html';
  if (!isAtt && type === 'text/plain') return 'text';
  if (!attDisposition && type.startsWith('image/') && node.id && node.size < 3000000) return 'cid';
  return 'att';
}

function sortParts(node, out = { html: [], text: [], ics: [], cid: [], att: [] }) {
  if (!node) return out;
  const k = kind(node);
  if (k === 'multi') (node.childNodes || []).forEach((n) => sortParts(n, out));
  else out[k].push(node);
  return out;
}

const partId = (node) => node.part || '1';

function attachmentInfo(node, index) {
  const mime = (node.type || 'application/octet-stream').toLowerCase();
  const size = node.encoding === 'base64' ? Math.floor((node.size || 0) * 0.73) : node.size || 0;
  return { index, name: fileName(node) || (mime === 'message/rfc822' ? 'message.eml' : `attachment-${index + 1}`), mime, size };
}

async function download(c, uid, node) {
  const { content } = await c.download(String(uid), partId(node), { uid: true });
  if (!content) throw new Error('Message no longer exists on the server');
  const chunks = [];
  for await (const chunk of content) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const textOf = async (c, uid, nodes, separator) => {
  const all = [];
  for (const n of nodes) all.push((await download(c, uid, n)).toString('utf8'));
  return all.join(separator);
};

async function fetchOne(c, uid, extraHeaders = []) {
  const m = await c.fetchOne(String(uid), { ...HEADER_QUERY, headers: [...HEADER_QUERY.headers, ...extraHeaders] }, { uid: true });
  if (!m) throw new Error('Message no longer exists on the server');
  return m;
}

const getMessage = (c, folder, uid, peek) => locked(c, folder, peek, async () => {
  const m = await fetchOne(c, uid, ['references', 'list-unsubscribe-post']);
  const h = parseHeaders(m.headers);
  const parts = sortParts(m.bodyStructure);
  const o = toHeader(m);
  if (parts.html.length) {
    let html = await textOf(c, uid, parts.html, '<hr>');
    for (const node of parts.cid) {
      const id = node.id.replace(/[<>]/g, '');
      if (html.includes(`cid:${id}`)) html = html.split(`cid:${id}`).join(`data:${node.type};base64,${(await download(c, uid, node)).toString('base64')}`);
    }
    o.html = html;
  }
  if (parts.text.length) o.text = await textOf(c, uid, parts.text, '\n\n');
  const ics = parts.ics[0] || parts.att.find((n) => /^(text\/calendar|application\/ics)$/i.test(n.type));
  if (ics) o.ics = (await download(c, uid, ics)).toString('utf8');
  o.attachments = parts.att.map(attachmentInfo);
  o.hasAttachments = o.attachments.length > 0;
  o.replyTo = addrs(m.envelope?.replyTo);
  if (h['list-unsubscribe']) o.unsubscribe = h['list-unsubscribe'].replace(/\s+/g, '');
  if (h['list-unsubscribe-post']) o.unsubscribePost = h['list-unsubscribe-post'];
  if (h.references) o.references = h.references.replace(/\s+/g, ' ');
  if (!peek) {
    if (!o.seen) await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    o.seen = true;
  }
  return o;
});

/** Returns { name, mime, data } for one attachment. */
const attachment = (c, folder, uid, index) => locked(c, folder, true, async () => {
  const node = sortParts((await fetchOne(c, uid)).bodyStructure).att[index];
  if (!node) throw new Error('Attachment not found');
  const info = attachmentInfo(node, index);
  return { name: info.name, mime: info.mime, data: await download(c, uid, node) };
});

/** Reads one file from a zip archive (enough for .docx). */
function unzipEntry(buf, wanted) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) return null;
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    if (buf.toString('utf8', p + 46, p + 46 + nameLen) === wanted) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      return method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 30 * 1024 * 1024 }) : raw;
    }
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return null;
}

/** Attachment content for AI: text for text/docx, base64 otherwise (max 15 MB). */
async function attachmentData(c, folder, uid, index) {
  const { name, mime, data } = await attachment(c, folder, uid, index);
  const o = { name, mime, size: data.length };
  const lower = name.toLowerCase();
  if (mime.startsWith('text/') || lower.endsWith('.txt') || lower.endsWith('.csv')) o.text = data.toString('utf8');
  else if (lower.endsWith('.docx')) {
    const xml = unzipEntry(data, 'word/document.xml')?.toString('utf8') || '';
    o.text = xml.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
  } else if (data.length <= 15 * 1024 * 1024) o.base64 = data.toString('base64');
  else throw new Error('File is too large to analyse (max 15 MB)');
  return o;
}

const listAttachments = (c, folder, limit) => locked(c, folder, true, async () => {
  const total = c.mailbox.exists;
  if (!total) return [];
  const messages = [];
  for await (const m of c.fetch(`${Math.max(1, total - limit + 1)}:${total}`, HEADER_QUERY)) messages.push(m);
  return messages.reverse().flatMap((m) => {
    if (!m.bodyStructure?.type.startsWith('multipart/')) return [];
    const h = toHeader(m);
    return sortParts(m.bodyStructure).att.map((node, i) => ({ ...attachmentInfo(node, i), uid: m.uid, folder, subject: h.subject, from: h.from, date: h.date }));
  });
});

// ---------------- Flags / move / delete ----------------

const set = (uids) => uids.join(',');
function must(result, what) {
  if (result === false) throw new Error(`The server refused to ${what}`);
}

const setFlags = (c, folder, uids, seen, flagged) => locked(c, folder, false, async () => {
  for (const [value, flag] of [[seen, '\\Seen'], [flagged, '\\Flagged']]) {
    if (value === undefined || value === null) continue;
    must(await c[value ? 'messageFlagsAdd' : 'messageFlagsRemove'](set(uids), [flag], { uid: true }), 'change the message');
  }
});

const markAllRead = (c, folder) => locked(c, folder, false, async () => {
  const unread = (await c.search({ seen: false }, { uid: true })) || [];
  if (unread.length) must(await c.messageFlagsAdd(set(unread), ['\\Seen'], { uid: true }), 'mark the messages');
  return unread.length;
});

async function move(c, uids, target) {
  if (uids.length) must(await c.messageMove(set(uids), target, { uid: true }), 'move the message');
}
const moveMessages = (c, folder, uids, target) => locked(c, folder, false, () => move(c, uids, target));

/** Moves to Trash, or deletes for good if already there. Call with the folder locked. */
async function trashOrDelete(c, folder, uids, trash) {
  if (!trash || trash === folder) must(await c.messageDelete(set(uids), { uid: true }), 'delete the message');
  else await move(c, uids, trash);
}

async function deleteMessages(c, folder, uids) {
  const trash = await folderByRole(c, 'trash');
  await locked(c, folder, false, () => trashOrDelete(c, folder, uids, trash));
}

async function deleteFromSender(c, folder, email) {
  const trash = await folderByRole(c, 'trash');
  return locked(c, folder, false, async () => {
    const found = (await c.search({ from: email }, { uid: true })) || [];
    if (found.length) await trashOrDelete(c, folder, found, trash);
    return found.length;
  });
}

// ---------------- Sending ----------------

const list = (s) => String(s || '').replace(/;/g, ',').trim();

async function forwardedParts(c, ref) {
  return locked(c, ref.folder, true, async () => {
    const nodes = sortParts((await fetchOne(c, ref.uid)).bodyStructure).att;
    const out = [];
    for (const [i, node] of nodes.entries()) {
      const info = attachmentInfo(node, i);
      out.push({ filename: info.name, contentType: info.mime, content: await download(c, ref.uid, node) });
    }
    return out;
  });
}

async function compose(a, o, c, keepBcc) {
  const files = (o.attachments || []).map((x) => ({ filename: x.name || 'file', contentType: x.mime || 'application/octet-stream', content: Buffer.from(x.base64, 'base64') }));
  if (o.forwardOf) files.push(...(await forwardedParts(c, o.forwardOf)));
  const node = new MailComposer({
    from: a.name ? { name: a.name, address: a.email } : a.email,
    to: list(o.to), cc: list(o.cc), bcc: list(o.bcc), subject: o.subject || '', date: new Date(),
    text: o.text || '', html: o.html || '',
    inReplyTo: o.inReplyTo || undefined, references: o.references || undefined,
    headers: { 'X-Mailer': 'Dexter Mail' },
    attachments: files,
    ...(o.ics ? { icalEvent: { method: /METHOD:REQUEST/.test(o.ics) ? 'REQUEST' : /METHOD:CANCEL/.test(o.ics) ? 'CANCEL' : 'REPLY', content: o.ics } } : {}),
    disableFileAccess: true, disableUrlAccess: true,
  }).compile();
  node.keepBcc = keepBcc;
  return { raw: await node.build(), envelope: node.getEnvelope(), messageId: node.messageId() };
}

/** getImap() returns the shared connection; sending itself only needs SMTP. */
async function send(a, o, getImap) {
  const mail = await compose(a, o, o.forwardOf ? await getImap() : null, false);
  const t = smtpTransport(a);
  try {
    await t.sendMail({ envelope: mail.envelope, raw: mail.raw });
  } catch (e) {
    throw new Error(e.code === 'EAUTH' ? `SMTP login failed: ${e.response || ''}` : `Sending failed: ${describe(e)}`);
  } finally { t.close(); }

  // Gmail and Microsoft save sent mail automatically; others need an explicit copy. Both extras are best-effort.
  if (!/gmail|office365|outlook/i.test(a.smtpHost)) {
    try {
      const c = await getImap();
      const sent = await folderByRole(c, 'sent');
      if (sent) await c.append(sent, mail.raw, ['\\Seen']);
    } catch { /* sending succeeded */ }
  }
  if (o.inReplyTo) {
    try {
      const c = await getImap();
      await locked(c, 'INBOX', false, async () => {
        const found = await c.search({ header: { 'message-id': o.inReplyTo } }, { uid: true });
        if (found?.length) await c.messageFlagsAdd(set(found), ['\\Answered'], { uid: true });
      });
    } catch { /* sending succeeded */ }
  }
  return mail.messageId;
}

async function saveDraft(a, o, c) {
  const mail = await compose(a, o, c, true);
  const drafts = (await folderByRole(c, 'drafts')) || (await ensureFolder(c, 'Drafts'));
  must(await c.append(drafts, mail.raw, ['\\Draft', '\\Seen']), 'save the draft');
}

// ---------------- Snooze / follow-ups ----------------

async function snooze(c, folder, uid) {
  const snoozed = await ensureFolder(c, 'Snoozed');
  return locked(c, folder, false, async () => {
    const h = toHeader(await fetchOne(c, uid));
    if (!h.messageId) throw new Error("This message can't be snoozed (it has no Message-ID)");
    await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    await move(c, [uid], snoozed);
    return { messageId: h.messageId, subject: h.subject, from: h.from };
  });
}

async function unsnooze(c, messageId) {
  const snoozed = (await c.list()).find((f) => f.name === 'Snoozed');
  if (!snoozed) return;
  await locked(c, snoozed.path, false, async () => {
    const found = await c.search({ header: { 'message-id': messageId } }, { uid: true });
    if (!found?.length) return;
    await c.messageFlagsRemove(set(found), ['\\Seen'], { uid: true });
    await move(c, found, 'INBOX');
  });
}

const hasReply = (c, messageId) => locked(c, 'INBOX', true, async () => {
  const found = await c.search({ or: [{ header: { 'in-reply-to': messageId } }, { header: { references: messageId } }] }, { uid: true });
  return !!found?.length;
});

// ---------------- New mail and inbox rules ----------------

async function preview(c, m) {
  try {
    const parts = sortParts(m.bodyStructure);
    let t = parts.text.length ? (await download(c, m.uid, parts.text[0])).toString('utf8')
      : parts.html.length ? (await download(c, m.uid, parts.html[0])).toString('utf8').replace(/<style.*?<\/style>/gs, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ') : '';
    t = t.replace(/\s+/g, ' ').trim();
    return t.length > 160 ? `${t.slice(0, 160)}…` : t;
  } catch { return ''; }
}

/** Unread INBOX messages newer than `state`, plus the position to remember. The first run only records it. */
const newMail = (c, state) => locked(c, 'INBOX', true, async () => {
  const uidValidity = String(c.mailbox.uidValidity);
  if (!state || state.uidValidity !== uidValidity) {
    const last = c.mailbox.exists ? (await c.fetchOne(String(c.mailbox.exists), { uid: true })).uid : 0;
    return { state: { uidValidity, lastUid: last }, fresh: [] };
  }
  const found = [];
  for await (const m of c.fetch(`${state.lastUid + 1}:*`, HEADER_QUERY, { uid: true })) if (m.uid > state.lastUid) found.push(m);
  const fresh = [];
  for (const m of found) if (!m.flags.has('\\Seen')) fresh.push({ ...toHeader(m), preview: await preview(c, m) });
  const lastUid = found.reduce((n, m) => Math.max(n, m.uid), state.lastUid);
  return { state: { uidValidity, lastUid }, fresh };
});

const addressText = (l) => (l || []).map((a) => `${a.name || ''} ${a.email}`).join(' ');

function ruleMatches(r, m) {
  const hay = (r.field === 'subject' ? m.subject
    : r.field === 'to' ? `${addressText(m.to)} ${addressText(m.cc)}`
    : r.field === 'any' ? `${addressText(m.from)} ${m.subject} ${addressText(m.to)} ${m.preview}`
    : addressText(m.from)).toLowerCase();
  return String(r.contains || '').toLowerCase().split(',').some((t) => t.trim() && hay.includes(t.trim()));
}

/** Applies inbox rules to new mail; returns the UIDs that must not notify. */
async function applyRules(c, accountId, rules, messages) {
  const muted = new Set();
  const read = [], flag = [], del = [], moves = new Map();
  for (const m of messages) {
    const r = rules.find((x) => x.enabled !== false && (!x.accountId || x.accountId === accountId) && ruleMatches(x, m));
    if (!r) continue;
    if (r.action === 'move' && r.folder?.trim()) moves.set(r.folder.trim(), [...(moves.get(r.folder.trim()) || []), m.uid]);
    else if (r.action === 'read') read.push(m.uid);
    else if (r.action === 'flag') flag.push(m.uid);
    else if (r.action === 'delete') del.push(m.uid);
    if (['move', 'read', 'delete', 'mute'].includes(r.action)) muted.add(m.uid);
  }
  if (!read.length && !flag.length && !del.length && !moves.size) return muted;
  try {
    const targets = new Map();
    for (const name of moves.keys()) targets.set(name, await ensureFolder(c, name));
    const trash = del.length ? await folderByRole(c, 'trash') : null;
    await locked(c, 'INBOX', false, async () => {
      if (read.length) await c.messageFlagsAdd(set(read), ['\\Seen'], { uid: true });
      if (flag.length) await c.messageFlagsAdd(set(flag), ['\\Flagged'], { uid: true });
      for (const [name, uids] of moves) await move(c, uids, targets.get(name));
      if (del.length) await trashOrDelete(c, 'INBOX', del, trash);
    });
  } catch { /* rules are best-effort and never block notifications */ }
  return muted;
}

module.exports = {
  connect, testAccount, listFolders, createFolder, listMessages, search, getMessage, attachment, attachmentData, listAttachments,
  setFlags, markAllRead, moveMessages, deleteMessages, deleteFromSender, send, saveDraft, snooze, unsnooze, hasReply, newMail, applyRules,
};
