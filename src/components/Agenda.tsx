import { useEffect, useState } from 'react';
import { Mail, type AgendaEvent } from '../lib/mail';
import type { Toast } from '../App';
import { errMsg } from '../lib/util';
import { loadTasks, onTasksChanged, updateTask, type Task } from '../lib/tasks';
import { isDesktop } from '../lib/platform';
import { Icon } from './Icons';
import { Empty } from './ui';

export function Agenda({ toast, onMenu }: { toast: Toast; onMenu?(): void }) {
  const [events, setEvents] = useState<AgendaEvent[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [denied, setDenied] = useState(false);
  const [days, setDays] = useState(14);

  async function load(ask: boolean) {
    const from = new Date(); from.setHours(0, 0, 0, 0);
    const to = new Date(from); to.setDate(to.getDate() + days);
    try {
      const r = await Mail.getAgenda({ from: from.getTime(), to: to.getTime(), ask });
      setDenied(!r.granted);
      setEvents(r.events);
    } catch (e) { setDenied(true); setEvents([]); if (ask) toast(errMsg(e), 'err'); }
    setTasks((await loadTasks(true)).filter((t) => !t.done && t.due));
  }
  useEffect(() => { load(false); const off = onTasksChanged(() => loadTasks().then((t) => setTasks(t.filter((x) => !x.done && x.due)))); return () => { off(); }; /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [days]);

  // Group events + tasks by day
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const dayList = Array.from({ length: days }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  const same = (ms: number, d: Date) => new Date(ms).toDateString() === d.toDateString();
  const overdue = tasks.filter((t) => t.due! < start.getTime());
  const t = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  return (
    <div className="pane">
      <header className="topbar big">
        {onMenu && <button className="icon-btn" onClick={onMenu} aria-label="Menu"><Icon name="menu" /></button>}
        <div className="title">Calendar<small>Next {days} days · events & tasks</small></div>
        <button className="icon-btn" onClick={() => Mail.addToCalendar({}).then(() => load(false)).catch((e) => toast(errMsg(e), 'err'))} title="New event"><Icon name="plus" /></button>
      </header>
      <div className="scroll">
        {denied && (
          <div className="card pad-card">
            <b>Show your phone calendar here</b>
            <p className="muted small">Allow calendar access to see your Google/Samsung calendar events next to your tasks. Nothing leaves your phone.</p>
            <button className="btn primary" onClick={() => load(true)}><Icon name="calendar" size={18} /> Allow calendar access</button>
          </div>
        )}
        {events === null && <div className="center pad"><div className="spinner" /></div>}

        {overdue.length > 0 && (
          <div className="group">
            <div className="group-title danger">Overdue tasks <span>{overdue.length}</span></div>
            <div className="card list-card">
              {overdue.map((x) => <TaskLine key={x.id} t={x} />)}
            </div>
          </div>
        )}

        {events !== null && dayList.map((d) => {
          const evs = (events || []).filter((e) => same(e.begin, d) || (e.allDay && e.begin <= d.getTime() && e.end > d.getTime()));
          const tks = tasks.filter((x) => same(x.due!, d));
          const isToday = same(Date.now(), d);
          if (!evs.length && !tks.length && !isToday) return null;
          return (
            <div key={d.toDateString()} className="day">
              <div className={`day-head ${isToday ? 'today' : ''}`}>
                <span className="day-num">{d.getDate()}</span>
                <span>{isToday ? 'Today' : d.toLocaleDateString([], { weekday: 'long' })}<small>{d.toLocaleDateString([], { month: 'long', year: 'numeric' })}</small></span>
              </div>
              <div className="card list-card">
                {!evs.length && !tks.length && <div className="muted small pad-card">Nothing scheduled 🎉</div>}
                {evs.map((e) => (
                  <button key={`${e.id}-${e.begin}`} className="event-row" onClick={() => Mail.openCalendarEvent({ id: e.id, begin: e.begin, end: e.end }).then(() => load(false)).catch(() => {})}>
                    <span className="event-bar" style={{ background: e.color }} />
                    <span className="event-time">{e.allDay ? 'All day' : <>{t(e.begin)}<small>{t(e.end)}</small></>}</span>
                    <span className="grow ellipsis"><b>{e.title}</b>{(e.location || e.calendar) && <small className="muted block ellipsis">{e.location || e.calendar}</small>}</span>
                  </button>
                ))}
                {tks.map((x) => <TaskLine key={x.id} t={x} />)}
              </div>
            </div>
          );
        })}
        {isDesktop && <p className="muted small pad-s">On the computer this shows tasks and the events you add in Dexter Mail.</p>}
        {events !== null && events.length === 0 && tasks.length === 0 && !denied && <Empty icon="calendar" title="A clear schedule" text="No events or tasks in the next two weeks." />}
        {events !== null && <button className="link pad-s" onClick={() => setDays((n) => n + 14)}>Show more days</button>}
        <div style={{ height: 100 }} />
      </div>
    </div>
  );
}

function TaskLine({ t }: { t: Task }) {
  return (
    <div className="event-row">
      <button className="task-check" onClick={() => updateTask(t.id, { done: true })}><Icon name="circle" size={20} /></button>
      <span className="event-time">{new Date(t.due!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
      <span className="grow ellipsis"><b>{t.title}</b><small className="muted block">Task</small></span>
    </div>
  );
}
