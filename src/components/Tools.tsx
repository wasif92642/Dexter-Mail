import { useEffect, useMemo, useState } from 'react';
import { Mail, accountLabel, fmtAddr, type Account, type AttachmentItem, type SnoozeRec } from '../lib/mail';
import type { Item, Toast } from '../App';
import { avatarColor, errMsg, fmtDate, fmtSize, htmlToText, initials } from '../lib/util';
import { AI_OFF, aiAllows, aiReady, answerFromEmails, loadAiConfig, searchPlan, summarizeDocument } from '../ai/ai';
import { useAiConfig } from '../ai/useAiConfig';
import { unsubscribe } from '../lib/smart';
import { Icon } from './Icons';
import { AiDots, Empty, Header, fmtWhen } from './ui';

// ======================= Snoozed =======================

export function Snoozed({ accounts, onBack, toast }: { accounts: Account[]; onBack(): void; toast: Toast }) {
  const [items, setItems] = useState<SnoozeRec[] | null>(null);
  const load = () => Mail.listSnoozed().then((r) => setItems(r.items.sort((a, b) => a.until - b.until))).catch((e) => { toast(errMsg(e), 'err'); setItems([]); });
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  return (
    <div className="screen-inner">
      <Header title="Snoozed" sub="Emails come back to your inbox at the set time" onBack={onBack} />
      <div className="scroll">
        {items === null && <div className="center pad"><div className="spinner" /></div>}
        {items?.length === 0 && <Empty icon="snooze" title="Nothing snoozed" text="Swipe or open an email and tap the snooze icon to hide it until later." />}
        {!!items?.length && (
          <div className="card list-card m16">
            {items.map((s) => (
              <div key={s.id} className="mini-mail">
                <span className="avatar sm" style={{ background: avatarColor(s.from[0]?.email || '') }}>{initials(s.from[0])}</span>
                <span className="grow ellipsis"><b>{s.subject || '(no subject)'}</b>
                  <small className="muted block ellipsis">{fmtAddr(s.from[0])} · {accountLabel(accounts.find((a) => a.id === s.accountId))}</small>
                  <small className="accent-ink block"><Icon name="snooze" size={12} /> {fmtWhen(s.until)}</small>
                </span>
                <button className="btn sm" onClick={() => Mail.unsnooze({ id: s.id }).then(() => { toast('Moved back to Inbox'); load(); }).catch((e) => toast(errMsg(e), 'err'))}>Unsnooze</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ======================= Attachments hub =======================

type FileKind = 'all' | 'pdf' | 'image' | 'doc' | 'other';
const kindOf = (m: string, n: string): FileKind =>
  m.includes('pdf') ? 'pdf' : m.startsWith('image/') ? 'image'
    : /word|excel|sheet|powerpoint|presentation|officedocument|msword|text\/|csv/.test(m) || /\.(docx?|xlsx?|pptx?|txt|csv)$/i.test(n) ? 'doc' : 'other';

export function AttachmentsHub({ accounts, onBack, onOpenMail, toast }: { accounts: Account[]; onBack(): void; onOpenMail(i: Item): void; toast: Toast }) {
  const [items, setItems] = useState<(AttachmentItem & { accountId: string })[] | null>(null);
  const [kind, setKind] = useState<FileKind>('all');
  const [q, setQ] = useState('');
  const [summary, setSummary] = useState<{ name: string; text: string; busy: boolean } | null>(null);
  const aiCfg = useAiConfig();

  useEffect(() => {
    Promise.all(accounts.map((a) => Mail.listAttachments({ accountId: a.id, folder: 'INBOX', limit: 250 })
      .then((r) => r.items.map((x) => ({ ...x, accountId: a.id })))
      .catch(() => [])))
      .then((all) => setItems(all.flat().sort((a, b) => b.date - a.date)));
  }, [accounts]);

  const shown = (items || []).filter((x) => (kind === 'all' || kindOf(x.mime, x.name) === kind)
    && (!q || `${x.name} ${x.subject} ${fmtAddr(x.from[0])}`.toLowerCase().includes(q.toLowerCase())));

  async function summarize(x: AttachmentItem & { accountId: string }) {
    const cfg = await loadAiConfig();
    if (!aiAllows(cfg, x.accountId)) return toast(AI_OFF, 'err');
    if (!aiReady(cfg)) return toast('Add an AI key in Settings → AI', 'err');
    setSummary({ name: x.name, text: '', busy: true });
    try {
      const d = await Mail.getAttachmentData({ accountId: x.accountId, folder: x.folder, uid: x.uid, index: x.index });
      if (!d.text && !/pdf|image\//.test(d.mime)) throw new Error('This file type can’t be summarized yet');
      const s = await summarizeDocument(d.text ? null : { mime: d.mime, base64: d.base64 || '', name: d.name }, d.text ?? null, d.name);
      setSummary({ name: x.name, text: s, busy: false });
    } catch (e) { setSummary({ name: x.name, text: errMsg(e), busy: false }); }
  }

  return (
    <div className="screen-inner">
      <Header title="Files" sub="Attachments from your recent mail" onBack={onBack} />
      <div className="pad-x"><div className="search-pill flat"><Icon name="search" size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files" /></div></div>
      <div className="chips">
        {(['all', 'pdf', 'image', 'doc', 'other'] as FileKind[]).map((k) => (
          <button key={k} className={`chip ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>{k === 'all' ? 'All' : k === 'pdf' ? 'PDF' : k === 'image' ? 'Images' : k === 'doc' ? 'Documents' : 'Other'}</button>
        ))}
      </div>
      <div className="scroll">
        {summary && (
          <div className="ai-card">
            <div className="ai-card-head"><Icon name="sparkle" size={16} /> {summary.name}<button className="icon-btn sm" onClick={() => setSummary(null)}><Icon name="close" size={16} /></button></div>
            {summary.busy ? <AiDots /> : <div className="ai-text">{summary.text}</div>}
          </div>
        )}
        {items === null && <div className="center pad"><div className="spinner" /><p className="muted small">Scanning recent messages…</p></div>}
        {items && shown.length === 0 && <Empty icon="clip" title="No files found" />}
        <div className="file-grid">
          {shown.slice(0, 200).map((x) => (
            <div key={`${x.accountId}${x.uid}-${x.index}`} className="file-card">
              <button className="file-main" onClick={() => Mail.openAttachment({ accountId: x.accountId, folder: x.folder, uid: x.uid, index: x.index }).catch((e) => toast(errMsg(e), 'err'))}>
                <span className={`file-icon k-${kindOf(x.mime, x.name)}`}><Icon name={kindOf(x.mime, x.name) === 'image' ? 'image' : 'file'} size={22} /></span>
                <b className="ellipsis">{x.name}</b>
                <small className="muted ellipsis">{fmtSize(x.size)} · {fmtDate(x.date)}</small>
                <small className="muted ellipsis">{fmtAddr(x.from[0])}</small>
              </button>
              <div className="file-actions">
                <button className="icon-btn sm" title="Open email" onClick={() => onOpenMail({ accountId: x.accountId, folder: x.folder, uid: x.uid, subject: x.subject, from: x.from, to: [], cc: [], date: x.date, seen: true, flagged: false, answered: false, hasAttachments: true })}><Icon name="mail" size={16} /></button>
                {aiAllows(aiCfg, x.accountId) && <button className="icon-btn sm ai-ink" title="AI summary" onClick={() => summarize(x)}><Icon name="sparkle" size={16} /></button>}
              </div>
            </div>
          ))}
        </div>
        <div style={{ height: 60 }} />
      </div>
    </div>
  );
}

// ======================= Bulk cleanup =======================

interface SenderGroup { key: string; accountId: string; email: string; name: string; count: number; unread: number; bulk: boolean; latest: Item }

export function Cleanup({ accounts, onBack, toast }: { accounts: Account[]; onBack(): void; toast: Toast }) {
  const [groups, setGroups] = useState<SenderGroup[] | null>(null);
  const [busy, setBusy] = useState('');

  async function scan() {
    setGroups(null);
    const all = await Promise.all(accounts.map(async (a) => {
      try {
        const { messages } = await Mail.listMessages({ accountId: a.id, folder: 'INBOX', offset: 0, limit: 500 });
        return messages.map((m) => ({ ...m, accountId: a.id, folder: 'INBOX' }));
      } catch { return []; }
    }));
    const map = new Map<string, SenderGroup>();
    for (const m of all.flat()) {
      const email = (m.from[0]?.email || '').toLowerCase();
      if (!email) continue;
      const key = `${m.accountId}|${email}`;
      const g = map.get(key) || { key, accountId: m.accountId, email, name: fmtAddr(m.from[0]), count: 0, unread: 0, bulk: false, latest: m };
      g.count++; if (!m.seen) g.unread++; if (m.bulk) g.bulk = true;
      if (m.date > g.latest.date) g.latest = m;
      map.set(key, g);
    }
    setGroups([...map.values()].filter((g) => g.count >= 3).sort((a, b) => b.count - a.count).slice(0, 60));
  }
  useEffect(() => { scan(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function deleteAll(g: SenderGroup) {
    if (!confirm(`Delete all ${g.count}+ emails from ${g.name} (${g.email})?`)) return;
    setBusy(g.key);
    try {
      const { count } = await Mail.deleteFromSender({ accountId: g.accountId, folder: 'INBOX', email: g.email });
      toast(`Deleted ${count} emails`);
      setGroups((l) => l?.filter((x) => x.key !== g.key) ?? null);
    } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(''); }
  }

  async function unsub(g: SenderGroup) {
    setBusy(g.key);
    try {
      const msg = await Mail.getMessage({ accountId: g.accountId, folder: 'INBOX', uid: g.latest.uid });
      toast(await unsubscribe(msg, g.accountId));
    } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(''); }
  }

  return (
    <div className="screen-inner">
      <Header title="Clean up inbox" sub="Senders with the most email (last 500 per account)" onBack={onBack}>
        <button className="icon-btn" onClick={scan}><Icon name="refresh" /></button>
      </Header>
      <div className="scroll">
        {groups === null && <div className="center pad"><div className="spinner" /><p className="muted small">Analysing your inbox…</p></div>}
        {groups?.length === 0 && <Empty icon="broom" title="Nothing to clean" text="No sender has 3 or more emails." />}
        {!!groups?.length && (
          <div className="card list-card m16">
            {groups.map((g) => (
              <div key={g.key} className="clean-row">
                <span className="avatar sm" style={{ background: avatarColor(g.email) }}>{initials({ name: g.name, email: g.email })}</span>
                <div className="grow ellipsis">
                  <b>{g.name}</b>
                  <small className="muted block ellipsis">{g.email}{accounts.length > 1 ? ` · ${accountLabel(accounts.find((a) => a.id === g.accountId))}` : ''}</small>
                  <small className="block"><b>{g.count}</b> emails{g.unread ? ` · ${g.unread} unread` : ''}{g.bulk ? ' · newsletter' : ''}</small>
                </div>
                <div className="clean-actions">
                  {g.bulk && <button className="btn sm" disabled={busy === g.key} onClick={() => unsub(g)}>Unsubscribe</button>}
                  <button className="btn sm danger-btn" disabled={busy === g.key} onClick={() => deleteAll(g)}><Icon name="trash" size={14} /> All</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ======================= Ask your inbox =======================

export function AskInbox({ accounts, onBack, onOpenMail, toast, initial }: { accounts: Account[]; onBack(): void; onOpenMail(i: Item): void; toast: Toast; initial?: string }) {
  const [q, setQ] = useState(initial || '');
  const [answer, setAnswer] = useState('');
  const [sources, setSources] = useState<Item[]>([]);
  const [step, setStep] = useState('');
  const aiCfg = useAiConfig();
  const searched = accounts.filter((a) => aiAllows(aiCfg, a.id));
  const examples = useMemo(() => ['When is my next meeting with the client?', 'Find the latest invoice I received', 'What did the bank say about my account?', 'Which emails need a decision from me this week?'], []);

  async function ask(question = q) {
    if (!question.trim()) return;
    const cfg = await loadAiConfig();
    if (!aiReady(cfg)) return toast('Add an AI key in Settings → AI', 'err');
    const use = accounts.filter((a) => aiAllows(cfg, a.id));
    if (!use.length) return toast('AI is off for every account. Turn one on in Settings → AI assistant.', 'err');
    setAnswer(''); setSources([]);
    try {
      setStep('Planning search…');
      const terms = await searchPlan(question);
      setStep(`Searching for ${terms.map((t) => `“${t}”`).join(', ')}…`);
      const found = new Map<string, Item>();
      for (const t of terms) {
        await Promise.all(use.map(async (a) => {
          try {
            const { messages } = await Mail.search({ accountId: a.id, folder: 'INBOX', query: t, limit: 15 });
            messages.forEach((m) => found.set(`${a.id}:${m.uid}`, { ...m, accountId: a.id, folder: 'INBOX' }));
          } catch { /* ignore */ }
        }));
        if (found.size >= 8) break;
      }
      const top = [...found.values()].sort((a, b) => b.date - a.date).slice(0, 6);
      if (!top.length) { setAnswer('I couldn’t find any emails matching that. Try rephrasing or using a name/company.'); setStep(''); return; }
      setStep(`Reading ${top.length} emails…`);
      const bodies = await Promise.all(top.map(async (m, i) => {
        try {
          const b = await Mail.getMessage({ accountId: m.accountId, folder: m.folder, uid: m.uid, peek: true });
          return { n: i + 1, from: fmtAddr(b.from[0]), date: new Date(b.date).toLocaleDateString(), subject: b.subject, body: b.text || htmlToText(b.html || '') };
        } catch { return { n: i + 1, from: fmtAddr(m.from[0]), date: new Date(m.date).toLocaleDateString(), subject: m.subject, body: m.preview || '' }; }
      }));
      setSources(top);
      setStep('Thinking…');
      setAnswer(await answerFromEmails(question, bodies));
    } catch (e) { toast(errMsg(e), 'err'); } finally { setStep(''); }
  }

  // A question handed over from the Today screen is asked straight away.
  useEffect(() => { if (initial) ask(initial); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  return (
    <div className="screen-inner">
      <Header title="Ask your inbox" sub={searched.length < accounts.length ? `Searches only: ${searched.map(accountLabel).join(', ') || 'no accounts'}` : 'AI answers from your own emails'} onBack={onBack} />
      <div className="scroll">
        <div className="card pad-card m16">
          <textarea rows={2} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask anything about your email…" autoFocus />
          <button className="btn primary block" disabled={!!step || !q.trim()} onClick={() => ask()}><Icon name="sparkle" size={17} /> Ask</button>
          {!answer && !step && (
            <div className="chips flat">
              {examples.map((x) => <button key={x} className="chip sm" onClick={() => { setQ(x); ask(x); }}>{x}</button>)}
            </div>
          )}
        </div>
        {step && <div className="ai-card"><div className="ai-busy"><AiDots /> {step}</div></div>}
        {answer && <div className="ai-card"><div className="ai-card-head"><Icon name="sparkle" size={16} /> Answer</div><div className="ai-text">{answer}</div></div>}
        {sources.length > 0 && (
          <div className="group">
            <div className="group-title">Sources</div>
            <div className="card list-card">
              {sources.map((m, i) => (
                <button key={`${m.accountId}${m.uid}`} className="mini-mail" onClick={() => onOpenMail(m)}>
                  <span className="src-n">{i + 1}</span>
                  <span className="grow ellipsis"><b>{m.subject || '(no subject)'}</b><small className="muted block ellipsis">{fmtAddr(m.from[0])} · {fmtDate(m.date)}</small></span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
