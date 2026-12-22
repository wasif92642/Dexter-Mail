// Reading-pane extras: phishing warning, priority & SLA, and the team panel (assign, status, internal notes).
import { useEffect, useState } from 'react';
import type { Account, MessageBody } from '../lib/mail';
import type { Item, Toast } from '../App';
import { fmtDate, initials } from '../lib/util';
import {
  LEVEL_META, analyzeSender, assign, fmtWait, getAssignment, getEnterpriseSettings, getTeam, itemKey, onEnterpriseChanged, scorePriority, slaFor,
  type Status,
} from '../lib/enterprise';
import { Icon } from './Icons';

export function SecurityBanner({ msg, account, onJunk }: { msg: MessageBody; account?: Account; onJunk(): void }) {
  const st = getEnterpriseSettings();
  const risk = analyzeSender(msg, account);
  const [open, setOpen] = useState(risk.level === 'high');
  if (!st.phishing || risk.level === 'low') return null;
  return (
    <div className={`risk-banner ${risk.level}`}>
      <div className="row-inline">
        <Icon name="shield" size={18} />
        <b className="grow">{risk.level === 'high' ? 'This looks like phishing' : 'Be careful with this email'}</b>
        <button className="link small" onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Why?'}</button>
      </div>
      {open && <ul>{risk.signals.map((s) => <li key={s}>{s}</li>)}</ul>}
      {open && (
        <div className="row-actions start">
          <button className="btn sm danger-btn" onClick={onJunk}><Icon name="junk" size={14} /> Report & move to Junk</button>
        </div>
      )}
    </div>
  );
}

export function PriorityStrip({ msg, account }: { msg: MessageBody; account?: Account }) {
  const p = scorePriority(msg, account);
  const s = slaFor(msg, account);
  const ext = getEnterpriseSettings().externalTag && analyzeSender(msg, account).external;
  if (p.level === 'normal' && !s && !ext) return null;
  return (
    <div className="quick-row">
      {p.level !== 'normal' && (
        <span className="prio-pill lg" style={{ '--c': LEVEL_META[p.level].color } as React.CSSProperties} title={p.reasons.join(' · ')}>
          <Icon name="star" size={12} /> {LEVEL_META[p.level].label} priority{p.reasons[0] ? ` · ${p.reasons[0]}` : ''}
        </span>
      )}
      {s && <span className={`sla-pill lg ${s.state}`}><Icon name="clock" size={12} /> {s.state === 'overdue' ? 'Reply overdue' : s.state === 'due' ? 'Reply due soon' : 'Awaiting your reply'} · waiting {fmtWait(s.waitingHours)}</span>}
      {ext && <span className="ext-pill">EXTERNAL</span>}
    </div>
  );
}

const STATUS: { id: Status; label: string }[] = [{ id: 'open', label: 'Open' }, { id: 'pending', label: 'Waiting' }, { id: 'done', label: 'Done' }];

export function TeamPanel({ item, msg, toast }: { item: Item; msg: MessageBody; toast: Toast }) {
  const key = itemKey(msg, item.accountId);
  const [a, setA] = useState(() => getAssignment(key));
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(() => !!getAssignment(key));
  useEffect(() => onEnterpriseChanged(() => setA(getAssignment(key))), [key]);
  const team = getTeam();
  const full: Item = { ...item, ...msg, accountId: item.accountId, folder: item.folder };

  return (
    <div className="team-panel">
      <button className="team-head" onClick={() => setOpen((o) => !o)}>
        <Icon name="users" size={16} />
        <span className="grow">{a ? <>Assigned to <b>{team.find((t) => t.id === a.assignee)?.name || a.assignee}</b> · {STATUS.find((s) => s.id === a.status)?.label}</> : 'Team: assign, track status, add internal notes'}</span>
        <span className={`chev ${open ? 'down' : ''}`}>›</span>
      </button>
      {open && (
        <div className="team-body">
          <div className="team-people">
            {team.map((t) => (
              <button key={t.id} className={`person ${a?.assignee === t.id ? 'on' : ''}`} title={t.role}
                onClick={() => { setA(assign(full, { assignee: a?.assignee === t.id ? '' : t.id })); toast(a?.assignee === t.id ? 'Unassigned' : `Assigned to ${t.name}`); }}>
                <span className="avatar sm" style={{ background: t.color }}>{initials({ name: t.name, email: '' })}</span>
                <span className="ellipsis">{t.name}</span>
              </button>
            ))}
          </div>
          {a && (
            <>
              <div className="segmented sm">
                {STATUS.map((s) => <button key={s.id} className={a.status === s.id ? 'on' : ''} onClick={() => setA(assign(full, { status: s.id }))}>{s.label}</button>)}
              </div>
              {a.notes.map((n, i) => (
                <div key={i} className="note"><Icon name="chat" size={14} /> <span className="grow">{n.text}</span><small className="muted">{fmtDate(n.at)}</small></div>
              ))}
              <form className="note-add" onSubmit={(e) => { e.preventDefault(); if (!note.trim()) return; setA(assign(full, { note: note.trim() })); setNote(''); }}>
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Internal note (never sent to the customer)" />
                <button className="btn sm" type="submit">Add</button>
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}
