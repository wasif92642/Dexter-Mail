// Whole-app setup as one password-protected file that both the phone and the desktop app can export and import.
// Account passwords never pass through here: the native layer adds them when sealing and keeps them when opening.
import { Mail, type Account } from './mail';
import { askText } from './dialog';
import { LOCAL_BACKUP_KEYS } from './prefs';

const SECURE_KEYS = ['tasks', 'rules', 'notify_prefs', 'ai_config', 'events'];
const MIN_PASSWORD = 8;
const NOTE_KEY = 'importNote';

interface Payload {
  local: Record<string, string>;
  secure: Record<string, string>;
  sync?: { enabled: boolean; intervalMinutes: number; realtime: boolean };
  briefing?: { enabled: boolean; hour: number; minute: number };
}

const parse = <T,>(s: string | null | undefined, def: T): T => {
  try { return s ? (JSON.parse(s) as T) : def; } catch { return def; }
};

/** Returns false if the user cancelled. */
export async function exportConfig(): Promise<boolean> {
  const first = await askText('Password for the config file', {
    password: true, ok: 'Next',
    hint: `The file holds your email passwords and AI keys, encrypted with this password. At least ${MIN_PASSWORD} characters. It cannot be recovered if you forget it.`,
  });
  if (first === null) return false;
  if (first.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters`);
  const second = await askText('Type the password again', { password: true, ok: 'Export' });
  if (second === null) return false;
  if (second !== first) throw new Error('The two passwords do not match');

  const payload: Payload = { local: {}, secure: {} };
  for (const k of LOCAL_BACKUP_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) payload.local[k] = v;
  }
  for (const key of SECURE_KEYS) {
    const { value } = await Mail.secureGet({ key });
    if (value) payload.secure[key] = value;
  }
  payload.sync = await Mail.getSyncSettings();
  payload.briefing = await Mail.getBriefing();

  const { data } = await Mail.sealConfig({ passphrase: first, payload: JSON.stringify(payload) });
  await Mail.shareFile({ name: `dexter-config-${new Date().toISOString().slice(0, 10)}.json`, text: data });
  return true;
}

/** Joins two JSON lists; on the same key the imported entry wins. */
function mergeList(current: string | null | undefined, incoming: string | undefined, key: (x: any) => string): string | undefined {
  if (!incoming) return undefined;
  const map = new Map<string, unknown>();
  for (const x of parse<any[]>(current, [])) map.set(key(x), x);
  for (const x of parse<any[]>(incoming, [])) map.set(key(x), x);
  return JSON.stringify([...map.values()]);
}

/** Imports a config file (or an older unencrypted backup). Returns false if the user cancelled. */
export async function importConfig(file: File): Promise<boolean> {
  const text = await file.text();
  const head = parse<any>(text, null);
  if (!head || head.app !== 'Dexter Mail') throw new Error('Not a Dexter Mail config file');
  if (head.kind !== 'config') return importLegacy(head);

  const passphrase = await askText('Password of this config file', { password: true, ok: 'Import' });
  if (passphrase === null) return false;
  const res = await Mail.openConfig({ passphrase, data: text });
  const p = parse<Payload>(res.payload, { local: {}, secure: {} });

  // Accounts that already exist here keep their id, so references in tasks and rules follow them.
  const remap = (json?: string) => Object.entries(res.idMap).reduce((s, [from, to]) => s?.split(from).join(to), json);

  for (const [k, v] of Object.entries(p.local || {})) {
    if (!LOCAL_BACKUP_KEYS.includes(k)) continue;
    const cur = localStorage.getItem(k);
    let next: string | undefined = remap(v);
    if (k === 'templates' || k === 'signatures') next = mergeList(cur, next, (x) => x.id);
    else if (k === 'snippets') next = mergeList(cur, next, (x) => x.key);
    else if (k === 'contacts' || k === 'aiCats') next = JSON.stringify({ ...parse<object>(cur, {}), ...parse<object>(next, {}) });
    else if (k === 'pins') next = JSON.stringify([...new Set([...parse<string[]>(next, []), ...parse<string[]>(cur, [])])]);
    if (next !== undefined) localStorage.setItem(k, next);
  }

  for (const key of SECURE_KEYS) {
    let v = remap(p.secure?.[key]);
    if (!v) continue;
    if (key === 'tasks' || key === 'rules' || key === 'events') v = mergeList((await Mail.secureGet({ key })).value, v, (x) => String(x.id))!;
    await Mail.secureSet({ key, value: v });
    if (key === 'tasks') {
      for (const t of parse<any[]>(v, [])) if (!t.done && t.due > Date.now()) await Mail.scheduleReminder({ id: t.id, at: t.due });
    }
  }
  if (p.sync) await Mail.setSyncSettings(p.sync);
  if (p.briefing) await Mail.setBriefing(p.briefing);

  const { added, updated } = res.accounts;
  finish(`Setup imported: ${added} account${added === 1 ? '' : 's'} added, ${updated} updated`);
  return true;
}

/** Backups made by version 1.2/1.3: no passwords, no AI keys. */
async function importLegacy(b: any): Promise<boolean> {
  Object.entries(b.local || {}).forEach(([k, v]) => { if (LOCAL_BACKUP_KEYS.includes(k) && typeof v === 'string') localStorage.setItem(k, v); });
  for (const [k, v] of Object.entries(b.secure || {})) if (SECURE_KEYS.includes(k) && typeof v === 'string') await Mail.secureSet({ key: k, value: v });
  const current = parse<any>((await Mail.secureGet({ key: 'ai_config' })).value, {});
  if (b.ai) await Mail.secureSet({ key: 'ai_config', value: JSON.stringify({ ...current, ...b.ai, keys: current.keys || {} }) });
  const { accounts } = await Mail.listAccounts();
  let added = 0;
  for (const a of (b.accounts || []) as Account[]) {
    if (accounts.some((x) => x.email === a.email)) continue;
    await Mail.saveAccount({ account: { ...a, password: '' }, test: false });
    added++;
  }
  finish(added ? `Restored. Enter the password for ${added} restored account${added > 1 ? 's' : ''} in Settings.` : 'Backup restored');
  return true;
}

/** Reload so every cached setting is read again; the message is shown after the restart. */
function finish(note: string) {
  sessionStorage.setItem(NOTE_KEY, note);
  location.reload();
}

export function takeImportNote(): string | null {
  const n = sessionStorage.getItem(NOTE_KEY);
  sessionStorage.removeItem(NOTE_KEY);
  return n;
}
