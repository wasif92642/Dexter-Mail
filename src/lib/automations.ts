// AI automations and the daily plan. They run while the app is open and never send, delete or move mail.
import { AI_OFF, aiAllows, aiReady, classifyEmails, dailyDigest, extractTasks, loadAiConfig, writeEmail } from '../ai/ai';
import type { Item } from '../App';
import { Mail, fmtAddr, type Account } from './mail';
import { categorize, hasAiCategory, needsReply, setAiCategory, type Category } from './smart';
import { addTask, fmtDue, loadTasks } from './tasks';
import { errMsg, htmlToText, textToHtml } from './util';

function read<T>(key: string, def: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : def; } catch { return def; }
}
const write = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage full */ } };

// ---------------- Settings ----------------

export interface Automations { autoPlan: boolean; autoTasks: boolean; autoDrafts: boolean; autoSort: boolean }
const OFF: Automations = { autoPlan: false, autoTasks: false, autoDrafts: false, autoSort: false };
export const getAutomations = (): Automations => ({ ...OFF, ...read<Partial<Automations>>('automations', {}) });
export const saveAutomations = (a: Automations) => write('automations', a);

// ---------------- Shared helpers ----------------

/** AI dates: a bare day means 9 AM local, not midnight UTC. */
export function parseWhen(s?: string | null): number | undefined {
  if (!s) return undefined;
  const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T09:00` : s).getTime();
  return isNaN(t) ? undefined : t;
}

export async function fetchInbox(accounts: Account[]): Promise<Item[]> {
  const res = await Promise.all(accounts.map(async (a) => {
    try {
      const { messages } = await Mail.listMessages({ accountId: a.id, folder: 'INBOX', offset: 0, limit: 40 });
      return messages.map((m) => ({ ...m, accountId: a.id, folder: 'INBOX' }));
    } catch { return []; }
  }));
  return res.flat().sort((a, b) => b.date - a.date);
}

const mailKey = (m: Item) => m.messageId || `${m.accountId}:${m.uid}`;

/** Remembers which emails were already handled, so nothing is processed (or paid for) twice. */
type Done = { tasks: string[]; drafts: string[] };
const getDone = (): Done => ({ tasks: [], drafts: [], ...read<Partial<Done>>('autoDone', {}) });
function markDone(kind: keyof Done, m: Item) {
  const d = getDone();
  d[kind] = [mailKey(m), ...d[kind]].slice(0, 500);
  write('autoDone', d);
}
export const hasDraft = (m: Item) => getDone().drafts.includes(mailKey(m));

const bodyText = async (m: Item) => {
  const b = await Mail.getMessage({ accountId: m.accountId, folder: m.folder, uid: m.uid, peek: true });
  return { b, text: b.text || htmlToText(b.html || '') };
};

/** Writes a reply and saves it to the server's Drafts folder for review. */
export async function draftReply(m: Item, account?: Account) {
  if (!aiAllows(await loadAiConfig(), m.accountId)) throw new Error(AI_OFF);
  const { b, text } = await bodyText(m);
  const r = await writeEmail('Write a helpful, concise reply. Answer questions if the answer is obvious; otherwise acknowledge and say I will get back with details. Use [placeholders] for unknown facts.', text);
  const body = r.body + (account?.signature ? `\n\n${account.signature}` : '');
  await Mail.saveDraft({
    accountId: m.accountId, to: (b.replyTo[0] || b.from[0])?.email || '', subject: `Re: ${b.subject.replace(/^((re|fwd?):\s*)+/i, '')}`,
    text: body, html: textToHtml(body),
    inReplyTo: b.messageId, references: [b.references, b.messageId].filter(Boolean).join(' '),
  });
  markDone('drafts', m);
}

// ---------------- Daily plan ----------------

export type Priority = 'now' | 'today' | 'later';
export interface PlanTask { id: string; title: string; why?: string; priority: Priority; due?: number; mail?: Item; taskId?: string; done: boolean }
export interface Plan { day: string; at: number; headline: string; overview: string; tasks: PlanTask[]; reads: { mail: Item; gist: string }[]; skip: Item[] }

const listeners = new Set<() => void>();
export const onPlanChanged = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export function getPlan(): Plan | null {
  const p = read<Plan | null>('dailyPlan', null);
  return p && p.day === new Date().toDateString() ? p : null;
}
export function savePlan(p: Plan) {
  write('dailyPlan', p);
  listeners.forEach((f) => f());
}

/** Drops the stored plan, for when the accounts AI may read change. */
export function clearPlan() {
  try { localStorage.removeItem('dailyPlan'); } catch { /* storage unavailable */ }
  listeners.forEach((f) => f());
}

let building: Promise<Plan> | null = null;
export function buildPlan(accounts: Account[]): Promise<Plan> {
  return (building ??= makePlan(accounts).finally(() => { building = null; }));
}

async function makePlan(accounts: Account[]): Promise<Plan> {
  const cfg = await loadAiConfig();
  const inbox = await fetchInbox(accounts.filter((a) => aiAllows(cfg, a.id)));
  const acc = (id: string) => accounts.find((a) => a.id === id);
  const mails = inbox
    .filter((m) => (!m.seen && Date.now() - m.date < 36 * 3_600_000) || needsReply(m, acc(m.accountId)))
    .sort((a, b) => Number(needsReply(b, acc(b.accountId))) - Number(needsReply(a, acc(a.accountId))) || b.date - a.date)
    .slice(0, 30);

  // Read the text of the most important ones so the summary is about content, not just subjects.
  const excerpts: string[] = [];
  let fetched = 0;
  for (const [i, m] of mails.entries()) {
    if (fetched >= 8 || categorize(m) !== 'people') continue;
    try { excerpts[i] = (await bodyText(m)).text.replace(/\s+/g, ' ').slice(0, 600); fetched++; } catch { /* subject only */ }
  }

  const endToday = new Date(); endToday.setHours(23, 59, 59);
  const open = (await loadTasks(true)).filter((t) => !t.done && (!t.due || t.due <= endToday.getTime()) && (!t.source || aiAllows(cfg, t.source.accountId))).slice(0, 12);
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  const events = await Mail.getAgenda({ from: Date.now(), to: end.getTime(), ask: false }).then((r) => r.events).catch(() => []);

  const data = [
    'EMAILS:',
    ...mails.map((m, i) => `${i + 1}. [${categorize(m)}${needsReply(m, acc(m.accountId)) ? ', needs reply' : ''}] ${fmtAddr(m.from[0])}: ${m.subject}${excerpts[i] ? `\n   ${excerpts[i]}` : ''}`),
    '\nMY OPEN TASKS:', ...open.map((t, i) => `${i + 1}. ${t.title}${t.due ? ` (due ${fmtDue(t.due)})` : ''}`),
    '\nEVENTS TODAY:', ...events.map((e) => `- ${e.allDay ? 'All day' : new Date(e.begin).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${e.title}`),
  ].join('\n');

  const d = await dailyDigest(data);
  const mail = (n?: number | null) => (n ? mails[Number(n) - 1] : undefined);

  // Keep ticks the user already made today.
  const ticked = new Set((getPlan()?.tasks || []).filter((t) => t.done).map((t) => t.title.toLowerCase()));
  const plan: Plan = {
    day: new Date().toDateString(), at: Date.now(), headline: d.headline, overview: d.overview,
    tasks: d.tasks.map((t, i) => {
      const existing = t.task ? open[Number(t.task) - 1] : undefined;
      return {
        id: `p${Date.now()}-${i}`, title: t.title, why: t.why,
        priority: (t.priority === 'now' || t.priority === 'later' ? t.priority : 'today') as Priority,
        due: existing?.due ?? parseWhen(t.due), mail: mail(t.mail), taskId: existing?.id,
        done: ticked.has(t.title.toLowerCase()),
      };
    }),
    reads: d.reads.flatMap((r) => { const m = mail(r.mail); return m ? [{ mail: m, gist: r.gist }] : []; }),
    skip: d.skip.flatMap((n) => { const m = mail(n); return m && !m.seen && !needsReply(m, acc(m.accountId)) ? [m] : []; }),
  };
  savePlan(plan);
  return plan;
}

// ---------------- Background run ----------------

let running = false;
let lastRun = 0;

/** Runs the enabled automations. Returns a short report, or '' if nothing changed. */
export async function runAutomations(accounts: Account[], force = false): Promise<string> {
  const a = getAutomations();
  if (running || !accounts.length || !Object.values(a).some(Boolean)) return '';
  if (!force && Date.now() - lastRun < 10 * 60_000) return '';
  const cfg = await loadAiConfig();
  const use = accounts.filter((x) => aiAllows(cfg, x.id));
  if (!aiReady(cfg) || !use.length) return '';
  running = true;
  lastRun = Date.now();
  const report: string[] = [];
  try {
    const inbox = await fetchInbox(use);
    const acc = (id: string) => use.find((x) => x.id === id);
    const recent = inbox.filter((m) => Date.now() - m.date < 48 * 3_600_000);

    if (a.autoSort) {
      const batch = inbox.filter((m) => m.messageId && !hasAiCategory(m.messageId)).slice(0, 60);
      if (batch.length) {
        const res = await classifyEmails(batch.map((m, i) => ({ i, from: `${fmtAddr(m.from[0])} <${m.from[0]?.email}>`, subject: m.subject, preview: m.preview })));
        let n = 0;
        Object.entries(res).forEach(([i, c]) => {
          const m = batch[+i];
          if (m?.messageId && ['people', 'updates', 'newsletters', 'promotions'].includes(c)) { setAiCategory(m.messageId, c as Category); n++; }
        });
        if (n) report.push(`${n} sorted`);
      }
    }

    if (a.autoTasks) {
      const done = getDone().tasks;
      const todo = recent.filter((m) => categorize(m) === 'people' && !done.includes(mailKey(m))).slice(0, 8);
      let n = 0;
      for (const m of todo) {
        const { b, text } = await bodyText(m);
        // An unreadable model reply skips this email instead of blocking every later run.
        const found = await extractTasks(`Subject: ${b.subject}\nFrom: ${fmtAddr(b.from[0])}\n\n${text}`)
          .catch((e) => { if (e instanceof SyntaxError) return []; throw e; });
        const existing = await loadTasks(true);
        for (const t of found.slice(0, 3)) {
          if (existing.some((x) => x.source?.accountId === m.accountId && x.source.uid === m.uid && x.title === t.title)) continue;
          await addTask({ title: t.title, note: t.note, due: parseWhen(t.due), source: { accountId: m.accountId, folder: m.folder, uid: m.uid, subject: b.subject, from: b.from } });
          n++;
        }
        markDone('tasks', m);
      }
      if (n) report.push(`${n} task${n > 1 ? 's' : ''} added`);
    }

    if (a.autoDrafts) {
      const todo = recent.filter((m) => needsReply(m, acc(m.accountId)) && !hasDraft(m)).slice(0, 5);
      let n = 0;
      for (const m of todo) { await draftReply(m, acc(m.accountId)); n++; }
      if (n) report.push(`${n} draft${n > 1 ? 's' : ''} ready`);
    }

    if (a.autoPlan && !getPlan()) {
      await buildPlan(use);
      report.push('today’s plan ready');
    }
  } catch (e) {
    report.push(`stopped: ${errMsg(e)}`);
  } finally {
    running = false;
  }
  return report.length ? `AI: ${report.join(' · ')}` : '';
}
