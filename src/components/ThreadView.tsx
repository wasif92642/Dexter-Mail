import { useState } from 'react';
import { Mail, fmtAddr } from '../lib/mail';
import type { Item, Toast } from '../App';
import { avatarColor, errMsg, fmtDate, htmlToText, initials } from '../lib/util';
import { summarizeThread } from '../ai/ai';
import { Icon } from './Icons';
import { AiDots, Header } from './ui';

export function ThreadView({ items, onBack, onOpen, toast }: { items: Item[]; onBack(): void; onOpen(i: Item): void; toast: Toast }) {
  const [summary, setSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sorted = [...items].sort((a, b) => a.date - b.date);

  async function summarize() {
    setBusy(true);
    setSummary('');
    try {
      const bodies = [];
      for (const m of sorted.slice(-10)) {
        const b = await Mail.getMessage({ accountId: m.accountId, folder: m.folder, uid: m.uid });
        bodies.push({ from: fmtAddr(b.from[0]), date: new Date(b.date).toLocaleString(), text: b.text || htmlToText(b.html || '') });
      }
      setSummary(await summarizeThread(bodies));
    } catch (e) { toast(errMsg(e), 'err'); setSummary(null); } finally { setBusy(false); }
  }

  return (
    <div className="screen-inner">
      <Header title={items[0].subject || '(no subject)'} sub={`${items.length} messages in this conversation`} onBack={onBack}>
        <button className="icon-btn" onClick={summarize} title="Summarize"><Icon name="sparkle" /></button>
      </Header>
      <div className="scroll">
        {summary !== null && (
          <div className="ai-card">
            <div className="ai-card-head"><Icon name="sparkle" size={16} /> Conversation summary
              <button className="icon-btn sm" onClick={() => setSummary(null)}><Icon name="close" size={16} /></button>
            </div>
            {busy ? <AiDots /> : <div className="ai-text">{summary}</div>}
          </div>
        )}
        <div className="timeline">
          {sorted.map((m) => (
            <button key={m.uid} className={`thread-msg ${m.seen ? '' : 'unread'}`} onClick={() => onOpen(m)}>
              <div className="avatar sm" style={{ background: avatarColor(m.from[0]?.email || '') }}>{initials(m.from[0])}</div>
              <div className="grow">
                <div className="row-top"><b className="ellipsis">{fmtAddr(m.from[0])}</b><span className="date">{fmtDate(m.date)}</span></div>
                <div className="muted small ellipsis">{m.preview || m.subject}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
