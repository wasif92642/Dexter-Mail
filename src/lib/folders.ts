// Many servers hold several folders for one purpose (e.g. "Sent", "Sent Items" and "INBOX.Sent"), because every
// mail program creates its own. One of them is picked as the main folder; the rest stay reachable, shown apart.
import type { Folder, FolderRole } from './mail';

const ROLE_ORDER: FolderRole[] = ['inbox', 'flagged', 'drafts', 'sent', 'archive', 'all', 'junk', 'trash'];

/** Higher is better: marked by the server, then holds the most mail, then closest to the top level. */
function better(a: Folder, b: Folder) {
  return Number(!!b.special) - Number(!!a.special) || Number(b.selectable) - Number(a.selectable) || b.total - a.total || a.depth - b.depth;
}

/** The folder used for a role (where sent mail, drafts and deleted mail go). */
export function roleFolder(folders: Folder[] | undefined, role: FolderRole): Folder | undefined {
  return (folders || []).filter((f) => f.role === role && f.selectable).sort(better)[0];
}

export interface FolderRow { folder: Folder; label: string; depth: number }

const separator = (f: Folder) => (f.depth > 0 ? f.fullName.charAt(f.fullName.length - f.name.length - 1) : '');

/** Full path for a nested folder, e.g. "Inbox / Sent". */
export function folderPath(f: Folder) {
  const sep = separator(f);
  if (!sep) return f.name;
  return f.fullName.split(sep).map((p) => (p.toUpperCase() === 'INBOX' ? 'Inbox' : p)).join(' / ');
}

export function organizeFolders(folders: Folder[]) {
  const primary = ROLE_ORDER.flatMap((r) => roleFolder(folders, r) || []);
  const taken = new Set(primary.map((f) => f.fullName));

  const duplicates: FolderRow[] = folders
    .filter((f) => f.role !== 'other' && !taken.has(f.fullName))
    .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || a.fullName.localeCompare(b.fullName))
    .map((folder) => ({ folder, label: folderPath(folder), depth: 0 }));

  // The user's own folders, as a tree. A folder is indented only under a parent that is listed right above it.
  const rows: FolderRow[] = [];
  const listed: Folder[] = [];
  for (const f of folders.filter((x) => x.role === 'other').sort((a, b) => a.fullName.localeCompare(b.fullName))) {
    const parents = listed.filter((p) => {
      const sep = separator(f);
      return sep && f.fullName.startsWith(p.fullName + sep);
    });
    const near = parents[parents.length - 1];
    const label = near ? f.fullName.slice(near.fullName.length + 1) : folderPath(f);
    rows.push({ folder: f, label, depth: parents.length });
    listed.push(f);
  }

  return {
    main: [...primary.map((folder) => ({ folder, label: folder.name, depth: 0 })), ...rows],
    duplicates,
  };
}
