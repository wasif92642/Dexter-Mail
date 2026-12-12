import { useState } from 'react';
import { Mail, accountLabel, type Account, type Folder, type FolderRole } from '../lib/mail';
import type { Selection } from '../App';
import { Icon, type IconName } from './Icons';

const ROLE_ICON: Record<FolderRole, IconName> = {
  inbox: 'inbox', sent: 'send', drafts: 'draft', trash: 'trash', junk: 'junk', archive: 'archive', all: 'layers', flagged: 'star', other: 'folder',
};
const ROLE_ORDER: FolderRole[] = ['inbox', 'flagged', 'drafts', 'sent', 'archive', 'all', 'junk', 'trash'];

export function sortFolders(fs: Folder[]) {
  const special = ROLE_ORDER.flatMap((r) => fs.filter((f) => f.role === r));
  const rest = fs.filter((f) => f.role === 'other').sort((a, b) => a.fullName.localeCompare(b.fullName));
  return [...special, ...rest];
}

interface Props {
  open: boolean;
  accounts: Account[];
  folders: Record<string, Folder[]>;
  sel: Selection;
  onClose(): void;
  onSelect(s: Selection): void;
  onSettings(): void;
  onAddAccount(): void;
  onTool(t: DrawerTool): void;
  onRefreshFolders(): void;
}

export type DrawerTool = 'snoozed' | 'scheduled' | 'attachments' | 'cleanup' | 'ask' | 'web';
const TOOLS: { id: DrawerTool; label: string; icon: IconName }[] = [
  { id: 'snoozed', label: 'Snoozed', icon: 'snooze' },
  { id: 'scheduled', label: 'Scheduled', icon: 'clock' },
  { id: 'attachments', label: 'Files', icon: 'clip' },
  { id: 'cleanup', label: 'Clean up inbox', icon: 'broom' },
  { id: 'ask', label: 'Ask your inbox', icon: 'question' },
  { id: 'web', label: 'Web search & research', icon: 'globe' },
];

export function Drawer({ open, accounts, folders, sel, onClose, onSelect, onSettings, onAddAccount, onTool, onRefreshFolders }: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const totalUnread = accounts.reduce((n, a) => n + (folders[a.id]?.find((f) => f.role === 'inbox')?.unread || 0), 0);

  async function newFolder(a: Account) {
    const name = prompt(`New folder in ${accountLabel(a)}:`);
    if (!name?.trim()) return;
    try { await Mail.createFolder({ accountId: a.id, name: name.trim() }); onRefreshFolders(); } catch (e) { alert(String(e)); }
  }

  return (
    <>
      <div className={`scrim ${open ? 'show' : ''}`} onClick={onClose} />
      <nav className={`drawer ${open ? 'open' : ''}`}>
        <div className="drawer-head">
          <div className="brand"><span className="brand-logo">D</span> <span className="grow">Dexter Mail</span>
            <button className="icon-btn sm" onClick={onSettings} aria-label="Settings"><Icon name="settings" size={20} /></button>
          </div>
        </div>
        <div className="drawer-scroll">
          <button className={`nav-item ${sel.accountId === 'all' ? 'active' : ''}`}
            onClick={() => onSelect({ accountId: 'all', folder: 'INBOX', label: 'All Inboxes' })}>
            <Icon name="layers" /> <span className="grow">All Inboxes</span>
            {totalUnread > 0 && <span className="badge">{totalUnread}</span>}
          </button>

          {accounts.map((a) => {
            const fs = sortFolders(folders[a.id] || []);
            const isCollapsed = collapsed[a.id];
            return (
              <div key={a.id} className="acct-block">
                <button className="acct-head" onClick={() => setCollapsed((c) => ({ ...c, [a.id]: !c[a.id] }))}>
                  <span className="acct-dot" style={{ background: a.color }} />
                  <span className="grow ellipsis">
                    <b>{accountLabel(a)}</b>
                    <small>{a.email}</small>
                  </span>
                  <span className={`chev ${isCollapsed ? '' : 'down'}`}>›</span>
                </button>
                {!isCollapsed && (
                  <>
                    {fs.length === 0 && <div className="muted pad-s">Loading folders…</div>}
                    {fs.map((f) => (
                      <button key={f.fullName}
                        disabled={!f.selectable}
                        className={`nav-item folder ${sel.accountId === a.id && sel.folder === f.fullName ? 'active' : ''}`}
                        style={{ paddingLeft: 20 + f.depth * 16 }}
                        onClick={() => onSelect({ accountId: a.id, folder: f.fullName, label: f.name })}>
                        <Icon name={ROLE_ICON[f.role]} size={19} />
                        <span className="grow ellipsis">{f.name}</span>
                        {f.unread > 0 && f.role !== 'sent' && f.role !== 'trash' && <span className="count">{f.unread}</span>}
                      </button>
                    ))}
                    <button className="nav-item folder subtle" style={{ paddingLeft: 20 }} onClick={() => newFolder(a)}>
                      <Icon name="plus" size={18} /> <span className="grow">New folder</span>
                    </button>
                  </>
                )}
              </div>
            );
          })}

          <div className="drawer-label">Tools</div>
          {TOOLS.map((t) => (
            <button key={t.id} className="nav-item" onClick={() => onTool(t.id)}><Icon name={t.icon} size={20} /> <span className="grow">{t.label}</span></button>
          ))}
          <div className="drawer-label">More</div>
          <button className="nav-item" onClick={onAddAccount}><Icon name="plus" size={20} /> Add account</button>
          <button className="nav-item" onClick={onSettings}><Icon name="settings" size={20} /> Settings</button>
        </div>
      </nav>
    </>
  );
}
