// Enterprise features that run on the device, with no AI tokens: priority scoring, reply SLAs, phishing checks,
// data-loss prevention before sending, team assignment, workflow automation and a time-saved ledger.
import type { Item } from '../App';
import { Mail, type Account, type Address, type Folder, type MessageBody, type MessageHeader } from './mail';
import { roleFolder } from './folders';
import { categorize, isPinned, isVip, needsReply, pinKey, togglePin } from './smart';
import { addTask } from './tasks';

function read<T>(key: string, def: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : def; } catch { return def; }
}
const write = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage full */ } };
const listeners = new Set<() => void>();
/** Fires when assignments, workflows or the savings ledger change, so open screens can refresh. */
export const onEnterpriseChanged = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const changed = () => listeners.forEach((f) => f());

export const itemKey = (m: { messageId?: string; uid: number }, accountId: string) => m.messageId || `${accountId}:${m.uid}`;
const domainOf = (email?: string) => (email || '').toLowerCase().split('@')[1] || '';
const HOUR = 3_600_000;

// ---------------- Settings ----------------

export interface EnterpriseSettings { slaHours: number; externalTag: boolean; dlp: boolean; phishing: boolean }
const DEFAULT_SETTINGS: EnterpriseSettings = { slaHours: 24, externalTag: true, dlp: true, phishing: true };
export const getEnterpriseSettings = (): EnterpriseSettings => ({ ...DEFAULT_SETTINGS, ...read<Partial<EnterpriseSettings>>('entSettings', {}) });
export const saveEnterpriseSettings = (s: EnterpriseSettings) => { write('entSettings', s); changed(); };

// ---------------- Priority ----------------

export type Level = 'urgent' | 'high' | 'normal' | 'low';
export const LEVEL_META: Record<Level, { label: string; color: string }> = {
  urgent: { label: 'Urgent', color: '#dc2626' },
  high: { label: 'High', color: '#ea580c' },
  normal: { label: 'Normal', color: '#64748b' },
  low: { label: 'Low', color: '#94a3b8' },
};

const URGENT = /\b(urgent|asap|immediately|critical|outage|down|escalat\w*|action required|final notice|overdue|expir(?:es|ing|ed|y)|deadline|eod|by today|time.sensitive)\b/i;
const BUSINESS = /\b(invoice|payment|purchase order|p\.?o\.?|contract|renewal|quot(?:e|ation)|proposal|licen[cs]e|agreement|sow|rfp|tender)\b/i;
const MEETING = /\b(invitation|meeting|demo|call|schedule|workshop|kick-?off)\b/i;

export interface Priority { score: number; level: Level; reasons: string[] }

/** 0–100 score from signals in the header alone, so the whole list is scored instantly and offline. */
export function scorePriority(m: MessageHeader, account?: Account): Priority {
  const reasons: string[] = [];
  let s = 30;
  const text = `${m.subject} ${m.preview || ''}`;
  const cat = categorize(m);
  if (isVip(m.from[0]?.email)) { s += 25; reasons.push('VIP sender'); }
  if (URGENT.test(m.subject)) { s += 22; reasons.push('Urgent wording in subject'); } else if (URGENT.test(m.preview || '')) { s += 10; reasons.push('Urgent wording'); }
  if (BUSINESS.test(text)) { s += 12; reasons.push('Commercial: contract / invoice / licence'); }
  if (MEETING.test(m.subject)) { s += 6; reasons.push('Meeting or demo'); }
  if (needsReply(m, account)) { s += 15; reasons.push('Waiting for your reply'); }
  if (m.flagged) { s += 10; reasons.push('Flagged'); }
  if (!m.seen) s += 4;
  if (cat === 'newsletters' || cat === 'promotions') { s -= 30; reasons.push(cat === 'promotions' ? 'Promotion' : 'Newsletter'); }
  else if (cat === 'updates' && !URGENT.test(text)) s -= 8;
  if (Date.now() - m.date > 7 * 86_400_000) s -= 10;
  // Phishing uses urgent wording on purpose: never let it jump the queue.
  if (analyzeSender(m, account).level === 'high') { s = Math.min(s, 15); reasons.unshift('Likely phishing – not prioritised'); }
  s = Math.max(0, Math.min(100, s));
  const level: Level = s >= 75 ? 'urgent' : s >= 55 ? 'high' : s >= 28 ? 'normal' : 'low';
  return { score: s, level, reasons };
}

// ---------------- Reply SLA ----------------

export interface Sla { waitingHours: number; state: 'ok' | 'due' | 'overdue' }

/** Null when the email doesn't need a reply. */
export function slaFor(m: MessageHeader, account?: Account, hours = getEnterpriseSettings().slaHours): Sla | null {
  if (!needsReply(m, account) || analyzeSender(m, account).level === 'high') return null;
  const waitingHours = (Date.now() - m.date) / HOUR;
  return { waitingHours, state: waitingHours >= hours ? 'overdue' : waitingHours >= hours * 0.75 ? 'due' : 'ok' };
}
export const fmtWait = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))}m` : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`);

// ---------------- Phishing / sender checks ----------------

export interface Risk { level: 'high' | 'medium' | 'low'; signals: string[]; external: boolean }
const BRANDS = ['microsoft', 'office365', 'outlook', 'google', 'paypal', 'apple', 'amazon', 'dhl', 'fedex', 'bank', 'docusign', 'adobe', 'it support', 'helpdesk', 'payroll'];
const BAIT = /\b(verify (?:your )?(?:account|mailbox|identity)|password (?:expires|will expire)|confirm your (?:password|details)|suspend(?:ed)?|unusual sign.?in|wire transfer|gift ?cards?|bank details (?:have )?changed|new bank account|update (?:your )?payment|keep this confidential)\b/i;
const FREEMAIL = /^(gmail|yahoo|outlook|hotmail|live|aol|proton(mail)?|icloud|gmx|mail|yandex|freemail)\./i;

function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const normalize = (s: string) => s.replace(/0/g, 'o').replace(/1/g, 'l').replace(/rn/g, 'm').replace(/vv/g, 'w');

export function analyzeSender(m: MessageHeader & Partial<Pick<MessageBody, 'replyTo' | 'text' | 'html'>>, account?: Account): Risk {
  const signals: string[] = [];
  let weight = 0;
  const from: Address | undefined = m.from[0];
  const dom = domainOf(from?.email);
  const mine = domainOf(account?.email);
  const external = !!dom && !!mine && dom !== mine;
  const name = (from?.name || '').toLowerCase();
  const base = dom.split('.').slice(-2, -1)[0] || '';

  const nameEmail = name.match(/[\w.+-]+@[\w.-]+/);
  if (nameEmail && nameEmail[0] !== from?.email.toLowerCase()) { signals.push(`Display name shows ${nameEmail[0]} but the mail came from ${from?.email}`); weight += 2; }
  const brand = BRANDS.find((b) => name.includes(b));
  if (brand && !dom.includes(brand.replace(/\s/g, ''))) { signals.push(`Claims to be “${from?.name}” but is sent from ${dom}`); weight += 2; }
  if (mine && dom !== mine) {
    const own = mine.split('.').slice(-2, -1)[0] || '';
    if (own && base && base !== own && (distance(normalize(base), normalize(own)) <= 2 || normalize(base) === normalize(own))) {
      signals.push(`Look-alike of your own domain: ${dom} vs ${mine}`); weight += 3;
    }
  }
  for (const b of ['microsoft', 'google', 'paypal', 'apple', 'amazon']) {
    if (base !== b && normalize(base).includes(b) && base.length <= b.length + 10) { signals.push(`Domain imitates ${b}: ${dom}`); weight += 3; break; }
  }
  const rt = m.replyTo?.[0]?.email;
  if (rt && domainOf(rt) !== dom) { signals.push(`Replies go to a different domain (${domainOf(rt)})`); weight += 1; }
  if (/\b(ceo|cfo|director|president|managing)\b/.test(name) && FREEMAIL.test(dom)) { signals.push('Executive title sent from a free email account'); weight += 2; }
  const body = `${m.subject} ${m.preview || ''} ${m.text || ''}`;
  // Bait wording alone is common in genuine mail (a customer asking about a reset); it weighs more next to other signs.
  if (BAIT.test(body)) { weight += signals.length ? 2 : 1; signals.push('Asks for credentials, payment changes or secrecy'); }
  return { level: weight >= 4 ? 'high' : weight >= 2 ? 'medium' : 'low', signals, external };
}

// ---------------- Data-loss prevention ----------------

export interface DlpFinding { label: string; sample: string }

function luhn(num: string) {
  let sum = 0;
  let dbl = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = +num[i];
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}
const mask = (s: string) => (s.length <= 6 ? '••••' : `${s.slice(0, 2)}••••${s.slice(-3)}`);

/** Checks an outgoing email for sensitive data and for external recipients. */
export function dlpScan(o: { to: string; cc?: string; bcc?: string; subject: string; body: string; files?: { name: string }[] }, account?: Account) {
  const findings: DlpFinding[] = [];
  const text = `${o.subject}\n${o.body}`;
  for (const m of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 13 && luhn(digits)) { findings.push({ label: 'Payment card number', sample: mask(digits) }); break; }
  }
  const iban = text.match(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/);
  if (iban) findings.push({ label: 'Bank account (IBAN)', sample: mask(iban[0]) });
  const cnic = text.match(/\b\d{5}-\d{7}-\d\b/);
  if (cnic) findings.push({ label: 'National ID (CNIC)', sample: mask(cnic[0]) });
  const ssn = text.match(/\b\d{3}-\d{2}-\d{4}\b/);
  if (ssn) findings.push({ label: 'Social security number', sample: mask(ssn[0]) });
  const pw = text.match(/\b(pass(?:word)?|pwd|pin)\s*[:=]\s*\S+/i);
  if (pw) findings.push({ label: 'Password in the text', sample: `${pw[1]}: ••••` });
  const key = text.match(/\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|xox[bp]-[A-Za-z0-9-]{10,})\b/);
  if (key) findings.push({ label: 'API key or access token', sample: mask(key[0]) });
  const confidential = /\b(confidential|internal only|do not forward|nda|strictly private)\b/i.test(text) || (o.files || []).some((f) => /confidential|internal|salary|payroll/i.test(f.name));

  const mine = domainOf(account?.email);
  const external = [o.to, o.cc, o.bcc].join(',').split(/[,;]/).map((x) => (x.match(/[^\s<]+@[^\s>]+/) || [''])[0].toLowerCase())
    .filter((e) => e && mine && domainOf(e) !== mine);
  if (confidential && external.length) findings.push({ label: 'Marked confidential, going outside your organisation', sample: [...new Set(external.map(domainOf))].join(', ') });
  return { findings, external: [...new Set(external)] };
}

// ---------------- Team: assignment, status, internal notes ----------------

export interface Teammate { id: string; name: string; email: string; role: string; color: string }
export type Status = 'open' | 'pending' | 'done';
export interface Note { by: string; text: string; at: number }
export interface Assignment { assignee: string; status: Status; notes: Note[]; updated: number; subject: string; from?: Address; accountId: string; folder: string; uid: number; date: number }

const DEFAULT_TEAM: Teammate[] = [
  { id: 'me', name: 'You', email: '', role: 'Owner', color: '#4f46e5' },
];
export const getTeam = () => read<Teammate[]>('team', DEFAULT_TEAM);
export const saveTeam = (t: Teammate[]) => { write('team', t); changed(); };
export const teammate = (id?: string) => getTeam().find((t) => t.id === id);

export const getAssignments = () => read<Record<string, Assignment>>('assignments', {});
export const getAssignment = (key: string): Assignment | undefined => getAssignments()[key];

export function assign(m: Item, patch: Partial<Pick<Assignment, 'assignee' | 'status'>> & { note?: string }) {
  const all = getAssignments();
  const key = itemKey(m, m.accountId);
  const prev = all[key];
  const next: Assignment = {
    assignee: patch.assignee ?? prev?.assignee ?? 'me',
    status: patch.status ?? prev?.status ?? 'open',
    notes: patch.note ? [...(prev?.notes || []), { by: 'me', text: patch.note, at: Date.now() }] : prev?.notes || [],
    updated: Date.now(), subject: m.subject, from: m.from[0], accountId: m.accountId, folder: m.folder, uid: m.uid, date: m.date,
  };
  if (patch.assignee === '') delete all[key]; else all[key] = next;
  write('assignments', all);
  changed();
  return patch.assignee === '' ? undefined : next;
}

// ---------------- Time saved ----------------

export interface Saving { at: number; kind: string; minutes: number }
export const getSavings = () => read<Saving[]>('savings', []);
export function logSaving(kind: string, minutes: number) {
  if (minutes <= 0) return;
  write('savings', [{ at: Date.now(), kind, minutes }, ...getSavings()].slice(0, 1000));
  changed();
}
export function savingsSummary(days = 7) {
  const since = Date.now() - days * 86_400_000;
  const list = getSavings().filter((s) => s.at >= since);
  const byKind: Record<string, number> = {};
  list.forEach((s) => { byKind[s.kind] = (byKind[s.kind] || 0) + s.minutes; });
  return { minutes: list.reduce((n, s) => n + s.minutes, 0), byKind, count: list.length };
}
export const fmtMinutes = (m: number) => (m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(m < 600 ? 1 : 0)} h`);

// ---------------- Workflows ----------------

export type CondField = 'from' | 'domain' | 'subject' | 'text' | 'category' | 'priority' | 'attachment' | 'external' | 'waiting' | 'unread';
export interface Condition { field: CondField; value: string }
export type ActionKind = 'flag' | 'read' | 'archive' | 'move' | 'assign' | 'task' | 'pin' | 'junk';
export interface WfAction { kind: ActionKind; value?: string }
export interface Workflow {
  id: string; name: string; description?: string; enabled: boolean; auto: boolean; match: 'all' | 'any';
  conditions: Condition[]; actions: WfAction[]; accountId?: string; runs: number; lastRun?: number;
}
export interface WfLog { at: number; workflow: string; count: number; actions: string; auto: boolean }

export const COND_LABEL: Record<CondField, string> = {
  from: 'Sender contains', domain: 'Sender domain is', subject: 'Subject contains', text: 'Subject or preview contains',
  category: 'Category is', priority: 'Priority at least', attachment: 'Has attachment', external: 'From outside my organisation',
  waiting: 'Waiting for reply (hours) ≥', unread: 'Is unread',
};
export const BOOL_FIELDS: CondField[] = ['attachment', 'external', 'unread'];
export const ACTION_LABEL: Record<ActionKind, string> = {
  flag: 'Flag', read: 'Mark as read', archive: 'Archive', move: 'Move to folder', assign: 'Assign to', task: 'Create task', pin: 'Pin to top', junk: 'Move to Junk',
};
/** Minutes of manual work one action replaces, for the time-saved ledger. */
const ACTION_MINUTES: Record<ActionKind, number> = { flag: 0.2, read: 0.1, archive: 0.2, move: 0.4, assign: 1, task: 1.5, pin: 0.2, junk: 0.3 };

export const WORKFLOW_TEMPLATES: Omit<Workflow, 'id' | 'runs'>[] = [
  {
    name: 'Invoices → Finance', description: 'Collect vendor invoices in one folder and create a payment task.', enabled: true, auto: false, match: 'any',
    conditions: [{ field: 'text', value: 'invoice, payment due, remittance, receipt' }],
    actions: [{ kind: 'move', value: 'Finance' }, { kind: 'task', value: 'Process invoice' }, { kind: 'assign', value: 'finance' }],
  },
  {
    name: 'Escalate overdue VIP & urgent mail', description: 'Anything urgent still unanswered after 4 hours is flagged and pinned.', enabled: true, auto: true, match: 'all',
    conditions: [{ field: 'priority', value: 'high' }, { field: 'waiting', value: '4' }],
    actions: [{ kind: 'flag' }, { kind: 'pin' }],
  },
  {
    name: 'Licence & renewal tracker', description: 'Licences, renewals and expiries become flagged tasks so nothing lapses.', enabled: true, auto: true, match: 'any',
    conditions: [{ field: 'subject', value: 'licence, license, renewal, expiring, expiry, subscription' }],
    actions: [{ kind: 'flag' }, { kind: 'task', value: 'Review renewal' }],
  },
  {
    name: 'Sales leads → Sales team', description: 'Demo, pricing and quote requests are assigned to Sales.', enabled: true, auto: false, match: 'any',
    conditions: [{ field: 'text', value: 'demo, pricing, quotation, quote, proposal, rfp' }],
    actions: [{ kind: 'assign', value: 'sales' }, { kind: 'flag' }],
  },
  {
    name: 'Newsletter declutter', description: 'Newsletters and promotions are marked read and archived.', enabled: false, auto: false, match: 'any',
    conditions: [{ field: 'category', value: 'newsletters' }, { field: 'category', value: 'promotions' }],
    actions: [{ kind: 'read' }, { kind: 'archive' }],
  },
  {
    name: 'Monitoring alerts → IT', description: 'System and monitoring notifications go to IT and are marked read.', enabled: false, auto: false, match: 'any',
    conditions: [{ field: 'text', value: 'monitoring, alert, outage, incident, voice minutes' }],
    actions: [{ kind: 'assign', value: 'it' }, { kind: 'read' }],
  },
];

export const getWorkflows = () => read<Workflow[]>('workflows', []);
export const saveWorkflows = (w: Workflow[]) => { write('workflows', w); changed(); };
export const getWfLog = () => read<WfLog[]>('wfLog', []);
const LEVEL_RANK: Record<Level, number> = { low: 0, normal: 1, high: 2, urgent: 3 };

export function matches(wf: Workflow, m: Item, account?: Account): boolean {
  if (wf.accountId && wf.accountId !== m.accountId) return false;
  const any = (v: string, hay: string) => v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).some((x) => hay.toLowerCase().includes(x));
  const test = (c: Condition): boolean => {
    const from = `${m.from[0]?.name || ''} ${m.from[0]?.email || ''}`;
    switch (c.field) {
      case 'from': return any(c.value, from);
      case 'domain': return c.value.split(',').map((x) => x.trim().toLowerCase().replace(/^@/, '')).includes(domainOf(m.from[0]?.email));
      case 'subject': return any(c.value, m.subject);
      case 'text': return any(c.value, `${m.subject} ${m.preview || ''}`);
      case 'category': return categorize(m) === c.value;
      case 'priority': return LEVEL_RANK[scorePriority(m, account).level] >= LEVEL_RANK[(c.value as Level) || 'high'];
      case 'attachment': return m.hasAttachments;
      case 'external': return analyzeSender(m, account).external;
      case 'waiting': { const s = slaFor(m, account, 1e9); return !!s && s.waitingHours >= (+c.value || 0); }
      case 'unread': return !m.seen;
    }
  };
  if (!wf.conditions.length) return false;
  return wf.match === 'all' ? wf.conditions.every(test) : wf.conditions.some(test);
}

export const describeAction = (a: WfAction) => `${ACTION_LABEL[a.kind]}${a.value ? ` ${a.kind === 'assign' ? teammate(a.value)?.name || a.value : `“${a.value}”`}` : ''}`;

/** Runs workflows over a set of emails. Each email is handled by a workflow once (remembered on the device). */
export async function runWorkflows(
  items: Item[], accounts: Account[], folders: Record<string, Folder[]>,
  opts: { only?: string; auto?: boolean } = {},
): Promise<{ handled: number; summary: string[]; errors: string[] }> {
  const wfs = getWorkflows().filter((w) => w.enabled && (!opts.only || w.id === opts.only) && (!opts.auto || w.auto));
  const done = new Set(read<string[]>('wfDone', []));
  const acc = (id: string) => accounts.find((a) => a.id === id);
  const summary: string[] = [];
  const errors: string[] = [];
  const gone = new Set<string>(); // moved away by an earlier workflow in this run
  let handled = 0;
  for (const wf of wfs) {
    const hits = items.filter((m) => !gone.has(itemKey(m, m.accountId)) && !done.has(`${wf.id}|${itemKey(m, m.accountId)}`) && matches(wf, m, acc(m.accountId)));
    if (!hits.length) continue;
    let minutes = 0;
    for (const m of hits) {
      const base = { accountId: m.accountId, folder: m.folder, uids: [m.uid] };
      try {
        for (const a of wf.actions) {
          if (a.kind === 'flag') await Mail.setFlags({ ...base, flagged: true });
          else if (a.kind === 'read') await Mail.setFlags({ ...base, seen: true });
          else if (a.kind === 'pin') { if (!isPinned(pinKey(m, m.accountId))) togglePin(pinKey(m, m.accountId)); }
          else if (a.kind === 'assign') assign(m, { assignee: a.value || 'me', status: 'open' });
          else if (a.kind === 'task') await addTask({ title: `${a.value || 'Follow up'}: ${m.subject}`, source: { accountId: m.accountId, folder: m.folder, uid: m.uid, subject: m.subject, from: m.from } });
          else {
            const fs = folders[m.accountId] || [];
            let target = a.kind === 'move' ? fs.find((f) => f.selectable && (f.fullName.toLowerCase() === (a.value || '').toLowerCase() || f.name.toLowerCase() === (a.value || '').toLowerCase()))?.fullName
              : roleFolder(fs, a.kind)?.fullName;
            if (!target && a.kind === 'move' && a.value) { await Mail.createFolder({ accountId: m.accountId, name: a.value }); target = a.value; }
            if (!target) throw new Error(`No ${a.kind === 'move' ? `folder “${a.value}”` : `${a.kind} folder`}`);
            if (target !== m.folder) { await Mail.moveMessages({ ...base, target }); gone.add(itemKey(m, m.accountId)); }
          }
          minutes += ACTION_MINUTES[a.kind];
        }
        done.add(`${wf.id}|${itemKey(m, m.accountId)}`);
        handled++;
      } catch (e) { errors.push(`${wf.name}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    summary.push(`${wf.name}: ${hits.length}`);
    const log: WfLog = { at: Date.now(), workflow: wf.name, count: hits.length, actions: wf.actions.map(describeAction).join(', '), auto: !!opts.auto };
    write('wfLog', [log, ...getWfLog()].slice(0, 200));
    saveWorkflows(getWorkflows().map((w) => (w.id === wf.id ? { ...w, runs: w.runs + hits.length, lastRun: Date.now() } : w)));
    logSaving('Workflows', minutes);
  }
  write('wfDone', [...done].slice(-3000));
  return { handled, summary, errors };
}
