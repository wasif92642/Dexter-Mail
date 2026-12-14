import { useEffect, useState } from 'react';
import { Mail, fmtAddr, type Followup } from '../lib/mail';
import type { Item, Toast } from '../App';
import { errMsg } from '../lib/util';
import { addTask, clearCompleted, deleteTask, duePresets, fmtDue, loadTasks, onTasksChanged, toLocalInput, updateTask, type Task } from '../lib/tasks';
import { Icon } from './Icons';
import { Empty, Sheet } from './ui';

interface Props { onOpenMail(i: Item): void; toast: Toast; onMenu?(): void }

export function Tasks({ onOpenMail, toast, onMenu }: Props) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState<number | undefined>();
  const [editing, setEditing] = useState<Task | null>(null);
  const [showDone, setShowDone] = useState(false);

  const reload = () => {
    loadTasks(true).then(setTasks).catch((e) => toast(errMsg(e), 'err'));
    Mail.listFollowups().then((r) => setFollowups(r.items)).catch(() => {});
  };
  useEffect(() => { reload(); const off = onTasksChanged(() => loadTasks().then((t) => setTasks([...t]))); return () => { off(); }; /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function add() {
    if (!title.trim()) return;
    await addTask({ title: title.trim(), due });
    setTitle(''); setDue(undefined);
    toast(due ? `Reminder set for ${fmtDue(due)}` : 'Task added');
  }

  const now = Date.now();
  const endToday = new Date(); endToday.setHours(23, 59, 59, 999);
  const open = tasks.filter((t) => !t.done);
  const groups: { title: string; items: Task[]; tone?: string }[] = [
    { title: 'Overdue', items: open.filter((t) => t.due && t.due < now), tone: 'danger' },
    { title: 'Today', items: open.filter((t) => t.due && t.due >= now && t.due <= endToday.getTime()) },
    { title: 'Upcoming', items: open.filter((t) => t.due && t.due > endToday.getTime()).sort((a, b) => a.due! - b.due!) },
    { title: 'Someday', items: open.filter((t) => !t.due) },
  ];
  const done = tasks.filter((t) => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

  return (
    <div className="pane">
      <header className="topbar big">
        {onMenu && <button className="icon-btn" onClick={onMenu} aria-label="Menu"><Icon name="menu" /></button>}
        <div className="title">Tasks<small>{open.length} open · {done.length} done</small></div>
        <button className="icon-btn" onClick={reload}><Icon name="refresh" /></button>
      </header>
      <div className="scroll">
        <div className="add-task card">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task…" onKeyDown={(e) => e.key === 'Enter' && add()} enterKeyHint="done" />
          <div className="chips flat">
            {duePresets().map((p) => (
              <button key={p.label} className={`chip sm ${due === p.at ? 'on' : ''}`} onClick={() => setDue(due === p.at ? undefined : p.at)}>{p.label}</button>
            ))}
            <input type="datetime-local" className="chip-input" value={due ? toLocalInput(due) : ''} onChange={(e) => setDue(e.target.value ? new Date(e.target.value).getTime() : undefined)} />
          </div>
          <button className="btn primary block" disabled={!title.trim()} onClick={add}><Icon name="plus" size={18} /> Add task</button>
        </div>

        {open.length === 0 && followups.length === 0 && (
          <Empty icon="tasks" title="No open tasks" text="Add one above, or open an email → ⋯ → “Add to tasks” / “AI: find to-dos”." />
        )}

        {groups.filter((g) => g.items.length).map((g) => (
          <div key={g.title} className="group">
            <div className={`group-title ${g.tone || ''}`}>{g.title} <span>{g.items.length}</span></div>
            <div className="card list-card">
              {g.items.map((t) => <TaskRow key={t.id} t={t} onOpenMail={onOpenMail} onEdit={() => setEditing(t)} />)}
            </div>
          </div>
        ))}

        {followups.length > 0 && (
          <div className="group">
            <div className="group-title">Waiting for reply <span>{followups.length}</span></div>
            <div className="card list-card">
              {followups.map((f) => (
                <div key={f.id} className="task-row">
                  <span className="task-check"><Icon name="clock" size={20} /></span>
                  <div className="grow">
                    <div className="ellipsis">{f.subject || '(no subject)'}</div>
                    <small className="muted">To {f.to} · check {fmtDue(f.at)}</small>
                  </div>
                  <button className="icon-btn sm" onClick={() => Mail.cancelFollowup({ id: f.id }).then(reload)}><Icon name="close" size={16} /></button>
                </div>
              ))}
            </div>
          </div>
        )}

        {done.length > 0 && (
          <div className="group">
            <button className="group-title link-like" onClick={() => setShowDone((s) => !s)}>{showDone ? '▾' : '▸'} Completed <span>{done.length}</span></button>
            {showDone && (
              <>
                <div className="card list-card">
                  {done.slice(0, 50).map((t) => <TaskRow key={t.id} t={t} onOpenMail={onOpenMail} onEdit={() => setEditing(t)} />)}
                </div>
                <button className="link small pad-s" onClick={() => clearCompleted()}>Clear completed</button>
              </>
            )}
          </div>
        )}
        <div style={{ height: 100 }} />
      </div>

      {editing && <EditTask task={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function TaskRow({ t, onOpenMail, onEdit }: { t: Task; onOpenMail(i: Item): void; onEdit(): void }) {
  const overdue = !t.done && t.due && t.due < Date.now();
  return (
    <div className={`task-row ${t.done ? 'done' : ''}`}>
      <button className="task-check" onClick={() => updateTask(t.id, { done: !t.done })} aria-label="Toggle done">
        <Icon name={t.done ? 'checkCircle' : 'circle'} size={22} />
      </button>
      <div className="grow" onClick={onEdit}>
        <div className="task-title">{t.priority === 'high' && <span className="prio">!</span>}{t.title}</div>
        <div className="task-meta">
          {t.due && <span className={overdue ? 'danger' : ''}><Icon name="bell" size={12} /> {fmtDue(t.due)}</span>}
          {t.note && <span className="ellipsis">{t.note}</span>}
        </div>
        {t.source && (
          <button className="task-src" onClick={(e) => {
            e.stopPropagation();
            onOpenMail({ accountId: t.source!.accountId, folder: t.source!.folder, uid: t.source!.uid, subject: t.source!.subject, from: t.source!.from || [], to: [], cc: [], date: 0, seen: true, flagged: false, answered: false, hasAttachments: false });
          }}>
            <Icon name="mail" size={12} /> <span className="ellipsis">{t.source.subject}{t.source.from?.[0] ? ` · ${fmtAddr(t.source.from[0])}` : ''}</span>
          </button>
        )}
      </div>
    </div>
  );
}

function EditTask({ task, onClose }: { task: Task; onClose(): void }) {
  const [t, setT] = useState(task);
  async function save() { await updateTask(task.id, { title: t.title, note: t.note, due: t.due, priority: t.priority }); onClose(); }
  return (
    <Sheet title="Edit task" onClose={onClose}>
      <div className="pad-s form-stack">
        <input value={t.title} onChange={(e) => setT({ ...t, title: e.target.value })} />
        <textarea rows={3} placeholder="Notes" value={t.note || ''} onChange={(e) => setT({ ...t, note: e.target.value })} />
        <label className="lbl">Due / reminder</label>
        <input type="datetime-local" value={t.due ? toLocalInput(t.due) : ''} onChange={(e) => setT({ ...t, due: e.target.value ? new Date(e.target.value).getTime() : undefined })} />
        <div className="chips flat">
          {duePresets().map((p) => <button key={p.label} className="chip sm" onClick={() => setT({ ...t, due: p.at })}>{p.label}</button>)}
          <button className="chip sm" onClick={() => setT({ ...t, due: undefined })}>No date</button>
        </div>
        <label className="toggle-row"><span className="grow">High priority</span>
          <input type="checkbox" className="switch" checked={t.priority === 'high'} onChange={(e) => setT({ ...t, priority: e.target.checked ? 'high' : 'normal' })} /></label>
        <div className="row-actions">
          <button className="btn ghost danger" onClick={() => { deleteTask(task.id); onClose(); }}><Icon name="trash" size={16} /> Delete</button>
          <button className="btn primary" onClick={save}>Save</button>
        </div>
      </div>
    </Sheet>
  );
}
