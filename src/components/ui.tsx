import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icons';

export function Header({ title, sub, onBack, children, onClose }: { title: ReactNode; sub?: ReactNode; onBack?(): void; onClose?(): void; children?: ReactNode }) {
  return (
    <header className="topbar">
      {onBack && <button className="icon-btn" onClick={onBack} aria-label="Back"><Icon name="back" /></button>}
      {onClose && <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>}
      <div className="title">{title}{sub && <small>{sub}</small>}</div>
      {children}
    </header>
  );
}

export function Sheet({ title, onClose, children }: { title?: ReactNode; onClose(): void; children: ReactNode }) {
  return (
    <div className="sheet-wrap" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        {title && <h3>{title}</h3>}
        {children}
      </div>
    </div>
  );
}

export function Empty({ icon, title, text, children }: { icon: IconName; title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon"><Icon name={icon} size={34} /></div>
      <b>{title}</b>
      {text && <p>{text}</p>}
      {children}
    </div>
  );
}

export function Section({ title, icon, children, action }: { title: string; icon?: IconName; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="section-block">
      <div className="section-head">{icon && <Icon name={icon} size={16} />}<span className="grow">{title}</span>{action}</div>
      <div className="card">{children}</div>
    </section>
  );
}

export function Toggle({ label, hint, checked, onChange, disabled }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange(v: boolean): void; disabled?: boolean }) {
  return (
    <label className={`toggle-row ${disabled ? 'disabled' : ''}`}>
      <span className="grow">{label}{hint && <small className="muted block">{hint}</small>}</span>
      <input type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Spinner({ small }: { small?: boolean }) {
  return <div className={`spinner ${small ? 'sm' : ''}`} />;
}

export function AiDots() {
  return <div className="dots"><span /><span /><span /></div>;
}

/** Quick time presets used by snooze, reminders and follow-ups. */
export function timePresets(): { label: string; at: number; icon: IconName }[] {
  const now = new Date();
  const at = (days: number, h: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime(); };
  const out: { label: string; at: number; icon: IconName }[] = [{ label: 'Later today', at: Date.now() + 3 * 3_600_000, icon: 'clock' }];
  if (now.getHours() < 17) out.push({ label: 'This evening', at: at(0, 18), icon: 'moon' });
  out.push({ label: 'Tomorrow', at: at(1, 8), icon: 'sun' });
  if (now.getDay() >= 1 && now.getDay() <= 4) out.push({ label: 'This weekend', at: at(6 - now.getDay(), 9), icon: 'calendar' });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  out.push({ label: 'Next week', at: at(toMonday, 8), icon: 'calendar' });
  return out;
}

export function fmtWhen(ms: number) {
  return new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
