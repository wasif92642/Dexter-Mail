// To-do list. Stored in encrypted native storage (key "tasks") so notification buttons ("Done", "In 1 hour") can update it.
import { Mail, type Address } from './mail';

export interface TaskSource { accountId: string; folder: string; uid: number; subject: string; from?: Address[] }
export interface Task {
  id: string;
  title: string;
  note?: string;
  due?: number; // epoch ms (also the reminder time)
  done: boolean;
  doneAt?: number;
  createdAt: number;
  priority?: 'high' | 'normal';
  source?: TaskSource;
}

let cache: Task[] | null = null;
const listeners = new Set<() => void>();

export function onTasksChanged(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); }

export async function loadTasks(force = false): Promise<Task[]> {
  if (cache && !force) return cache;
  const { value } = await Mail.secureGet({ key: 'tasks' });
  try { cache = value ? (JSON.parse(value) as Task[]) : []; } catch { cache = []; }
  return cache;
}

async function persist(list: Task[]) {
  cache = list;
  await Mail.secureSet({ key: 'tasks', value: JSON.stringify(list) });
  listeners.forEach((f) => f());
}

export async function addTask(t: Omit<Task, 'id' | 'createdAt' | 'done'> & { done?: boolean }): Promise<Task> {
  const task: Task = { id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: Date.now(), done: false, ...t };
  const list = await loadTasks(true);
  await persist([task, ...list]);
  if (task.due && task.due > Date.now()) await Mail.scheduleReminder({ id: task.id, at: task.due });
  return task;
}

export async function updateTask(id: string, patch: Partial<Task>) {
  const list = await loadTasks(true);
  const next = list.map((t) => (t.id === id ? { ...t, ...patch, doneAt: patch.done ? Date.now() : patch.done === false ? undefined : t.doneAt } : t));
  await persist(next);
  const t = next.find((x) => x.id === id);
  if (!t) return;
  if (t.done || !t.due || t.due <= Date.now()) await Mail.cancelReminder({ id });
  else await Mail.scheduleReminder({ id, at: t.due });
}

export async function deleteTask(id: string) {
  const list = await loadTasks(true);
  await persist(list.filter((t) => t.id !== id));
  await Mail.cancelReminder({ id });
}

export async function clearCompleted() {
  const list = await loadTasks(true);
  await persist(list.filter((t) => !t.done));
}

/** Quick due-date presets */
export function duePresets(): { label: string; at: number }[] {
  const at = (days: number, h: number, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d.getTime(); };
  const now = new Date();
  const out = [{ label: 'In 1 hour', at: Date.now() + 3_600_000 }];
  if (now.getHours() < 17) out.push({ label: 'This evening', at: at(0, 18) });
  out.push({ label: 'Tomorrow 9 AM', at: at(1, 9) });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  out.push({ label: 'Next Monday', at: at(toMonday, 9) });
  return out;
}

export function fmtDue(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ` ${time}`;
}

/** Value for <input type="datetime-local"> */
export function toLocalInput(ms: number) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}
