import { useEffect, useState } from 'react';
import { Mail, accountLabel, fmtAddr, type Account, type AgendaEvent } from '../lib/mail';
import type { Item, Toast } from '../App';
import { avatarColor, errMsg, fmtDate, initials } from '../lib/util';
import { AI_OFF, aiAllows, aiReady, loadAiConfig } from '../ai/ai';
import { useAiConfig } from '../ai/useAiConfig';
import { draftReply, fetchInbox, getAutomations, hasDraft, runAutomations, saveAutomations, type Automations } from '../lib/automations';
import { needsReply } from '../lib/smart';
import { fmtDue, loadTasks, type Task } from '../lib/tasks';
import { Icon } from './Icons';
import { AiDots, Toggle } from './ui';
import { AiCommand } from './AiCommand';
import { DailyPlan } from './DailyPlan';
import type { Draft } from './Compose';

interface Props {
  accounts: Account[];
  onOpen(i: Item): void;
  onGo(tab: 'mail' | 'tasks' | 'calendar'): void;
  onScreen(s: 'snoozed' | 'scheduled' | 'attachments' | 'cleanup' | 'ask'): void;
  toast: Toast;
  onMenu?(): void;
  onCompose(d: Partial<Draft>): void;
  onAsk(q: string): void;
}

export function Briefing({ accounts, onOpen, onGo, onScreen, toast, onMenu, onCompose, onAsk }: Props) {
  const [mail, setMail] = useState<Item[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [events, setEvents] = useState<AgendaEvent[]>([]);
  const [auto, setAuto] = useState<Automations>(getAutomations);
  const [running, setRunning] = useState(false);
  const [drafting, setDrafting] = useState('');
  const aiCfg = useAiConfig();
  const aiAccounts = accounts.filter((a) => aiAllows(aiCfg, a.id));

  async function load() {
    setMail(await fetchInbox(accounts));
    setTasks((await loadTasks(true)).filter((t) => !t.done));
    const s = new Date(); s.setHours(0, 0, 0, 0);
    const e = new Date(s); e.setDate(e.getDate() + 1);
    Mail.getAgenda({ from: Date.now(), to: e.getTime(), ask: false }).then((r) => setEvents(r.events)).catch(() => {});
  }
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const acc = (id: string) => accounts.find((a) => a.id === id);
  const unread = (mail || []).filter((m) => !m.seen);
  const recentUnread = unread.filter((m) => Date.now() - m.date < 36 * 3_600_000);
  const reply = (mail || []).filter((m) => needsReply(m, acc(m.accountId))).slice(0, 8);
  const endToday = new Date(); endToday.setHours(23, 59, 59);
  const dueToday = tasks.filter((t) => t.due && t.due <= endToday.getTime());
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  async function toggleAuto(patch: Partial<Automations>) {
    if (Object.values(patch).some(Boolean) && !aiReady(await loadAiConfig())) return toast('Add an AI key in Settings → AI', 'err');
    const next = { ...auto, ...patch };
    setAuto(next);
    saveAutomations(next);
  }

  async function runNow() {
    if (!aiAccounts.length) return toast('AI is off for every account. Turn one on in Settings → AI assistant.', 'err');
    setRunning(true);
    try {
      toast((await runAutomations(accounts, true)) || 'Nothing new to process');
      await load();
    } finally { setRunning(false); }
  }

  async function prepareDrafts() {
    const cfg = await loadAiConfig();
    if (!aiReady(cfg)) return toast('Add an AI key in Settings → AI', 'err');
    const allowed = reply.filter((m) => aiAllows(cfg, m.accountId));
    if (!allowed.length) return toast(AI_OFF, 'err');
    const list = allowed.filter((m) => !hasDraft(m)).slice(0, 5);
    if (!list.length) return toast('Drafts are already prepared');
    let n = 0;
    for (const m of list) {
      setDrafting(`Drafting ${n + 1}/${list.length}…`);
      try { await draftReply(m, acc(m.accountId)); n++; } catch { /* skip this one */ }
    }
    setDrafting('');
    toast(n ? `${n} draft${n > 1 ? 's' : ''} saved to your Drafts folder – review & send` : 'Could not prepare drafts', n ? 'ok' : 'err');
  }

  return (
    <div className="pane">
      <header className="topbar big">
        {onMenu && <button className="icon-btn" onClick={onMenu} aria-label="Menu"><Icon name="menu" /></button>}
        <div className="title">{greet} 👋<small>{new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</small></div>
        <button className="icon-btn" onClick={() => onScreen('ask')} title="Ask your inbox"><Icon name="question" /></button>
      </header>
      <div className="scroll">
        <div className="stats">
          <button className="stat" onClick={() => onGo('mail')}><Icon name="inbox" /><b>{mail ? unread.length : '–'}</b><span>Unread</span></button>
          <button className="stat" onClick={() => onGo('mail')}><Icon name="reply" /><b>{mail ? reply.length : '–'}</b><span>Need reply</span></button>
          <button className="stat" onClick={() => onGo('tasks')}><Icon name="tasks" /><b>{dueToday.length}</b><span>Tasks due</span></button>
          <button className="stat" onClick={() => onGo('calendar')}><Icon name="calendar" /><b>{events.length}</b><span>Events</span></button>
        </div>

        <DailyPlan accounts={accounts} onOpen={onOpen} onChanged={load} toast={toast} />
        <AiCommand onCompose={onCompose} onAsk={onAsk} onChanged={load} toast={toast} />

        {events.length > 0 && (
          <div className="group">
            <div className="group-title">Today’s schedule</div>
            <div className="card list-card">
              {events.map((e) => (
                <div key={`${e.id}-${e.begin}`} className="event-row">
                  <span className="event-bar" style={{ background: e.color }} />
                  <span className="event-time">{e.allDay ? 'All day' : new Date(e.begin).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                  <span className="grow ellipsis"><b>{e.title}</b></span>
                </div>
              ))}
            </div>
          </div>
        )}

        {dueToday.length > 0 && (
          <div className="group">
            <div className="group-title">Tasks due <span>{dueToday.length}</span></div>
            <div className="card list-card">
              {dueToday.map((t) => (
                <div key={t.id} className="event-row" onClick={() => onGo('tasks')}>
                  <span className="task-check"><Icon name="circle" size={20} /></span>
                  <span className="grow ellipsis"><b>{t.title}</b><small className={`block ${t.due! < Date.now() ? 'danger' : 'muted'}`}>{fmtDue(t.due!)}</small></span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="group">
          <div className="group-title">Needs your reply <span>{reply.length}</span>
            {reply.some((m) => aiAllows(aiCfg, m.accountId)) && <button className="link small push" disabled={!!drafting} onClick={prepareDrafts}>{drafting || '✨ Prepare drafts'}</button>}
          </div>
          <div className="card list-card">
            {mail === null && <div className="pad-card"><AiDots /></div>}
            {mail && reply.length === 0 && <div className="muted small pad-card">You’re all caught up ✅</div>}
            {reply.map((m) => (
              <button key={`${m.accountId}${m.uid}`} className="mini-mail" onClick={() => onOpen(m)}>
                <span className="avatar sm" style={{ background: avatarColor(m.from[0]?.email || '') }}>{initials(m.from[0])}</span>
                <span className="grow ellipsis"><b>{fmtAddr(m.from[0])}</b><small className="muted block ellipsis">{m.subject}</small></span>
                <span className="date">{fmtDate(m.date)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="group">
          <div className="group-title">AI automations
            {Object.values(auto).some(Boolean) && <button className="link small push" disabled={running} onClick={runNow}>{running ? 'Working…' : 'Run now'}</button>}
          </div>
          <div className="card pad-card">
            <Toggle label="Plan my day" hint="Summary and checklist made on first open each day" checked={auto.autoPlan} onChange={(v) => toggleAuto({ autoPlan: v })} />
            <Toggle label="Turn emails into tasks" hint="Action items from people are added to Tasks" checked={auto.autoTasks} onChange={(v) => toggleAuto({ autoTasks: v })} />
            <Toggle label="Prepare reply drafts" hint="Saved to Drafts for you to review. Never sent" checked={auto.autoDrafts} onChange={(v) => toggleAuto({ autoDrafts: v })} />
            <Toggle label="Sort the inbox" hint="People, updates, newsletters, promotions" checked={auto.autoSort} onChange={(v) => toggleAuto({ autoSort: v })} />
            <p className="muted small">Runs while the app is open. Email content is sent to your AI provider.
              {aiAccounts.length < accounts.length && ` AI uses only: ${aiAccounts.map(accountLabel).join(', ') || 'no accounts'} (Settings → AI assistant).`}</p>
          </div>
        </div>

        <div className="group">
          <div className="group-title">Tools</div>
          <div className="tools-grid">
            <button className="tool" onClick={() => onScreen('ask')}><Icon name="question" /><span>Ask inbox</span></button>
            <button className="tool" onClick={() => onScreen('snoozed')}><Icon name="snooze" /><span>Snoozed</span></button>
            <button className="tool" onClick={() => onScreen('scheduled')}><Icon name="clock" /><span>Scheduled</span></button>
            <button className="tool" onClick={() => onScreen('attachments')}><Icon name="clip" /><span>Files</span></button>
            <button className="tool" onClick={() => onScreen('cleanup')}><Icon name="broom" /><span>Clean up</span></button>
            <button className="tool" onClick={() => onGo('calendar')}><Icon name="calendar" /><span>Agenda</span></button>
          </div>
        </div>

        {accounts.length > 1 && (
          <div className="group">
            <div className="group-title">Unread by account</div>
            <div className="card list-card">
              {accounts.map((a) => (
                <div key={a.id} className="event-row">
                  <span className="acct-dot" style={{ background: a.color }} />
                  <span className="grow">{accountLabel(a)}</span>
                  <b>{(mail || []).filter((m) => m.accountId === a.id && !m.seen).length}</b>
                </div>
              ))}
            </div>
          </div>
        )}
        <div style={{ height: 100 }} />
      </div>
    </div>
  );
}
