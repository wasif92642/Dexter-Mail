import { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Mail, isDesktop, isNative, type Account, type Folder, type MessageHeader, type OutgoingMessage } from './lib/mail';
import { Drawer, type DrawerTool } from './components/Drawer';
import { MailList } from './components/MailList';
import { MessageView } from './components/MessageView';
import { ThreadView } from './components/ThreadView';
import { Compose, type Draft, type SendOptions } from './components/Compose';
import { AccountSetup } from './components/AccountSetup';
import { Settings, type SettingsPage } from './components/Settings';
import { NotifyCheck, Rules, Writing } from './components/SettingsExtra';
import { WebSearch } from './components/WebSearch';
import { Scheduled } from './components/Scheduled';
import { Tasks } from './components/Tasks';
import { Agenda } from './components/Agenda';
import { Briefing } from './components/Briefing';
import { AskInbox, AttachmentsHub, Cleanup, Snoozed } from './components/Tools';
import { Icon, type IconName } from './components/Icons';
import { getPrefs } from './lib/prefs';
import { roleFolder } from './lib/folders';
import { importConfig, takeImportNote } from './lib/config';
import { loadNotifyPrefs } from './lib/smart';
import { runAutomations } from './lib/automations';
import { errMsg } from './lib/util';
import { Insights } from './components/Insights';
import { TeamQueue, Workflows } from './components/Workspace';
import { PaneResizers } from './components/Resizer';
import { fetchInbox } from './lib/automations';
import { getWorkflows, runWorkflows } from './lib/enterprise';

export interface Selection { accountId: string | 'all'; folder: string; label: string }
export type Item = MessageHeader & { accountId: string; folder: string };

type Screen =
  | { kind: 'message'; item: Item }
  | { kind: 'thread'; items: Item[] }
  | { kind: 'compose'; draft: Draft }
  | { kind: 'account'; account?: Account }
  | { kind: 'settings' }
  | { kind: SettingsPage }
  | { kind: 'web'; q?: string }
  | { kind: 'scheduled' | 'snoozed' | 'attachments' | 'cleanup' | 'workflows' | 'team' }
  | { kind: 'ask'; q?: string };

type Tab = 'mail' | 'today' | 'insights' | 'tasks' | 'calendar';

export interface ToastAction { label: string; run(): void }
export type Toast = (msg: string, kind?: 'ok' | 'err', action?: ToastAction, ms?: number) => void;

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'mail', label: 'Mail', icon: 'inbox' },
  { id: 'today', label: 'Today', icon: 'sun' },
  { id: 'insights', label: 'Insights', icon: 'zap' },
  { id: 'tasks', label: 'Tasks', icon: 'tasks' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
];

export default function App() {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [folders, setFolders] = useState<Record<string, Folder[]>>({});
  const [sel, setSel] = useState<Selection>({ accountId: 'all', folder: 'INBOX', label: 'All Inboxes' });
  const [tab, setTab] = useState<Tab>('mail');
  const [stack, setStack] = useState<Screen[]>([]);
  const [drawer, setDrawer] = useState(false);
  const [toastMsg, setToastMsg] = useState<{ msg: string; kind: 'ok' | 'err'; action?: ToastAction } | null>(null);
  const [listKey, setListKey] = useState(0);
  const [locked, setLocked] = useState(() => !isDesktop && getPrefs().appLock);
  const toastTimer = useRef<number>();
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const hiddenAt = useRef(0);
  const importRef = useRef<HTMLInputElement>(null);

  const toast: Toast = useCallback((msg, kind = 'ok', action, ms) => {
    setToastMsg({ msg, kind, action });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(null), ms ?? (action ? 5000 : 3200));
  }, []);

  const push = useCallback((s: Screen) => setStack((st) => [...st, s]), []);
  const pop = useCallback(() => setStack((st) => st.slice(0, -1)), []);
  const refreshList = () => setListKey((k) => k + 1);

  const loadAccounts = useCallback(async () => {
    try {
      const { accounts } = await Mail.listAccounts();
      setAccounts(accounts);
      return accounts;
    } catch (e) {
      toast(errMsg(e), 'err');
      setAccounts([]);
      return [];
    }
  }, [toast]);

  const loadFolders = useCallback(async (accs: Account[]) => {
    await Promise.all(accs.map(async (a) => {
      try {
        const { folders } = await Mail.listFolders({ accountId: a.id });
        setFolders((f) => ({ ...f, [a.id]: folders }));
      } catch (e) {
        toast(`${a.label || a.email}: ${errMsg(e)}`, 'err');
      }
    }));
  }, [toast]);

  // ---------- app lock ----------
  const unlock = useCallback(async () => {
    const r = await Mail.authenticate({ reason: 'Unlock your mail' }).catch(() => ({ ok: true, available: false }));
    if (r.ok || !r.available) setLocked(false);
  }, []);
  useEffect(() => { if (locked) unlock(); }, [locked, unlock]);

  // ---------- startup ----------
  useEffect(() => {
    (async () => {
      const accs = await loadAccounts();
      loadFolders(accs);
      loadNotifyPrefs().catch(() => {});
      const note = takeImportNote();
      if (note) toast(note, 'ok', undefined, 6000);
      if (isNative || isDesktop) {
        Mail.requestNotificationPermission().catch(() => {});
        const launch = await Mail.getLaunchMessage().catch(() => ({} as Awaited<ReturnType<typeof Mail.getLaunchMessage>>));
        if (launch.accountId && launch.uid) openMessageRef.current({ accountId: launch.accountId, folder: launch.folder || 'INBOX', uid: launch.uid });
        if (launch.screen) openScreenRef.current(launch.screen);
        if (launch.share) handleShareRef.current();
      }
    })();
    const subs = [
      Mail.addListener('openMessage', (d) => { if (d.screen) openScreenRef.current(d.screen); else openMessageRef.current(d); }),
      Mail.addListener('share', () => handleShareRef.current()),
    ];
    return () => { subs.forEach((s) => s.then((h) => h.remove())); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openMessage(d: { accountId: string; folder: string; uid: number }) {
    const stub: Item = {
      accountId: d.accountId, folder: d.folder || 'INBOX', uid: d.uid, subject: '', from: [], to: [], cc: [],
      date: Date.now(), seen: true, flagged: false, answered: false, hasAttachments: false,
    };
    setTab('mail');
    setStack([{ kind: 'message', item: stub }]);
  }
  function openScreen(s: string) {
    if (s === 'tasks') { setStack([]); setTab('tasks'); }
    else if (s === 'briefing') { setStack([]); setTab('today'); }
    else if (s === 'calendar') { setStack([]); setTab('calendar'); }
    else if (s === 'compose') compose();
  }
  async function handleShare() {
    try {
      const sh = await Mail.getSharedContent();
      if (!sh.to && !sh.subject && !sh.text && !sh.files?.length) return;
      compose({ to: sh.to || '', cc: sh.cc || '', subject: sh.subject || '', body: sh.text || '', files: sh.files || [] });
    } catch (e) { toast(errMsg(e), 'err'); }
  }
  const openMessageRef = useRef(openMessage); openMessageRef.current = openMessage;
  const openScreenRef = useRef(openScreen); openScreenRef.current = openScreen;
  const handleShareRef = useRef(handleShare); handleShareRef.current = handleShare;

  // ---------- desktop: the background check found mail ----------
  useEffect(() => {
    if (!isDesktop || !accounts?.length) return;
    const sub = Mail.addListener('newMail', () => loadFolders(accounts));
    return () => { sub.then((h) => h.remove()); };
  }, [accounts, loadFolders]);

  // ---------- AI automations: on start and whenever the app comes back to the front ----------
  useEffect(() => {
    if (locked || !accounts?.length) return;
    const run = () => {
      if (document.hidden) return;
      runAutomations(accounts).then((r) => { if (r) toast(r, r.includes('stopped:') ? 'err' : 'ok', undefined, 5000); });
      // Workflows marked "Run automatically": on-device, no AI tokens; each email is handled once.
      if (getWorkflows().some((w) => w.enabled && w.auto)) {
        fetchInbox(accounts).then((items) => runWorkflows(items, accounts, foldersRef.current, { auto: true }))
          .then((r) => { if (r.handled) { toast(`Workflows handled ${r.handled} email${r.handled === 1 ? '' : 's'}`); refreshList(); } })
          .catch(() => {});
      }
    };
    run();
    document.addEventListener('visibilitychange', run);
    return () => document.removeEventListener('visibilitychange', run);
  }, [accounts, locked, toast]);

  // ---------- desktop: Escape goes back ----------
  useEffect(() => {
    if (!isDesktop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (drawer) return setDrawer(false);
      // Compose and account forms have their own close button, so a stray key never loses typed text.
      setStack((st) => (st.length && !['compose', 'account'].includes(st[st.length - 1].kind) ? st.slice(0, -1) : st));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);

  /** On the desktop the list stays visible, so opening another message replaces what is shown next to it. */
  const openFromList = (s: Screen) =>
    setStack((st) => (isDesktop && !st.some((x) => x.kind === 'compose' || x.kind === 'account') ? [s] : [...st, s]));

  // ---------- Android back button & lock on resume ----------
  useEffect(() => {
    if (!isNative) return;
    const h = CapApp.addListener('backButton', () => {
      if (drawer) return setDrawer(false);
      setStack((st) => {
        if (st.length) return st.slice(0, -1);
        if (tab !== 'mail') { setTab('mail'); return st; }
        CapApp.minimizeApp();
        return st;
      });
    });
    const s = CapApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) hiddenAt.current = Date.now();
      else if (getPrefs().appLock && hiddenAt.current && Date.now() - hiddenAt.current > 60_000) setLocked(true);
    });
    return () => { h.then((x) => x.remove()); s.then((x) => x.remove()); };
  }, [drawer, tab]);

  const top = stack[stack.length - 1];

  function compose(draft: Partial<Draft> = {}) {
    const accs = accounts || [];
    push({
      kind: 'compose',
      draft: { accountId: sel.accountId !== 'all' ? sel.accountId : accs[0]?.id, to: '', cc: '', bcc: '', subject: '', body: '', ...draft },
    });
  }

  /** Sends with an "Undo" window. On failure the draft is reopened so nothing is lost. */
  function queueSend(out: OutgoingMessage, draft: Draft, opts: SendOptions) {
    const secs = getPrefs().undoSeconds;
    const reallySend = async () => {
      if (secs) toast('Sending…');
      try {
        const { messageId } = await Mail.send(out);
        toast(opts.followupAt ? 'Sent · follow-up reminder set' : 'Message sent');
        if (opts.followupAt && messageId) {
          Mail.scheduleFollowup({ accountId: out.accountId, messageId, to: out.to, subject: out.subject, at: opts.followupAt }).catch(() => {});
        }
        if (opts.archiveOriginal && draft.origin) {
          const target = roleFolder(folders[draft.origin.accountId], 'archive');
          if (target) Mail.moveMessages({ ...draft.origin, uids: [draft.origin.uid], target: target.fullName }).catch(() => {});
        }
        refreshList();
      } catch (e) {
        toast(`Not sent: ${errMsg(e)}`, 'err', { label: 'Edit', run: () => push({ kind: 'compose', draft }) }, 8000);
      }
    };
    if (!secs) { reallySend(); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => { if (!cancelled) reallySend(); }, secs * 1000);
    toast(`Sending in ${secs}s…`, 'ok', {
      label: 'Undo',
      run: () => { cancelled = true; window.clearTimeout(timer); push({ kind: 'compose', draft }); },
    }, secs * 1000);
  }

  function draftFromOutgoing(m: OutgoingMessage): Draft {
    return {
      accountId: m.accountId, to: m.to, cc: m.cc || '', bcc: m.bcc || '', subject: m.subject, body: m.text, inReplyTo: m.inReplyTo, references: m.references,
      files: (m.attachments || []).map((a) => ({ ...a, size: Math.round(a.base64.length * 0.75) })), restored: true,
    };
  }

  function onTool(t: DrawerTool) {
    setDrawer(false);
    if (t === 'insights') { setStack([]); setTab('insights'); return; }
    push(t === 'web' ? { kind: 'web' } : { kind: t });
  }

  if (locked) {
    return (
      <div className="lock">
        <div className="welcome-logo">D</div>
        <h2>Dexter Mail is locked</h2>
        <button className="btn primary big" onClick={unlock}><Icon name="lock" size={18} /> Unlock</button>
      </div>
    );
  }

  if (accounts === null) return <div className="splash"><div className="welcome-logo pulse">D</div></div>;

  if (accounts.length === 0 && top?.kind !== 'account' && top?.kind !== 'settings') {
    return (
      <div className="welcome">
        <div className="welcome-logo">D</div>
        <h1>Dexter Mail</h1>
        <p>All your email accounts, tasks and calendar in one place — with an AI assistant built in.</p>
        <button className="btn primary big" onClick={() => push({ kind: 'account' })}>Add an email account</button>
        <button className="btn" onClick={() => importRef.current?.click()}>Import setup from a config file</button>
        <button className="btn ghost" onClick={() => push({ kind: 'settings' })}>Settings</button>
        <input ref={importRef} type="file" accept="application/json,.json" hidden
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importConfig(f).catch((x) => toast(errMsg(x), 'err')); }} />
        {toastMsg && <div className={`toast ${toastMsg.kind}`}><span className="grow">{toastMsg.msg}</span></div>}
        {stack.length > 0 && <div className="screen" style={{ zIndex: 30 }}>{renderScreen(stack[stack.length - 1])}</div>}
      </div>
    );
  }

  function renderScreen(s: Screen) {
    const accs = accounts!;
    switch (s.kind) {
      case 'message':
        return <MessageView item={s.item} accounts={accs} folders={folders[s.item.accountId] || []} onBack={pop}
          onCompose={(d) => compose(d)} onWebSearch={(q) => push({ kind: 'web', q })}
          onChanged={() => { refreshList(); loadFolders(accs); }} toast={toast} />;
      case 'thread':
        return <ThreadView items={s.items} onBack={pop} onOpen={(i) => push({ kind: 'message', item: i })} toast={toast} />;
      case 'compose':
        return <Compose draft={s.draft} accounts={accs} onClose={pop} onSend={queueSend} toast={toast} />;
      case 'account':
        return <AccountSetup account={s.account} onCancel={pop}
          onSaved={async () => { pop(); const a = await loadAccounts(); loadFolders(a); refreshList(); toast('Account saved'); }} />;
      case 'settings':
        return <Settings accounts={accs} onBack={pop} onEditAccount={(a) => push({ kind: 'account', account: a })} onAddAccount={() => push({ kind: 'account' })}
          onOpen={(p) => push({ kind: p })}
          onAccountsChanged={async () => { const a = await loadAccounts(); loadFolders(a); setSel({ accountId: 'all', folder: 'INBOX', label: 'All Inboxes' }); }} toast={toast} />;
      case 'notify': return <NotifyCheck accounts={accs} onBack={pop} toast={toast} />;
      case 'rules': return <Rules accounts={accs} onBack={pop} toast={toast} />;
      case 'writing': return <Writing onBack={pop} toast={toast} />;
      case 'web': return <WebSearch initial={s.q} onBack={pop} toast={toast} />;
      case 'scheduled':
        return <Scheduled accounts={accs} onBack={pop} toast={toast}
          onEdit={(m) => setStack((st) => [...st.slice(0, -1), { kind: 'compose', draft: draftFromOutgoing(m) }])} />;
      case 'snoozed': return <Snoozed accounts={accs} onBack={pop} toast={toast} />;
      case 'attachments': return <AttachmentsHub accounts={accs} onBack={pop} onOpenMail={(i) => push({ kind: 'message', item: i })} toast={toast} />;
      case 'cleanup': return <Cleanup accounts={accs} onBack={pop} toast={toast} />;
      case 'workflows': return <Workflows accounts={accs} folders={folders} onBack={pop} toast={toast} />;
      case 'team': return <TeamQueue onBack={pop} onOpenMail={(i) => push({ kind: 'message', item: i })} toast={toast} />;
      case 'ask': return <AskInbox accounts={accs} initial={s.q} onBack={pop} onOpenMail={(i) => push({ kind: 'message', item: i })} toast={toast} />;
    }
  }

  return (
    <div className={`app ${tab === 'insights' && !top ? 'wide-tab' : ''}`}>
      <div className="tab-pane" style={{ visibility: top && !isDesktop ? 'hidden' : undefined }}>
        <div className="tab-body" hidden={tab !== 'mail'}>
          <MailList
            key={`${sel.accountId}|${sel.folder}|${listKey}`}
            sel={sel}
            accounts={accounts}
            folders={folders}
            onMenu={() => setDrawer(true)}
            onOpen={(item) => openFromList({ kind: 'message', item })}
            onOpenThread={(items) => openFromList({ kind: 'thread', items })}
            onCompose={() => compose()}
            onWebSearch={(q) => push({ kind: 'web', q })}
            onFoldersChanged={() => loadFolders(accounts)}
            toast={toast}
            keysActive={tab === 'mail' && !drawer && !stack.some((x) => ['compose', 'account', 'settings', 'workflows', 'team'].includes(x.kind))}
          />
        </div>
        {tab === 'today' && (
          <div className="tab-body">
            <Briefing accounts={accounts} onOpen={(i) => push({ kind: 'message', item: i })} onGo={(t) => setTab(t === 'mail' ? 'mail' : t)}
              onScreen={(s) => push({ kind: s })} toast={toast} onMenu={() => setDrawer(true)}
              onCompose={compose} onAsk={(q) => push({ kind: 'ask', q })} />
          </div>
        )}
        {tab === 'insights' && (
          <div className="tab-body">
            <Insights accounts={accounts} folders={folders} onOpen={(i) => openFromList({ kind: 'message', item: i })}
              onScreen={(s) => push({ kind: s })} onAsk={(q) => push({ kind: 'ask', q })} toast={toast} onMenu={() => setDrawer(true)} />
          </div>
        )}
        {tab === 'tasks' && <div className="tab-body"><Tasks onOpenMail={(i) => push({ kind: 'message', item: i })} toast={toast} onMenu={() => setDrawer(true)} /></div>}
        {tab === 'calendar' && <div className="tab-body"><Agenda toast={toast} onMenu={() => setDrawer(true)} /></div>}

        <nav className="bottom-nav">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              <span className="bn-icon"><Icon name={t.icon} size={21} /></span>
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
      </div>

      <Drawer
        open={drawer}
        accounts={accounts}
        folders={folders}
        sel={sel}
        onClose={() => setDrawer(false)}
        onSelect={(s) => { setSel(s); setDrawer(false); setStack([]); setTab('mail'); }}
        onSettings={() => { setDrawer(false); push({ kind: 'settings' }); }}
        onAddAccount={() => { setDrawer(false); push({ kind: 'account' }); }}
        onTool={onTool}
        onRefreshFolders={() => loadFolders(accounts)}
      />

      {isDesktop && <PaneResizers />}
      {isDesktop && !top && tab !== 'insights' && <div className="empty-pane"><div className="welcome-logo">D</div><p className="muted">Select an email to read it here</p><p className="muted small">Press <kbd>?</kbd> for keyboard shortcuts · drag the dividers to resize</p></div>}

      {stack.map((s, i) => (
        <div className="screen" key={s.kind === 'message' ? `${i}:${s.item.accountId}:${s.item.folder}:${s.item.uid}` : `${i}:${s.kind}`} style={{ zIndex: 20 + i, display: i === stack.length - 1 ? undefined : 'none' }}>
          {renderScreen(s)}
        </div>
      ))}

      {toastMsg && (
        <div className={`toast ${toastMsg.kind} ${top ? '' : 'above-nav'}`} onClick={() => setToastMsg(null)}>
          <span className="grow">{toastMsg.msg}</span>
          {toastMsg.action && (
            <button className="toast-action" onClick={(e) => { e.stopPropagation(); toastMsg.action!.run(); setToastMsg(null); }}>{toastMsg.action.label}</button>
          )}
        </div>
      )}
    </div>
  );
}
