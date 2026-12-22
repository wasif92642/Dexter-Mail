import { useEffect, useRef, useState } from 'react';
import { Mail, type Account, type Attachment, type OutgoingAttachment, type OutgoingMessage } from '../lib/mail';
import {
  expandSnippet, getSignatures, getTemplates, learnFromAddressList, saveTemplates, suggestContacts, type Signature, type Template,
} from '../lib/prefs';
import type { Toast } from '../App';
import { askText } from '../lib/dialog';
import { device } from '../lib/platform';
import { errMsg, escapeHtml, fileToBase64, fmtSize } from '../lib/util';
import { markdownToHtml, markdownToText } from '../lib/smart';
import { dlpScan, getEnterpriseSettings } from '../lib/enterprise';
import { AI_OFF, aiAllows, aiReady, fixGrammar, rewrite, suggestContinuation, writeEmail } from '../ai/ai';
import { useAiConfig } from '../ai/useAiConfig';
import { applyFix, checkGrammar, type GrammarIssue } from '../ai/grammar';
import { Icon } from './Icons';
import { TimeSheet } from './SnoozeSheet';
import { AiDots, Sheet, Toggle } from './ui';

export interface Draft {
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  quoted?: string; // HTML of the quoted / forwarded original
  inReplyTo?: string;
  references?: string;
  replyContext?: string; // plain text of the email being replied to (for AI)
  forwardFrom?: { accountId: string; folder: string; uid: number; attachments: Attachment[] };
  origin?: { accountId: string; folder: string; uid: number }; // message being replied to
  files?: LocalFile[];
  restored?: boolean; // reopened after "Undo send" / cancelled schedule: signature already included
}

export interface SendOptions { followupAt?: number; archiveOriginal?: boolean }

interface Props { draft: Draft; accounts: Account[]; onClose(): void; onSend(out: OutgoingMessage, draft: Draft, opts: SendOptions): void; toast: Toast }

export type LocalFile = OutgoingAttachment & { size: number };

type SheetKind = '' | 'schedule' | 'templates' | 'signature' | 'options';

const FOLLOWUP = [
  { label: 'Off', days: 0 },
  { label: '1 day', days: 1 },
  { label: '3 days', days: 3 },
  { label: '1 week', days: 7 },
];

export function Compose({ draft, accounts, onClose, onSend, toast }: Props) {
  const [d, setD] = useState<Draft>(() => {
    const acc = accounts.find((a) => a.id === draft.accountId) ?? accounts[0];
    const sig = acc?.signature && !draft.restored ? `\n\n${acc.signature}` : '';
    return { ...draft, accountId: acc?.id ?? '', body: (draft.body || '') + sig };
  });
  const [showCc, setShowCc] = useState(!!(draft.cc || draft.bcc));
  const [files, setFiles] = useState<LocalFile[]>(draft.files ?? []);
  const [sheet, setSheet] = useState<SheetKind>('');
  const [templates, setTemplates] = useState<Template[]>(getTemplates);
  const [signatures] = useState<Signature[]>(getSignatures);
  const [sending, setSending] = useState(false);
  const aiCfg = useAiConfig();
  const [aiBusy, setAiBusy] = useState('');
  const [undo, setUndo] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState('');
  const [writeOpen, setWriteOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [issues, setIssues] = useState<GrammarIssue[] | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [followupDays, setFollowupDays] = useState(0);
  const [archiveOriginal, setArchiveOriginal] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);
  const suggestTimer = useRef<number>();
  const suggestAbort = useRef<AbortController>();
  const fileInput = useRef<HTMLInputElement>(null);

  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setD((x) => ({ ...x, [k]: e.target.value }));
  const ready = aiReady(aiCfg);
  const account = accounts.find((a) => a.id === d.accountId);
  // Replying or forwarding also exposes the original's account, whatever "From" is set to.
  const aiOff = [d.accountId, d.origin?.accountId, d.forwardFrom?.accountId].some((id) => id && !aiAllows(aiCfg, id));

  useEffect(() => {
    if (!aiOff) return;
    window.clearTimeout(suggestTimer.current);
    suggestAbort.current?.abort();
    setSuggestion('');
    setWriteOpen(false);
    setToolsOpen(false);
  }, [aiOff]);

  // ---------- Typing: snippets + AI suggestions ----------
  function onBodyChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    let v = e.target.value;
    const el = e.target;
    const exp = expandSnippet(v, el.selectionStart);
    if (exp) {
      v = exp.text;
      requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = exp.cursor; });
    }
    setD((x) => ({ ...x, body: v }));
    setSuggestion('');
    setIssues(null);
    window.clearTimeout(suggestTimer.current);
    suggestAbort.current?.abort();
    if (!ready || aiOff || !aiCfg?.autoSuggest) return;
    suggestTimer.current = window.setTimeout(async () => {
      const before = v.slice(0, el.selectionStart);
      if (el.selectionStart !== el.selectionEnd || before.trim().length < 12 || /\n\s*$/.test(before)) return;
      const ctrl = new AbortController();
      suggestAbort.current = ctrl;
      try {
        const s = await suggestContinuation(before, d.subject, ctrl.signal);
        if (!ctrl.signal.aborted && s) setSuggestion(/\s$/.test(before) || /^[\s.,!?;:]/.test(s) ? s : ` ${s}`);
      } catch { /* ignore suggestion failures */ }
    }, 1100);
  }

  function acceptSuggestion() {
    const el = body.current;
    if (!el || !suggestion) return;
    const pos = el.selectionStart;
    setD((x) => ({ ...x, body: x.body.slice(0, pos) + suggestion + x.body.slice(pos) }));
    const len = suggestion.length;
    setSuggestion('');
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = pos + len; });
  }

  // ---------- Formatting (Markdown-style) ----------
  function wrap(before: string, after = before, placeholder = 'text') {
    const el = body.current!;
    const s = el.selectionStart, e = el.selectionEnd;
    const sel = d.body.slice(s, e) || placeholder;
    const next = d.body.slice(0, s) + before + sel + after + d.body.slice(e);
    setD((x) => ({ ...x, body: next }));
    requestAnimationFrame(() => { el.focus(); el.selectionStart = s + before.length; el.selectionEnd = s + before.length + sel.length; });
  }
  function bullet() {
    const el = body.current!;
    const s = el.selectionStart;
    const lineStart = d.body.lastIndexOf('\n', s - 1) + 1;
    const next = d.body.slice(0, lineStart) + '- ' + d.body.slice(lineStart);
    setD((x) => ({ ...x, body: next }));
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = s + 2; });
  }
  async function link() {
    const url = await askText('Link URL', { value: 'https://' });
    if (url && url !== 'https://') wrap('[', `](${url.startsWith('http') ? url : `https://${url}`})`, 'link text');
  }

  function insertAtCursor(text: string) {
    const el = body.current;
    const pos = el ? el.selectionStart : d.body.length;
    const sig = account?.signature;
    const sigIdx = sig ? d.body.lastIndexOf(sig) : -1;
    const at = pos === 0 && !d.body.slice(0, sigIdx > 0 ? sigIdx : d.body.length).trim() ? 0 : pos;
    setD((x) => ({ ...x, body: x.body.slice(0, at) + text + x.body.slice(at) }));
  }

  // ---------- Voice ----------
  async function dictate() {
    try {
      const { text } = await Mail.dictate({ prompt: 'Speak your email' });
      if (!text) return;
      insertAtCursor((d.body && !/\s$/.test(d.body.slice(0, body.current?.selectionStart ?? 0)) ? ' ' : '') + text);
      if (ready) toast('Tip: tap “Fix grammar” to polish dictated text');
    } catch (e) { if (errMsg(e) !== 'cancelled') toast(errMsg(e), 'err'); }
  }

  // ---------- Availability ----------
  async function insertAvailability() {
    setToolsOpen(false);
    try {
      const now = new Date();
      const from = new Date(now); from.setHours(0, 0, 0, 0);
      const to = new Date(from); to.setDate(to.getDate() + 8);
      const { events } = await Mail.getAgenda({ from: from.getTime(), to: to.getTime() });
      const lines: string[] = [];
      for (let i = 0, days = 0; days < 4 && i < 8; i++) {
        const day = new Date(from); day.setDate(day.getDate() + i);
        if (day.getDay() === 0 || day.getDay() === 6) continue;
        const start = new Date(day); start.setHours(9, 0, 0, 0);
        const end = new Date(day); end.setHours(18, 0, 0, 0);
        let cursor = Math.max(start.getTime(), i === 0 ? Date.now() + 3_600_000 : 0);
        const busy = events.filter((e) => !e.allDay && e.end > start.getTime() && e.begin < end.getTime()).sort((a, b) => a.begin - b.begin);
        const free: string[] = [];
        const t = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        for (const b of busy) {
          if (b.begin - cursor >= 3_600_000) free.push(`${t(cursor)}–${t(b.begin)}`);
          cursor = Math.max(cursor, b.end);
        }
        if (end.getTime() - cursor >= 3_600_000) free.push(`${t(cursor)}–${t(end.getTime())}`);
        if (free.length) { lines.push(`- ${day.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}: ${free.join(', ')}`); days++; }
      }
      if (!lines.length) return toast('No free slots found in the next week', 'err');
      insertAtCursor(`I'm available at these times:\n${lines.join('\n')}\n`);
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  // ---------- AI ----------
  async function aiTransform(label: string, fn: (t: string) => Promise<string>) {
    if (aiOff) return toast(AI_OFF, 'err');
    if (!ready) return toast('Add an AI provider key in Settings → AI', 'err');
    const el = body.current!;
    const hasSel = el.selectionStart !== el.selectionEnd;
    const [s, e] = hasSel ? [el.selectionStart, el.selectionEnd] : [0, d.body.length];
    const target = d.body.slice(s, e);
    if (!target.trim()) return toast('Write something first', 'err');
    setAiBusy(label);
    setToolsOpen(false);
    try {
      const out = await fn(target);
      setUndo(d.body);
      setD((x) => ({ ...x, body: x.body.slice(0, s) + out + x.body.slice(e) }));
    } catch (err) { toast(errMsg(err), 'err'); } finally { setAiBusy(''); }
  }

  async function aiWrite() {
    if (aiOff) return toast(AI_OFF, 'err');
    if (!ready) return toast('Add an AI provider key in Settings → AI', 'err');
    if (!instruction.trim()) return;
    setAiBusy('Writing');
    try {
      const r = await writeEmail(instruction, d.replyContext);
      setUndo(d.body);
      setD((x) => ({ ...x, subject: x.subject || r.subject || '', body: r.body + (account?.signature ? `\n\n${account.signature}` : '') }));
      setWriteOpen(false);
      setInstruction('');
    } catch (e) { toast(errMsg(e), 'err'); } finally { setAiBusy(''); }
  }

  async function runGrammarCheck() {
    setToolsOpen(false);
    setAiBusy('Checking');
    try {
      const res = await checkGrammar(d.body);
      setIssues(res);
      if (!res.length) toast('No spelling or grammar issues found');
    } catch (e) { toast(errMsg(e), 'err'); } finally { setAiBusy(''); }
  }

  function fixIssue(idx: number, rep: string) {
    if (!issues) return;
    const issue = issues[idx];
    const { text, delta } = applyFix(d.body, issue, rep);
    setD((x) => ({ ...x, body: text }));
    setIssues(issues.filter((_, i) => i !== idx).map((i) => (i.offset > issue.offset ? { ...i, offset: i.offset + delta } : i)));
  }

  // ---------- Signatures ----------
  function applySignature(text: string) {
    const known = [account?.signature, ...signatures.map((s) => s.text)].filter(Boolean) as string[];
    let b = d.body;
    for (const k of known) {
      const i = b.lastIndexOf(k);
      if (i >= 0 && i >= b.length - k.length - 2) { b = b.slice(0, i).replace(/\s+$/, ''); break; }
    }
    setD((x) => ({ ...x, body: `${b.replace(/\s+$/, '')}${text ? `\n\n${text}` : ''}` }));
    setSheet('');
  }

  // ---------- Templates ----------
  function applyTemplate(t: Template) {
    insertAtCursor(t.body);
    if (t.subject && !d.subject) setD((x) => ({ ...x, subject: t.subject! }));
    setSheet('');
  }
  async function saveAsTemplate() {
    const el = body.current;
    const text = el && el.selectionStart !== el.selectionEnd ? d.body.slice(el.selectionStart, el.selectionEnd) : d.body;
    if (!text.trim()) return toast('Write the text first', 'err');
    const name = await askText('Template name', { value: d.subject || 'My template', ok: 'Save' });
    if (!name) return;
    const next = [...templates, { id: 't' + Date.now(), name, body: text.trim() }];
    setTemplates(next); saveTemplates(next); toast('Template saved');
  }
  function deleteTemplate(id: string) {
    const next = templates.filter((t) => t.id !== id);
    setTemplates(next); saveTemplates(next);
  }

  // ---------- Attachments ----------
  async function addFiles(list: FileList | null) {
    if (!list) return;
    const added: LocalFile[] = [];
    for (const f of Array.from(list)) {
      if (f.size > 25 * 1024 * 1024) { toast(`${f.name} is larger than 25 MB`, 'err'); continue; }
      added.push({ name: f.name, mime: f.type || 'application/octet-stream', base64: await fileToBase64(f), size: f.size });
    }
    setFiles((x) => [...x, ...added]);
  }

  // ---------- Send / draft ----------
  function buildOutgoing(): OutgoingMessage {
    const html = markdownToHtml(d.body) + (d.quoted || '');
    const text = markdownToText(d.body) + (d.quoted ? `\n\n${new DOMParser().parseFromString(d.quoted, 'text/html').body.textContent ?? ''}` : '');
    return {
      accountId: d.accountId, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html, text,
      inReplyTo: d.inReplyTo, references: d.references,
      attachments: files.map(({ name, mime, base64 }) => ({ name, mime, base64 })),
      forwardOf: d.forwardFrom ? { folder: d.forwardFrom.folder, uid: d.forwardFrom.uid } : undefined,
    };
  }

  function validate(): boolean {
    if (!d.to.trim()) { toast('Add at least one recipient', 'err'); return false; }
    const bad = [d.to, d.cc, d.bcc].join(',').split(/[,;]/).map((x) => x.trim()).filter(Boolean)
      .filter((x) => !/[^\s<@]+@[^\s>@]+\.[^\s>@]+/.test(x));
    if (bad.length) { toast(`Invalid address: ${bad[0]}`, 'err'); return false; }
    if (!d.subject.trim() && !confirm('Send without a subject?')) return false;
    if (getEnterpriseSettings().dlp) {
      const { findings } = dlpScan({ to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, body: d.body, files }, account);
      if (findings.length && !confirm(`Data-loss check found sensitive content:\n\n${findings.map((f) => `• ${f.label} (${f.sample})`).join('\n')}\n\nSend anyway?`)) return false;
    }
    return true;
  }

  function send() {
    if (!validate()) return;
    learnFromAddressList([d.to, d.cc, d.bcc].filter(Boolean).join(','));
    onSend(buildOutgoing(), { ...d, files, restored: true }, {
      followupAt: followupDays ? Date.now() + followupDays * 86_400_000 : undefined,
      archiveOriginal: archiveOriginal && !!d.origin,
    });
    onClose();
  }

  async function schedule(at: number) {
    if (at < Date.now() + 30_000) return toast('Pick a time in the future', 'err');
    if (!validate()) return;
    setSending(true);
    try {
      await Mail.scheduleSend({ message: buildOutgoing(), at });
      learnFromAddressList([d.to, d.cc, d.bcc].filter(Boolean).join(','));
      toast(`Scheduled for ${new Date(at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
      onClose();
    } catch (e) { toast(errMsg(e), 'err'); setSending(false); }
  }

  async function close() {
    const untouched = !d.to && !d.subject && (!d.body.trim() || d.body.trim() === account?.signature?.trim());
    if (untouched) return onClose();
    if (confirm('Save this message as a draft?')) {
      try { await Mail.saveDraft(buildOutgoing()); toast('Draft saved'); } catch (e) { toast(errMsg(e), 'err'); }
    }
    onClose();
  }

  const optionsOn = followupDays > 0 || archiveOriginal;

  return (
    <div className="screen-inner compose">
      <header className="topbar">
        <button className="icon-btn" onClick={close}><Icon name="close" /></button>
        <div className="title">{d.inReplyTo ? 'Reply' : d.forwardFrom ? 'Forward' : 'New message'}</div>
        <button className="icon-btn" onClick={() => fileInput.current?.click()} title="Attach"><Icon name="clip" /></button>
        <button className={`icon-btn ${optionsOn ? 'accent-ink' : ''}`} onClick={() => setSheet('options')} title="Send options"><Icon name="bell" /></button>
        <button className="icon-btn" title="Schedule send" onClick={() => setSheet('schedule')}><Icon name="clock" /></button>
        <button className="btn primary send-btn" disabled={sending} onClick={send}>
          {sending ? <div className="spinner sm light" /> : <><Icon name="send" size={17} /> Send</>}
        </button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
      </header>

      <div className="compose-scroll">
        <div className="field">
          <label>From</label>
          <select value={d.accountId} onChange={set('accountId')}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.label ? `${a.label} — ${a.email}` : a.name ? `${a.name} <${a.email}>` : a.email}</option>)}
          </select>
        </div>
        <div className="field">
          <label>To</label>
          <AddressInput value={d.to} onChange={(v) => setD((x) => ({ ...x, to: v }))} placeholder="name@example.com" autoFocus={!d.to} />
          {!showCc && <button className="link small" onClick={() => setShowCc(true)}>Cc/Bcc</button>}
        </div>
        {showCc && (
          <>
            <div className="field"><label>Cc</label><AddressInput value={d.cc} onChange={(v) => setD((x) => ({ ...x, cc: v }))} /></div>
            <div className="field"><label>Bcc</label><AddressInput value={d.bcc} onChange={(v) => setD((x) => ({ ...x, bcc: v }))} /></div>
          </>
        )}
        <div className="field"><input className="subject-input" placeholder="Subject" value={d.subject} onChange={set('subject')} autoCapitalize="sentences" /></div>

        {optionsOn && (
          <div className="quick-row pad-top">
            {followupDays > 0 && <span className="chip on sm"><Icon name="bell" size={13} /> Remind if no reply in {FOLLOWUP.find((f) => f.days === followupDays)?.label}</span>}
            {archiveOriginal && <span className="chip on sm"><Icon name="archive" size={13} /> Archive original</span>}
          </div>
        )}

        {writeOpen && (
          <div className="ai-write">
            <div className="ai-card-head"><Icon name="sparkle" size={16} /> {d.replyContext ? 'AI reply' : 'AI write'}</div>
            <textarea rows={3} autoFocus value={instruction} onChange={(e) => setInstruction(e.target.value)}
              placeholder={d.replyContext ? 'e.g. Accept the meeting, suggest Tuesday 3pm instead' : 'e.g. Ask my landlord to fix the heater by Friday, polite but firm'} />
            <div className="row-actions">
              <button className="btn ghost" onClick={() => setWriteOpen(false)}>Cancel</button>
              <button className="btn primary" disabled={!!aiBusy} onClick={aiWrite}>{aiBusy === 'Writing' ? 'Writing…' : 'Generate'}</button>
            </div>
          </div>
        )}

        <textarea
          ref={body}
          className="body-input"
          value={d.body}
          onChange={onBodyChange}
          onKeyDown={(e) => { if (e.key === 'Tab' && suggestion) { e.preventDefault(); acceptSuggestion(); } }}
          placeholder="Compose email"
          spellCheck
          autoCorrect="on"
          autoCapitalize="sentences"
        />

        {issues && issues.length > 0 && (
          <div className="issues">
            <div className="ai-card-head"><Icon name="spell" size={16} /> {issues.length} suggestion{issues.length > 1 ? 's' : ''}
              <button className="icon-btn sm" onClick={() => setIssues(null)}><Icon name="close" size={16} /></button>
            </div>
            {issues.map((iss, idx) => (
              <div key={`${iss.offset}-${idx}`} className="issue">
                <div><s>{iss.bad}</s> <span className="muted small">{iss.message}</span></div>
                <div className="issue-fixes">
                  {iss.replacements.map((r) => <button key={r} className="chip on" onClick={() => fixIssue(idx, r)}>{r || '(remove)'}</button>)}
                  <button className="chip" onClick={() => setIssues(issues.filter((_, i) => i !== idx))}>Ignore</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {(files.length > 0 || (d.forwardFrom?.attachments.length ?? 0) > 0) && (
          <div className="attachments">
            {d.forwardFrom?.attachments.map((a) => (
              <div key={`f${a.index}`} className="attachment"><span className="att-icon"><Icon name="file" size={18} /></span><span className="grow ellipsis">{a.name}<small className="muted block">{fmtSize(a.size)}</small></span></div>
            ))}
            {files.map((f, i) => (
              <div key={i} className="attachment">
                <span className="att-icon"><Icon name={f.mime.startsWith('image/') ? 'image' : 'file'} size={18} /></span>
                <span className="grow ellipsis">{f.name}<small className="muted block">{fmtSize(f.size)}</small></span>
                <button className="icon-btn sm" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>
              </div>
            ))}
          </div>
        )}

        {d.quoted && <div className="quoted" dangerouslySetInnerHTML={{ __html: d.quoted.length > 50000 ? `<p>${escapeHtml('(original message included)')}</p>` : d.quoted }} />}
        <div style={{ height: 140 }} />
      </div>

      {/* Bottom bar: formatting + AI, sits above the keyboard */}
      <div className="ai-bar">
        {suggestion && (
          <button className="suggestion" onClick={acceptSuggestion}>
            <Icon name="sparkle" size={15} /> <span className="ellipsis">{suggestion.trim()}</span> <kbd>Tap to add</kbd>
          </button>
        )}
        {aiBusy && <div className="ai-busy"><AiDots /> {aiBusy}…</div>}
        {undo !== null && !aiBusy && (
          <button className="chip" onClick={() => { setD((x) => ({ ...x, body: undo })); setUndo(null); }}>↶ Undo AI</button>
        )}
        <div className="format-bar">
          <button className="fmt" onClick={() => wrap('**')} title="Bold"><Icon name="bold" size={18} /></button>
          <button className="fmt" onClick={() => wrap('_')} title="Italic"><Icon name="italic" size={18} /></button>
          <button className="fmt" onClick={bullet} title="Bullet list"><Icon name="list" size={18} /></button>
          <button className="fmt" onClick={link} title="Link"><Icon name="link" size={18} /></button>
          <span className="fmt-sep" />
          <button className="fmt" onClick={dictate} title="Voice typing"><Icon name="mic" size={18} /></button>
          <button className="fmt" onClick={() => setSheet('templates')} title="Templates"><Icon name="draft" size={18} /></button>
          <button className="fmt" onClick={() => setSheet('signature')} title="Signature"><Icon name="pen" size={18} /></button>
          <button className="fmt" onClick={insertAvailability} title="Insert my availability"><Icon name="calendar" size={18} /></button>
        </div>
        <div className="ai-tools">
          {!aiOff && (
            <>
              <button className="chip ai" onClick={() => setWriteOpen((w) => !w)}><Icon name="sparkle" size={14} /> {d.replyContext ? 'AI reply' : 'AI write'}</button>
              <button className="chip ai" onClick={() => aiTransform('Fixing grammar', fixGrammar)}><Icon name="check" size={14} /> Fix grammar</button>
            </>
          )}
          <button className="chip" onClick={runGrammarCheck}><Icon name="spell" size={14} /> Spell check</button>
          {aiOff
            ? <button className="chip" onClick={() => toast(AI_OFF)}>AI off for this account</button>
            : <button className="chip" onClick={() => setToolsOpen((t) => !t)}>More ▾</button>}
        </div>
        {toolsOpen && (
          <div className="ai-tools wrap">
            <button className="chip" onClick={() => aiTransform('Improving', (t) => rewrite(t, 'Improve the clarity and flow of this email.'))}>Improve</button>
            <button className="chip" onClick={() => aiTransform('Shortening', (t) => rewrite(t, 'Make this more concise.'))}>Shorter</button>
            <button className="chip" onClick={() => aiTransform('Expanding', (t) => rewrite(t, 'Expand this with a bit more detail, keeping the same intent.'))}>Longer</button>
            <button className="chip" onClick={() => aiTransform('Formalising', (t) => rewrite(t, 'Make the tone more formal and professional.'))}>Formal</button>
            <button className="chip" onClick={() => aiTransform('Friendlier', (t) => rewrite(t, 'Make the tone warmer and more friendly.'))}>Friendly</button>
            <button className="chip" onClick={() => aiTransform('Translating', (t) => rewrite(t, 'Translate to clear, professional English. The input may be Urdu, Roman Urdu or another language.'))}>→ English</button>
            <button className="chip" onClick={async () => { const l = await askText('Translate to', { value: 'Urdu' }); if (l) aiTransform('Translating', (t) => rewrite(t, `Translate to ${l}.`)); }}>Translate…</button>
          </div>
        )}
      </div>

      {sheet === 'schedule' && <TimeSheet title="Schedule send" onClose={() => setSheet('')} onPick={(at) => { setSheet(''); schedule(at); }}
        extra={<p className="muted small pad-s">{device === 'phone' ? 'Sent from your phone at that time, even if the app is closed.' : 'Sent from this computer at that time. Keep Dexter Mail running (it stays in the tray).'}</p>} />}

      {sheet === 'options' && (
        <Sheet title="Send options" onClose={() => setSheet('')}>
          <div className="pad-s">
            <label className="lbl">Remind me if nobody replies within</label>
            <div className="chips flat">
              {FOLLOWUP.map((f) => <button key={f.days} className={`chip ${followupDays === f.days ? 'on' : ''}`} onClick={() => setFollowupDays(f.days)}>{f.label}</button>)}
            </div>
            {d.origin && <Toggle label="Archive the original after sending" hint="Send & archive in one step" checked={archiveOriginal} onChange={setArchiveOriginal} />}
            <button className="btn primary block" onClick={() => setSheet('')}>Done</button>
          </div>
        </Sheet>
      )}

      {sheet === 'signature' && (
        <Sheet title="Signature" onClose={() => setSheet('')}>
          {account?.signature && (
            <button className="nav-item" onClick={() => applySignature(account.signature!)}><Icon name="user" size={18} /> <span className="grow ellipsis">Account default<small className="muted block">{account.signature.split('\n')[0]}</small></span></button>
          )}
          {signatures.map((s) => (
            <button key={s.id} className="nav-item" onClick={() => applySignature(s.text)}><Icon name="pen" size={18} /> <span className="grow ellipsis">{s.name}<small className="muted block">{s.text.split('\n')[0]}</small></span></button>
          ))}
          <button className="nav-item" onClick={() => applySignature('')}><Icon name="close" size={18} /> No signature</button>
          <p className="muted small pad-s">Manage signatures in Settings → Writing.</p>
        </Sheet>
      )}

      {sheet === 'templates' && (
        <Sheet title="Templates" onClose={() => setSheet('')}>
          {templates.map((t) => (
            <div key={t.id} className="tpl-row">
              <button className="grow tpl-main" onClick={() => applyTemplate(t)}>
                <b>{t.name}</b>
                <div className="muted small ellipsis">{t.body}</div>
              </button>
              <button className="icon-btn sm danger" onClick={() => deleteTemplate(t.id)}><Icon name="trash" size={16} /></button>
            </div>
          ))}
          {templates.length === 0 && <p className="muted pad-s">No templates yet.</p>}
          <button className="nav-item" onClick={saveAsTemplate}><Icon name="plus" size={18} /> Save current text (or selection) as template</button>
        </Sheet>
      )}
    </div>
  );
}

/** Address field with suggestions from people you've emailed. */
function AddressInput({ value, onChange, placeholder, autoFocus }: { value: string; onChange(v: string): void; placeholder?: string; autoFocus?: boolean }) {
  const [focus, setFocus] = useState(false);
  const token = value.split(/[,;]/).pop()!.trim();
  const list = focus && token.length >= 1 ? suggestContacts(token) : [];
  function pick(c: { name?: string; email: string }) {
    const parts = value.split(/[,;]/).slice(0, -1).map((x) => x.trim()).filter(Boolean);
    parts.push(c.name ? `${c.name.replace(/[",]/g, '')} <${c.email}>` : c.email);
    onChange(parts.join(', ') + ', ');
  }
  return (
    <div className="addr-wrap">
      <input inputMode="email" autoCapitalize="off" autoComplete="off" value={value} placeholder={placeholder} autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)} onFocus={() => setFocus(true)} onBlur={() => setTimeout(() => setFocus(false), 150)} />
      {list.length > 0 && (
        <div className="addr-suggest">
          {list.map((c) => (
            <button key={c.email} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
              <b className="ellipsis">{c.name || c.email}</b>
              {c.name && <span className="muted small ellipsis">{c.email}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
