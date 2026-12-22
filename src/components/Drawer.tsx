import { useEffect, useState } from 'react';
import { Mail, accountLabel, type Account, type Folder, type FolderRole } from '../lib/mail';
import type { Selection } from '../App';
import { askText } from '../lib/dialog';
import { organizeFolders, type FolderRow } from '../lib/folders';
import { Icon, type IconName } from './Icons';
import { isDesktop } from '../lib/platform';
import { getLayout, onLayout, toggleSidebar } from '../lib/layout';
import { getAssignments } from '../lib/enterprise';

const ROLE_ICON: Record<FolderRole, IconName> = {
  inbox: 'inbox', sent: 'send', drafts: 'draft', trash: 'trash', junk: 'junk', archive: 'archive', all: 'layers', flagged: 'star', other: 'folder',
};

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

export type DrawerTool = 'snoozed' | 'scheduled' | 'attachments' | 'cleanup' | 'ask' | 'web' | 'insights' | 'workflows' | 'team';
const WORKSPACE: { id: DrawerTool; label: string; icon: IconName }[] = [
  { id: 'insights', label: 'Insights & SLA', icon: 'zap' },
  { id: 'workflows', label: 'Workflows', icon: 'filter' },
  { id: 'team', label: 'Team queue', icon: 'users' },
];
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
  const [showMore, setShowMore] = useState<Record<string, boolean>>({});
  const [hidden, setHidden] = useState(getLayout().sideHidden);
  useEffect(() => onLayout((l) => setHidden(l.sideHidden)), []);
  const teamOpen = Object.values(getAssignments()).filter((a) => a.status !== 'done').length;
  const totalUnread = accounts.reduce((n, a) => n + (folders[a.id]?.find((f) => f.role === 'inbox')?.unread || 0), 0);

  async function newFolder(a: Account) {
    const name = await askText(`New folder in ${accountLabel(a)}`, { ok: 'Create' });
    if (!name?.trim()) return;
    try { await Mail.createFolder({ accountId: a.id, name: name.trim() }); onRefreshFolders(); } catch (e) { alert(String(e)); }
  }

  return (
    <>
      <div className={`scrim ${open ? 'show' : ''}`} onClick={onClose} />
      <nav className={`drawer ${open ? 'open' : ''}`}>
        <div className="drawer-head">
          <div className="brand"><span className="brand-logo">D</span> <span className="grow">Dexter Mail</span>
            <button className="icon-btn sm" onClick={onSettings} aria-label="Settings" title="Settings"><Icon name="settings" size={20} /></button>
            {isDesktop && (
              <button className="icon-btn sm side-toggle" onClick={() => { toggleSidebar(); onClose(); }} title={hidden ? 'Keep sidebar open ( [ )' : 'Hide sidebar ( [ )'} aria-label={hidden ? 'Keep sidebar open' : 'Hide sidebar'}>
                <Icon name={hidden ? 'pin' : 'back'} size={18} />
              </button>
            )}
          </div>
        </div>
        <div className="drawer-scroll">
          <button className={`nav-item ${sel.accountId === 'all' ? 'active' : ''}`}
            onClick={() => onSelect({ accountId: 'all', folder: 'INBOX', label: 'All Inboxes' })}>
            <Icon name="layers" /> <span className="grow">All Inboxes</span>
            {totalUnread > 0 && <span className="badge">{totalUnread}</span>}
          </button>

          {accounts.map((a) => {
            const { main, duplicates } = organizeFolders(folders[a.id] || []);
            const isCollapsed = collapsed[a.id];
            const isActive = (f: Folder) => sel.accountId === a.id && sel.folder === f.fullName;
            const openMore = showMore[a.id] ?? duplicates.some((r) => isActive(r.folder));
            const row = ({ folder: f, label, depth }: FolderRow) => (
              <button key={f.fullName}
                disabled={!f.selectable}
                className={`nav-item folder ${isActive(f) ? 'active' : ''}`}
                title={`${label}${f.unread ? ` · ${f.unread} unread` : ''}${f.total ? ` · ${f.total} total` : ''}`}
                style={{ paddingLeft: 20 + depth * 16 }}
                onClick={() => onSelect({ accountId: a.id, folder: f.fullName, label })}>
                <Icon name={ROLE_ICON[f.role]} size={19} />
                <span className="grow folder-name">{label}</span>
                {f.unread > 0 && f.role !== 'sent' && f.role !== 'trash' && <span className="count">{f.unread}</span>}
              </button>
            );
            return (
              <div key={a.id} className="acct-block">
                <button className="acct-head" title={`${accountLabel(a)} · ${a.email}`} onClick={() => setCollapsed((c) => ({ ...c, [a.id]: !c[a.id] }))}>
                  <span className="acct-dot" style={{ background: a.color }} />
                  <span className="grow ellipsis">
                    <b>{accountLabel(a)}</b>
                    <small>{a.email}</small>
                  </span>
                  <span className={`chev ${isCollapsed ? '' : 'down'}`}>›</span>
                </button>
                {!isCollapsed && (
                  <>
                    {main.length === 0 && <div className="muted pad-s">Loading folders…</div>}
                    {main.map(row)}
                    {duplicates.length > 0 && (
                      <>
                        <button className="nav-item folder subtle" style={{ paddingLeft: 20 }} onClick={() => setShowMore((m) => ({ ...m, [a.id]: !openMore }))}>
                          <span className={`chev ${openMore ? 'down' : ''}`}>›</span> <span className="grow">Duplicate folders ({duplicates.length})</span>
                        </button>
                        {openMore && duplicates.map(row)}
                      </>
                    )}
                    <button className="nav-item folder subtle" style={{ paddingLeft: 20 }} onClick={() => newFolder(a)}>
                      <Icon name="plus" size={18} /> <span className="grow">New folder</span>
                    </button>
                  </>
                )}
              </div>
            );
          })}

          <div className="drawer-label">Workspace</div>
          {WORKSPACE.map((t) => (
            <button key={t.id} className="nav-item" onClick={() => onTool(t.id)}><Icon name={t.icon} size={20} /> <span className="grow">{t.label}</span>
              {t.id === 'team' && teamOpen > 0 && <span className="count">{teamOpen}</span>}
            </button>
          ))}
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
