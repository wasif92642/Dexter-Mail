import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Browser } from '@capacitor/browser';
import { askText } from '../lib/dialog';
import { organizeFolders, roleFolder } from '../lib/folders';
import { Mail, accountLabel, fmtAddr, fmtAddrFull, type Account, type Attachment, type Folder, type MessageBody } from '../lib/mail';
import { findCode, learnContacts } from '../lib/prefs';
import type { Item, Toast } from '../App';
import type { Draft } from './Compose';
import { avatarColor, errMsg, escapeHtml, fmtFull, fmtSize, htmlToText, initials } from '../lib/util';
import { AI_OFF, aiAllows, aiReady, extractEvent, extractTasks, loadAiConfig, smartReplies, summarize, summarizeDocument, translate, type ExtractedTask } from '../ai/ai';
import { useAiConfig } from '../ai/useAiConfig';
import { cacheMessage, getCachedMessage, isPinned, isVip, pinKey, togglePin, unsubscribe as doUnsubscribe } from '../lib/smart';
import { buildReply, fmtRange, parseIcs, type PartStat } from '../lib/ics';
import { addTask, duePresets, fmtDue } from '../lib/tasks';
import { Icon } from './Icons';
import { TimeSheet } from './SnoozeSheet';
import { AiDots, Sheet } from './ui';
import { PriorityStrip, SecurityBanner, TeamPanel } from './MessageInsights';

interface Props {
  item: Item;
  accounts: Account[];
  folders: Folder[];
  onBack(): void;
  onCompose(d: Partial<Draft>): void;
  onWebSearch(q: string): void;
  onChanged(): void;
  toast: Toast;
}

type SheetKind = '' | 'move' | 'snooze' | 'task' | 'aitasks';

export function MessageView({ item, accounts, folders, onBack, onCompose, onWebSearch, onChanged, toast }: Props) {
  const cacheId = `${item.accountId}:${item.folder}:${item.uid}`;
  const [msg, setMsg] = useState<MessageBody | null>(() => getCachedMessage(cacheId));
  const [error, setError] = useState('');
  const [showImages, setShowImages] = useState(() => localStorage.getItem('alwaysImages') === '1');
  const [hasBlocked, setHasBlocked] = useState(false);
  const [ai, setAi] = useState<{ title: string; text: string; loading: boolean } | null>(null);
  const [replies, setReplies] = useState<string[]>([]);
  const [sheet, setSheet] = useState<SheetKind>('');
  const [menu, setMenu] = useState(false);
  const [details, setDetails] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [aiTasks, setAiTasks] = useState<(ExtractedTask & { pick: boolean })[] | null>(null);
  const [rsvp, setRsvp] = useState<PartStat | ''>('');
  const host = useRef<HTMLDivElement>(null);
  const account = accounts.find((a) => a.id === item.accountId);
  const aiOn = aiAllows(useAiConfig(), item.accountId);

  useEffect(() => {
    Mail.getMessage({ accountId: item.accountId, folder: item.folder, uid: item.uid })
      .then((m) => { setMsg(m); setError(''); learnContacts([...m.from, ...m.cc]); cacheMessage(cacheId, m); setPinned(isPinned(pinKey(m, item.accountId))); })
      .catch((e) => { if (!getCachedMessage(cacheId)) setError(errMsg(e)); else toast('Offline – showing saved copy', 'err'); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  const plain = msg ? (msg.text || htmlToText(msg.html || '')) : '';
  const code = msg ? findCode(`${msg.subject}\n${plain.slice(0, 3000)}`) : null;
  const invite = useMemo(() => (msg?.ics ? parseIcs(msg.ics) : null), [msg]);

  // Render sanitized HTML into a shadow root so email CSS can't break the app.
  useEffect(() => {
    if (!msg || !host.current) return;
    const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: 'open' });
    let blocked = false;
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener'); }
      if (!showImages && node.tagName === 'IMG') {
        const src = node.getAttribute('src') || '';
        if (/^https?:/i.test(src)) { node.setAttribute('data-blocked', src); node.removeAttribute('src'); blocked = true; }
      }
    });
    const source = msg.html || `<pre style="white-space:pre-wrap;font-family:inherit;margin:0">${escapeHtml(msg.text || '')}</pre>`;
    const clean = DOMPurify.sanitize(source, { WHOLE_DOCUMENT: false, FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base'], ADD_ATTR: ['target'] });
    DOMPurify.removeHook('afterSanitizeAttributes');
    setHasBlocked(blocked);
    root.innerHTML = `<style>
      :host{display:block;color:var(--text);}
      .mail{font-family:system-ui,-apple-system,Roboto,sans-serif;font-size:15px;line-height:1.55;word-wrap:break-word;overflow-x:auto;padding:16px}
      .mail img{max-width:100%;height:auto}
      .mail table{max-width:100%!important}
      .mail a{color:var(--accent)}
      .mail blockquote{border-left:3px solid var(--line);margin:8px 0;padding-left:10px;color:var(--muted)}
      .mail.light{background:#fff;color:#111;border-radius:16px}
    </style><div class="mail ${msg.html ? 'light' : ''}">${clean}</div>`;
    const onClick = (e: Event) => {
      const a = (e.target as HTMLElement).closest('a');
      if (!a) return;
      e.preventDefault();
      const href = a.getAttribute('href') || '';
      if (href.startsWith('mailto:')) onCompose({ to: decodeURIComponent(href.slice(7).split('?')[0]) });
      else if (/^https?:/i.test(href)) Browser.open({ url: href });
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }, [msg, showImages, onCompose]);

  async function act(fn: () => Promise<unknown>, ok: string, close = true) {
    try { await fn(); toast(ok); onChanged(); if (close) onBack(); } catch (e) { toast(errMsg(e), 'err'); }
  }
  const base = { accountId: item.accountId, folder: item.folder, uids: [item.uid] };
  const roleName = (r: Folder['role']) => roleFolder(folders, r)?.fullName;
  const origin = { accountId: item.accountId, folder: item.folder, uid: item.uid };

  function reply(mode: 'reply' | 'all' | 'forward', prefill = '') {
    if (!msg) return;
    const me = account?.email.toLowerCase();
    const quoteHeader = `On ${fmtFull(msg.date)}, ${msg.from[0] ? fmtAddrFull(msg.from[0]) : ''} wrote:`;
    const subjectBase = msg.subject.replace(/^((re|fwd?|aw|wg):\s*)+/i, '');
    const quotedBody = msg.html ? DOMPurify.sanitize(msg.html) : escapeHtml(msg.text || '').replace(/\n/g, '<br>');
    if (mode === 'forward') {
      onCompose({
        accountId: item.accountId,
        subject: `Fwd: ${subjectBase}`,
        quoted: `<br><div>---------- Forwarded message ----------<br>From: ${escapeHtml(msg.from.map(fmtAddrFull).join(', '))}<br>Date: ${escapeHtml(fmtFull(msg.date))}<br>Subject: ${escapeHtml(msg.subject)}<br>To: ${escapeHtml(msg.to.map(fmtAddrFull).join(', '))}<br><br>${quotedBody}</div>`,
        forwardFrom: { accountId: item.accountId, folder: item.folder, uid: item.uid, attachments: msg.attachments },
      });
      return;
    }
    const replyTo = msg.replyTo.length ? msg.replyTo : msg.from;
    const cc = mode === 'all'
      ? [...msg.to, ...msg.cc].filter((a) => a.email.toLowerCase() !== me && !replyTo.some((r) => r.email === a.email)).map(fmtAddrFull)
      : [];
    onCompose({
      accountId: item.accountId,
      to: replyTo.map(fmtAddrFull).join(', '),
      cc: cc.join(', '),
      subject: `Re: ${subjectBase}`,
      inReplyTo: msg.messageId,
      references: [msg.references, msg.messageId].filter(Boolean).join(' '),
      quoted: `<br><div>${escapeHtml(quoteHeader)}</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${quotedBody}</blockquote>`,
      replyContext: plain,
      body: prefill,
      origin,
    });
  }

  async function needAi() {
    const cfg = await loadAiConfig();
    if (!aiAllows(cfg, item.accountId)) { toast(AI_OFF, 'err'); return false; }
    const ok = aiReady(cfg);
    if (!ok) toast('Add an AI key in Settings → AI', 'err');
    return ok;
  }

  async function runAi(title: string, fn: () => Promise<string>) {
    setMenu(false);
    if (!(await needAi())) return;
    setAi({ title, text: '', loading: true });
    try { setAi({ title, text: await fn(), loading: false }); } catch (e) { setAi({ title, text: errMsg(e), loading: false }); }
  }

  async function aiFindTasks() {
    setMenu(false);
    if (!(await needAi())) return;
    setSheet('aitasks');
    setAiTasks(null);
    try {
      const t = await extractTasks(`Subject: ${msg?.subject}\nFrom: ${fmtAddr(msg?.from[0])}\n\n${plain}`);
      setAiTasks(t.map((x) => ({ ...x, pick: true })));
    } catch (e) { toast(errMsg(e), 'err'); setSheet(''); }
  }

  async function saveAiTasks() {
    const picked = (aiTasks || []).filter((t) => t.pick);
    for (const t of picked) {
      const due = t.due ? new Date(t.due).getTime() : undefined;
      await addTask({ title: t.title, note: t.note, due: due && !isNaN(due) ? due : undefined, source: { ...origin, subject: msg?.subject || '', from: msg?.from } });
    }
    setSheet('');
    toast(`${picked.length} task${picked.length === 1 ? '' : 's'} added`);
  }

  async function quickTask(due?: number) {
    await addTask({ title: taskTitle.trim() || msg?.subject || 'Follow up', due, source: { ...origin, subject: msg?.subject || '', from: msg?.from } });
    setSheet('');
    toast(due ? `Task added · reminder ${fmtDue(due)}` : 'Task added');
  }

  async function aiEvent() {
    setMenu(false);
    if (!(await needAi())) return;
    toast('Looking for a date…');
    try {
      const ev = await extractEvent(`Subject: ${msg?.subject}\n\n${plain}`);
      if (!ev) return toast('No date or meeting found in this email', 'err');
      const start = new Date(ev.start).getTime();
      const end = ev.end ? new Date(ev.end).getTime() : start + 3_600_000;
      await Mail.addToCalendar({ title: ev.title, start, end, allDay: !!ev.allDay, location: ev.location, description: `From email: ${msg?.subject}` });
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  async function respond(status: PartStat) {
    if (!invite || !account || !msg) return;
    const label = status === 'ACCEPTED' ? 'Accepted' : status === 'DECLINED' ? 'Declined' : 'Tentative';
    try {
      await Mail.send({
        accountId: account.id,
        to: invite.organizerEmail || msg.from[0]?.email,
        subject: `${label}: ${invite.summary}`,
        text: `${account.name || account.email} has ${label.toLowerCase()} this invitation.`,
        html: `<p>${escapeHtml(account.name || account.email)} has ${label.toLowerCase()} this invitation.</p>`,
        inReplyTo: msg.messageId,
        ics: buildReply(invite, { email: account.email, name: account.name }, status),
      });
      setRsvp(status);
      toast(`${label} – organizer notified`);
      if (status !== 'DECLINED') Mail.addToCalendar({ title: invite.summary, start: invite.start, end: invite.end, allDay: invite.allDay, location: invite.location, description: invite.description }).catch(() => {});
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  async function summarizeAttachment(a: Attachment) {
    if (!(await needAi())) return;
    setAi({ title: `Summary · ${a.name}`, text: '', loading: true });
    try {
      const d = await Mail.getAttachmentData({ accountId: item.accountId, folder: item.folder, uid: item.uid, index: a.index });
      const text = d.text ?? null;
      const supported = /pdf|image\//.test(d.mime);
      if (!text && !supported) throw new Error('This file type can’t be summarized yet (PDF, images, Word, text work)');
      const s = await summarizeDocument(text ? null : { mime: d.mime, base64: d.base64 || '', name: d.name }, text, d.name);
      setAi({ title: `Summary · ${a.name}`, text: s, loading: false });
    } catch (e) { setAi({ title: `Summary · ${a.name}`, text: errMsg(e), loading: false }); }
  }

  const sender = msg?.from[0] ?? item.from[0];

  return (
    <div className="screen-inner">
      <header className="topbar">
        <button className="icon-btn" onClick={onBack}><Icon name="back" /></button>
        <div className="grow" />
        <button className="icon-btn" title="Archive" onClick={() => {
          const t = roleName('archive');
          if (!t) return toast('No archive folder for this account', 'err');
          act(() => Mail.moveMessages({ ...base, target: t }), 'Archived');
        }}><Icon name="archive" /></button>
        <button className="icon-btn" title="Snooze" onClick={() => setSheet('snooze')}><Icon name="snooze" /></button>
        <button className="icon-btn" title="Delete" onClick={() => act(() => Mail.deleteMessages(base), 'Deleted')}><Icon name="trash" /></button>
        <button className="icon-btn" onClick={() => setMenu((m) => !m)}><Icon name="more" /></button>
      </header>

      {menu && (
        <>
          <div className="menu-scrim" onClick={() => setMenu(false)} />
          <div className="menu">
            <button onClick={() => { setMenu(false); setTaskTitle(msg?.subject || ''); setSheet('task'); }}><Icon name="tasks" size={18} /> Add to tasks</button>
            {aiOn ? (
              <>
                <button onClick={aiFindTasks}><Icon name="sparkle" size={18} /> AI: find to-dos</button>
                <button onClick={aiEvent}><Icon name="calendar" size={18} /> AI: create calendar event</button>
                <button onClick={() => runAi('Summary', () => summarize(plain))}><Icon name="sparkle" size={18} /> AI summary</button>
                <button onClick={async () => { const lang = await askText('Translate to which language?', { value: 'English' }); if (lang) runAi(`Translation (${lang})`, () => translate(plain.slice(0, 8000), lang)); }}>
                  <Icon name="globe" size={18} /> AI translate
                </button>
              </>
            ) : (
              <button onClick={() => { setMenu(false); toast(AI_OFF); }}><Icon name="sparkle" size={18} /> AI is off for this account</button>
            )}
            <div className="menu-sep" />
            <button onClick={() => { setMenu(false); if (msg) { setPinned(togglePin(pinKey(msg, item.accountId))); toast(pinned ? 'Unpinned' : 'Pinned to top'); } }}>
              <Icon name="pin" size={18} /> {pinned ? 'Unpin' : 'Pin to top'}
            </button>
            <button onClick={() => { setMenu(false); act(async () => { await Mail.setFlags({ ...base, flagged: !msg?.flagged }); setMsg((m) => m && { ...m, flagged: !m.flagged }); }, msg?.flagged ? 'Unflagged' : 'Flagged', false); }}>
              <Icon name="star" size={18} /> {msg?.flagged ? 'Remove flag' : 'Flag'}
            </button>
            <button onClick={() => { setMenu(false); act(() => Mail.setFlags({ ...base, seen: false }), 'Marked unread'); }}><Icon name="mail" size={18} /> Mark unread</button>
            <button onClick={() => { setMenu(false); setSheet('move'); }}><Icon name="move" size={18} /> Move to…</button>
            <button onClick={() => {
              const t = roleName('junk');
              setMenu(false);
              if (!t) return toast('No junk folder found', 'err');
              act(() => Mail.moveMessages({ ...base, target: t }), 'Moved to Junk');
            }}><Icon name="junk" size={18} /> Report junk</button>
            <button onClick={() => { setMenu(false); onWebSearch(window.getSelection()?.toString().trim() || msg?.subject || ''); }}><Icon name="search" size={18} /> Search the web</button>
          </div>
        </>
      )}

      <div className="msg-scroll">
        {error && <div className="error-box m16">{error}</div>}
        {!msg && !error && <div className="center pad"><div className="spinner" /></div>}
        {msg && (
          <>
            <h2 className="msg-subject">
              {msg.subject || '(no subject)'}
              {msg.flagged && <Icon name="star" size={18} className="flag" />}
              {pinned && <Icon name="pin" size={16} className="pinned" />}
            </h2>
            <div className="msg-head" onClick={() => setDetails((d) => !d)}>
              <div className="avatar" style={{ background: avatarColor(sender?.email || '') }}>{initials(sender)}</div>
              <div className="grow">
                <div className="row-top">
                  <b className="ellipsis">{fmtAddr(sender)}</b>
                  {isVip(sender?.email) && <span className="badge-soft">VIP</span>}
                  <span className="date">{fmtFull(msg.date)}</span>
                </div>
                <div className="muted small ellipsis">to {msg.to.map(fmtAddr).join(', ') || 'me'}{account ? ` · ${accountLabel(account)}` : ''}</div>
                {details && (
                  <div className="details small">
                    <div><b>From:</b> {msg.from.map(fmtAddrFull).join(', ')}</div>
                    <div><b>To:</b> {msg.to.map(fmtAddrFull).join(', ')}</div>
                    {msg.cc.length > 0 && <div><b>Cc:</b> {msg.cc.map(fmtAddrFull).join(', ')}</div>}
                    <div><b>Folder:</b> {item.folder}</div>
                  </div>
                )}
              </div>
            </div>

            <SecurityBanner msg={msg} account={account} onJunk={() => {
              const t = roleName('junk');
              if (!t) return toast('No junk folder found', 'err');
              act(() => Mail.moveMessages({ ...base, target: t }), 'Reported and moved to Junk');
            }} />
            <PriorityStrip msg={msg} account={account} />
            <TeamPanel item={item} msg={msg} toast={toast} />

            {invite && (
              <div className="event-card">
                <div className="event-date">
                  <span>{new Date(invite.start).toLocaleDateString([], { month: 'short' })}</span>
                  <b>{new Date(invite.start).getDate()}</b>
                </div>
                <div className="grow">
                  <b>{invite.summary}</b>
                  <div className="muted small">{fmtRange(invite.start, invite.end, invite.allDay)}</div>
                  {invite.location && <div className="muted small ellipsis">📍 {invite.location}</div>}
                  {invite.organizerName && <div className="muted small">Organizer: {invite.organizerName}</div>}
                  {invite.method === 'REQUEST' ? (
                    <div className="row-actions start">
                      <button className={`btn sm ${rsvp === 'ACCEPTED' ? 'primary' : ''}`} onClick={() => respond('ACCEPTED')}>Yes</button>
                      <button className={`btn sm ${rsvp === 'TENTATIVE' ? 'primary' : ''}`} onClick={() => respond('TENTATIVE')}>Maybe</button>
                      <button className={`btn sm ${rsvp === 'DECLINED' ? 'primary' : ''}`} onClick={() => respond('DECLINED')}>No</button>
                    </div>
                  ) : null}
                  <button className="link small" onClick={() => Mail.addToCalendar({ title: invite.summary, start: invite.start, end: invite.end, allDay: invite.allDay, location: invite.location, description: invite.description })}>
                    + Add to my calendar
                  </button>
                </div>
              </div>
            )}

            {(code || msg.unsubscribe) && (
              <div className="quick-row">
                {code && (
                  <button className="chip on" onClick={() => navigator.clipboard.writeText(code).then(() => toast(`Copied ${code}`)).catch(() => toast(code))}>
                    <Icon name="copy" size={15} /> Copy code {code}
                  </button>
                )}
                {msg.unsubscribe && (
                  <button className="chip" onClick={() => { if (confirm(`Unsubscribe from ${fmtAddr(msg.from[0])}?`)) doUnsubscribe(msg, item.accountId).then((r) => toast(r)).catch((e) => toast(errMsg(e), 'err')); }}>
                    <Icon name="unsub" size={15} /> Unsubscribe
                  </button>
                )}
              </div>
            )}

            {ai && (
              <div className="ai-card">
                <div className="ai-card-head"><Icon name="sparkle" size={16} /> {ai.title}
                  <button className="icon-btn sm" onClick={() => setAi(null)}><Icon name="close" size={16} /></button>
                </div>
                {ai.loading ? <AiDots /> : <div className="ai-text">{ai.text}</div>}
              </div>
            )}

            {hasBlocked && !showImages && (
              <div className="banner">
                <span>Remote images hidden for privacy.</span>
                <button className="link" onClick={() => setShowImages(true)}>Show</button>
              </div>
            )}

            <div ref={host} className="msg-body" />

            {msg.attachments.length > 0 && (
              <div className="attachments">
                {msg.attachments.map((a) => (
                  <div key={a.index} className="attachment">
                    <button className="att-main" onClick={() =>
                      Mail.openAttachment({ accountId: item.accountId, folder: item.folder, uid: item.uid, index: a.index }).catch((e) => toast(errMsg(e), 'err'))}>
                      <span className="att-icon"><Icon name={a.mime.startsWith('image/') ? 'image' : 'file'} size={18} /></span>
                      <span className="grow ellipsis">{a.name}<small className="muted block">{fmtSize(a.size)}</small></span>
                    </button>
                    {aiOn && <button className="icon-btn sm ai-ink" title="AI summary" onClick={() => summarizeAttachment(a)}><Icon name="sparkle" size={17} /></button>}
                  </div>
                ))}
              </div>
            )}

            <div className="smart-replies">
              {!aiOn ? null : replies.length === 0
                ? <button className="chip ai" onClick={async () => { if (await needAi()) smartReplies(plain).then(setReplies).catch((e) => toast(errMsg(e), 'err')); }}><Icon name="sparkle" size={15} /> Suggest replies</button>
                : replies.map((r) => <button key={r} className="chip ai" onClick={() => reply('reply', r)}>{r}</button>)}
            </div>
            <div style={{ height: 110 }} />
          </>
        )}
      </div>

      {msg && (
        <div className="reply-bar">
          <button className="btn" onClick={() => reply('reply')}><Icon name="reply" size={18} /> Reply</button>
          <button className="btn" onClick={() => reply('all')}><Icon name="replyAll" size={18} /> All</button>
          <button className="btn" onClick={() => reply('forward')}><Icon name="forward" size={18} /> Forward</button>
        </div>
      )}

      {sheet === 'move' && (
        <Sheet title="Move to folder" onClose={() => setSheet('')}>
          {Object.values(organizeFolders(folders)).flat().filter(({ folder: f }) => f.selectable && f.fullName !== item.folder).map(({ folder: f, label, depth }) => (
            <button key={f.fullName} className="nav-item" style={{ paddingLeft: 16 + depth * 16 }}
              onClick={() => { setSheet(''); act(() => Mail.moveMessages({ ...base, target: f.fullName }), `Moved to ${label}`); }}>
              <Icon name="folder" size={18} /> {label}
            </button>
          ))}
        </Sheet>
      )}

      {sheet === 'snooze' && (
        <TimeSheet title="Snooze until…" onClose={() => setSheet('')}
          onPick={(until) => { setSheet(''); act(() => Mail.snooze({ accountId: item.accountId, folder: item.folder, uid: item.uid, until }), `Snoozed until ${new Date(until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`); }} />
      )}

      {sheet === 'task' && (
        <Sheet title="Add to tasks" onClose={() => setSheet('')}>
          <div className="pad-s">
            <input autoFocus value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="Task title" />
          </div>
          <button className="nav-item" onClick={() => quickTask()}><Icon name="tasks" size={19} /> <span className="grow">No reminder</span></button>
          {duePresets().map((p) => (
            <button key={p.label} className="nav-item" onClick={() => quickTask(p.at)}>
              <Icon name="bell" size={19} /> <span className="grow">{p.label}</span><span className="muted small">{fmtDue(p.at)}</span>
            </button>
          ))}
        </Sheet>
      )}

      {sheet === 'aitasks' && (
        <Sheet title="To-dos found by AI" onClose={() => setSheet('')}>
          {!aiTasks && <div className="pad"><AiDots /></div>}
          {aiTasks?.length === 0 && <p className="muted pad-s">No action items in this email.</p>}
          {aiTasks?.map((t, i) => (
            <label key={i} className="task-pick">
              <input type="checkbox" checked={t.pick} onChange={(e) => setAiTasks((l) => l!.map((x, j) => (j === i ? { ...x, pick: e.target.checked } : x)))} />
              <span className="grow"><b>{t.title}</b>{t.due && <small className="muted block">Due {fmtDue(new Date(t.due).getTime())}</small>}{t.note && <small className="muted block">{t.note}</small>}</span>
            </label>
          ))}
          {!!aiTasks?.length && <div className="pad-s"><button className="btn primary block" onClick={saveAiTasks}>Add selected tasks</button></div>}
        </Sheet>
      )}
    </div>
  );
}
