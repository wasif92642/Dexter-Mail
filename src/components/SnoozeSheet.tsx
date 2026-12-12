import { useState } from 'react';
import { Icon } from './Icons';
import { Sheet, fmtWhen, timePresets } from './ui';

/** Picks a future time: used for snooze, reminders and follow-ups. */
export function TimeSheet({ title, onPick, onClose, extra }: { title: string; onPick(at: number): void; onClose(): void; extra?: React.ReactNode }) {
  const [custom, setCustom] = useState('');
  return (
    <Sheet title={title} onClose={onClose}>
      {timePresets().map((p) => (
        <button key={p.label} className="nav-item" onClick={() => onPick(p.at)}>
          <Icon name={p.icon} size={19} /> <span className="grow">{p.label}</span>
          <span className="muted small">{fmtWhen(p.at)}</span>
        </button>
      ))}
      <div className="pad-s">
        <label className="lbl">Pick date & time</label>
        <div className="row-inline">
          <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <button className="btn primary" disabled={!custom} onClick={() => {
            const t = new Date(custom).getTime();
            if (t > Date.now()) onPick(t);
          }}>Set</button>
        </div>
      </div>
      {extra}
    </Sheet>
  );
}
