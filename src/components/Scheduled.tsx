import { useEffect, useState } from 'react';
import { Mail, accountLabel, type Account, type OutgoingMessage, type ScheduledMail } from '../lib/mail';
import type { Toast } from '../App';
import { errMsg } from '../lib/util';
import { Icon } from './Icons';

interface Props { accounts: Account[]; onBack(): void; onEdit(m: OutgoingMessage): void; toast: Toast }

export function Scheduled({ accounts, onBack, onEdit, toast }: Props) {
  const [items, setItems] = useState<ScheduledMail[] | null>(null);
  const load = () => Mail.listScheduled().then((r) => setItems(r.items.sort((a, b) => a.at - b.at))).catch((e) => { toast(errMsg(e), 'err'); setItems([]); });
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function cancel(id: string, edit: boolean) {
    try {
      const { message } = await Mail.cancelScheduled({ id });
      if (edit && message) onEdit(message);
      else { toast('Scheduled email cancelled'); load(); }
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  return (
    <div className="screen-inner">
      <header className="topbar">
        <button className="icon-btn" onClick={onBack}><Icon name="back" /></button>
        <div className="title">Scheduled<small>Emails waiting to be sent</small></div>
      </header>
      <div className="scroll pad-x">
        {items === null && <div className="center pad"><div className="spinner" /></div>}
        {items?.length === 0 && <div className="empty"><div className="empty-icon"><Icon name="clock" size={34} /></div><b>No scheduled emails</b><p>In Compose, tap the clock to send later.</p></div>}
        {items?.map((m) => (
          <div key={m.id} className="card pad-card mb">
            <div className="row-top">
              <b className="ellipsis">{m.subject || '(no subject)'}</b>
              <span className="date">{new Date(m.at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
            </div>
            <div className="muted small ellipsis">To {m.to} · from {accountLabel(accounts.find((a) => a.id === m.accountId))}</div>
            <div className="row-actions">
              <button className="btn" onClick={() => cancel(m.id, true)}><Icon name="pen" size={16} /> Edit</button>
              <button className="btn" onClick={() => cancel(m.id, false)}><Icon name="close" size={16} /> Cancel</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
