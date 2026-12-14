// Small per-device stores kept in localStorage: contacts, templates and UI preferences.
import type { Address } from './mail';

function read<T>(key: string, def: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : def; } catch { return def; }
}
function write(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage full */ }
}

// ---------------- Contacts (autocomplete) ----------------

interface Contact { name?: string; email: string; score: number; last: number }

let contactCache: Record<string, Contact> | null = null;
const contacts = () => (contactCache ??= read<Record<string, Contact>>('contacts', {}));
let saveTimer: number | undefined;

/** Learn addresses. Weight: 1 for mail received, 3 for people you write to. */
export function learnContacts(list: Address[], weight = 1) {
  const c = contacts();
  for (const a of list) {
    const email = a.email?.trim().toLowerCase();
    if (!email || !email.includes('@') || /no-?reply|mailer-daemon|notifications?@/.test(email)) continue;
    const prev = c[email];
    c[email] = { email, name: a.name || prev?.name, score: (prev?.score ?? 0) + weight, last: Date.now() };
  }
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => write('contacts', c), 800);
}

export function learnFromAddressList(text: string) {
  const list = text.split(/[,;]/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    return m ? { name: m[1].trim() || undefined, email: m[2] } : { email: s };
  });
  learnContacts(list, 3);
}

export function suggestContacts(q: string, limit = 6): Contact[] {
  const s = q.trim().toLowerCase();
  if (s.length < 1) return [];
  return Object.values(contacts())
    .filter((c) => c.email.includes(s) || c.name?.toLowerCase().includes(s))
    .sort((a, b) => b.score - a.score || b.last - a.last)
    .slice(0, limit);
}

// ---------------- Templates ----------------

export interface Template { id: string; name: string; subject?: string; body: string }

const DEFAULT_TEMPLATES: Template[] = [
  { id: 't1', name: 'Thanks, received', body: 'Thank you for your email. I have received it and will get back to you shortly.' },
  { id: 't2', name: 'Follow up', body: 'I just wanted to follow up on my previous email. Please let me know if you need anything else from my side.' },
  { id: 't3', name: 'Meeting confirmation', body: 'Thanks for the invite. I confirm my availability for the meeting. Looking forward to it.' },
];

export const getTemplates = () => read<Template[]>('templates', DEFAULT_TEMPLATES);
export const saveTemplates = (t: Template[]) => write('templates', t);

// ---------------- Preferences ----------------

export type SwipeAction = 'archive' | 'delete' | 'read' | 'flag' | 'snooze' | 'none';

export interface Prefs { swipeLeft: SwipeAction; swipeRight: SwipeAction; undoSeconds: number; threads: boolean; appLock: boolean; smartTabs: boolean }

const DEFAULT_PREFS: Prefs = { swipeLeft: 'delete', swipeRight: 'archive', undoSeconds: 5, threads: true, appLock: false, smartTabs: true };
export const getPrefs = (): Prefs => ({ ...DEFAULT_PREFS, ...read<Partial<Prefs>>('prefs', {}) });
export const savePrefs = (p: Prefs) => write('prefs', p);

// ---------------- Verification codes ----------------

/** Finds a one-time code (OTP / verification code) in an email. */
export function findCode(text: string): string | null {
  if (!/code|otp|verif|passcode|pin|one[- ]time|security|login|sign[- ]?in|confirm/i.test(text)) return null;
  const near = text.match(/(?:code|otp|passcode|pin|verification)[^0-9A-Z]{0,40}\b([0-9]{4,8}|[A-Z0-9]{6,8})\b/i);
  if (near && /\d/.test(near[1])) return near[1];
  const lone = text.match(/\b(\d{6})\b/) || text.match(/\b(\d{3}[- ]\d{3})\b/);
  return lone ? lone[1].replace(/[- ]/, '') : null;
}

// ---------------- Signatures & snippets ----------------

export interface Signature { id: string; name: string; text: string }
export const getSignatures = () => read<Signature[]>('signatures', [
  { id: 's1', name: 'Short', text: 'Thanks,' },
  { id: 's2', name: 'Formal', text: 'Kind regards,' },
]);
export const saveSignatures = (s: Signature[]) => write('signatures', s);

export interface Snippet { key: string; text: string }
export const getSnippets = () => read<Snippet[]>('snippets', [
  { key: ';thx', text: 'Thank you for your email.' },
  { key: ';call', text: 'Feel free to call me if anything is unclear.' },
  { key: ';addr', text: '(set your address in Settings → Writing)' },
]);
export const saveSnippets = (s: Snippet[]) => write('snippets', s);

/** Expands a snippet key typed just before the cursor (followed by a space or newline). */
export function expandSnippet(text: string, cursor: number): { text: string; cursor: number } | null {
  const before = text.slice(0, cursor);
  const m = before.match(/(^|\s)(;[\w-]+)([ \n])$/);
  if (!m) return null;
  const sn = getSnippets().find((s) => s.key.toLowerCase() === m[2].toLowerCase());
  if (!sn) return null;
  const start = cursor - m[2].length - 1;
  const next = text.slice(0, start) + sn.text + m[3] + text.slice(cursor);
  return { text: next, cursor: start + sn.text.length + 1 };
}

// ---------------- Backup ----------------

export const LOCAL_BACKUP_KEYS = ['templates', 'prefs', 'signatures', 'snippets', 'contacts', 'pins', 'theme', 'alwaysImages', 'engine', 'automations', 'aiCats', 'autoDone'];
