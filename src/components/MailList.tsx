import { useEffect, useMemo, useRef, useState } from 'react';
import { Mail, accountLabel, fmtAddr, isDesktop, type Account, type Folder } from '../lib/mail';
import { roleFolder } from '../lib/folders';
import type { Item, Selection, Toast } from '../App';
import { avatarColor, errMsg, fmtDate, initials } from '../lib/util';
import { getPrefs, learnContacts, type SwipeAction } from '../lib/prefs';
import { CATEGORY_LABEL, categorize, groupThreads, isPinned, isVip, needsReply, pinKey, setAiCategory, type Category } from '../lib/smart';
import { AI_OFF, aiAllows, aiReady, classifyEmails, loadAiConfig } from '../ai/ai';
import { useAiConfig } from '../ai/useAiConfig';
import { Icon, type IconName } from './Icons';
import { TimeSheet } from './SnoozeSheet';
import { Empty, Sheet } from './ui';
import { LEVEL_META, analyzeSender, fmtWait, getAssignments, getEnterpriseSettings, getTeam, itemKey, onEnterpriseChanged, scorePriority, slaFor } from '../lib/enterprise';
import { toggleSidebar } from '../lib/layout';

const PAGE = 40;

interface Props {
  sel: Selection;
  accounts: Account[];
  folders: Record<string, Folder[]>;
  onMenu(): void;
  onOpen(i: Item): void;
  onOpenThread(items: Item[]): void;
  onCompose(): void;
  onWebSearch(q: string): void;
  onFoldersChanged(): void;
  toast: Toast;
  /** Desktop keyboard shortcuts are live (mail tab in front, nothing being typed elsewhere). */
  keysActive?: boolean;
}

type Action = 'read' | 'unread' | 'flag' | 'delete' | 'archive' | 'junk';
type Tab = 'all' | 'priority' | 'important' | 'reply' | 'overdue' | 'assigned' | Category | 'unread' | 'flagged' | 'attach';

const SWIPE_META: Record<Exclude<SwipeAction, 'none'>, { icon: IconName; color: string; label: string }> = {
  delete: { icon: 'trash', color: '#ef4444', label: 'Delete' },
  archive: { icon: 'archive', color: '#10b981', label: 'Archive' },
  read: { icon: 'mailOpen', color: '#0ea5e9', label: 'Read / unread' },
  flag: { icon: 'star', color: '#f59e0b', label: 'Flag' },
  snooze: { icon: 'snooze', color: '#8b5cf6', label: 'Snooze' },
};

const cacheKey = (s: Selection) => `list:${s.accountId}:${s.folder}`;

const SHORTCUTS: [string, string][] = [
  ['j / ↓', 'Next email'], ['k / ↑', 'Previous email'], ['e', 'Archive'], ['# / Del', 'Delete'], ['s', 'Flag / unflag'],
  ['u', 'Read / unread'], ['h', 'Snooze'], ['x', 'Select'], ['c', 'Compose'], ['/', 'Search'], ['1 – 9', 'Switch filter'],
  ['[', 'Show / hide sidebar'], ['Esc', 'Close reading pane'], ['?', 'This help'],
];

export function MailList({ sel, accounts, folders, onMenu, onOpen, onOpenThread, onCompose, onWebSearch, onFoldersChanged, toast, keysActive }: Props) {
  const [items, setItems] = useState<Item[]>(() => {
    try { return JSON.parse(localStorage.getItem(cacheKey(sel)) || '[]'); } catch { return []; }
  });
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Item[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<Tab>('all');
  const [pull, setPull] = useState(0);
  const [snoozing, setSnoozing] = useState<Item[] | null>(null);
  const [sorting, setSorting] = useState(false);
  const [, force] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => onEnterpriseChanged(() => force((x) => x + 1)), []);
  const ent = getEnterpriseSettings();
  const assignments = getAssignments();
  const team = getTeam();
  const prefs = useMemo(getPrefs, []);
  const offsets = useRef<Record<string, number>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const touchY = useRef<number | null>(null);

  const targets = useMemo(
    () => (sel.accountId === 'all' ? accounts.map((a) => ({ accountId: a.id, folder: 'INBOX' })) : [{ accountId: sel.accountId, folder: sel.folder }]),
    [sel, accounts],
  );
  const accountById = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, a])), [accounts]);
  const keyOf = (i: Item) => `${i.accountId}:${i.folder}:${i.uid}`;
  const roleOf = (i: Item) => folders[i.accountId]?.find((f) => f.fullName === i.folder)?.role ?? '';
  const isInboxView = sel.accountId === 'all' || folders[sel.accountId]?.find((f) => f.fullName === sel.folder)?.role === 'inbox';
  const showSmart = prefs.smartTabs && isInboxView;
  const aiCfg = useAiConfig();
  const canAiSort = sel.accountId === 'all' ? accounts.some((a) => aiAllows(aiCfg, a.id)) : aiAllows(aiCfg, sel.accountId);

  async function load(reset: boolean) {
    if (loading) return;
    setLoading(true);
    if (reset) offsets.current = {};
    try {
      let more = false;
      const batches = await Promise.all(targets.map(async (t) => {
        const off = offsets.current[t.accountId] ?? 0;
        try {
          const { messages, total } = await Mail.listMessages({ ...t, offset: off, limit: PAGE });
          offsets.current[t.accountId] = off + messages.length;
          if (off + messages.length < total) more = true;
          return messages.map((m) => ({ ...m, ...t }));
        } catch (e) {
          toast(`${accountLabel(accountById[t.accountId])}: ${errMsg(e)}`, 'err');
          return [];
        }
      }));
      const fresh = batches.flat();
      fresh.forEach((m) => learnContacts(m.from));
      setItems((prev) => {
        const merged = reset ? fresh : [...prev, ...fresh.filter((f) => !prev.some((p) => keyOf(p) === keyOf(f)))];
        merged.sort((a, b) => b.date - a.date);
        if (reset) { try { localStorage.setItem(cacheKey(sel), JSON.stringify(merged.slice(0, 60))); } catch { /* quota */ } }
        return merged;
      });
      setHasMore(more);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const reload = useRef(load);
  reload.current = load;
  useEffect(() => {
    if (!isDesktop) return;
    const sub = Mail.addListener('newMail', () => reload.current(true));
    return () => { sub.then((h) => h.remove()); };
  }, []);

  async function runSearch(q: string) {
    if (!q.trim()) { setResults(null); return; }
    setLoading(true);
    try {
      const res = await Promise.all(targets.map(async (t) => {
        try {
          const { messages } = await Mail.search({ ...t, query: q.trim(), limit: 100 });
          return messages.map((m) => ({ ...m, ...t }));
        } catch (e) { toast(errMsg(e), 'err'); return []; }
      }));
      setResults(res.flat().sort((a, b) => b.date - a.date));
    } finally { setLoading(false); }
  }

  function onScroll(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    if (!results && hasMore && !loading && el.scrollTop + el.clientHeight > el.scrollHeight - 500) load(false);
  }

  // Pull-to-refresh
  const onTouchStart = (e: React.TouchEvent) => { if (scroller.current?.scrollTop === 0) touchY.current = e.touches[0].clientY; };
  const onTouchMove = (e: React.TouchEvent) => {
    if (touchY.current === null) return;
    const d = e.touches[0].clientY - touchY.current;
    setPull(d > 0 ? Math.min(d / 2, 80) : 0);
  };
  const onTouchEnd = () => {
    if (pull > 60) { load(true); onFoldersChanged(); }
    touchY.current = null;
    setPull(0);
  };

  // ---- Actions ----
  async function apply(list: Item[], action: Action) {
    const groups = new Map<string, Item[]>();
    list.forEach((i) => { const k = `${i.accountId}\u0000${i.folder}`; groups.set(k, [...(groups.get(k) || []), i]); });
    const keys = new Set(list.map(keyOf));
    const flagTo = !list.every((i) => i.flagged);
    const removes = action === 'delete' || action === 'archive' || action === 'junk';
    const update = (arr: Item[]) => removes ? arr.filter((i) => !keys.has(keyOf(i)))
      : arr.map((i) => !keys.has(keyOf(i)) ? i : action === 'flag' ? { ...i, flagged: flagTo } : { ...i, seen: action === 'read' });
    const before = items;
    setItems(update);
    setResults((r) => (r ? update(r) : r));
    setSelected(new Set());
    try {
      for (const [k, group] of groups) {
        const [accountId, folder] = k.split('\u0000');
        const uids = group.map((i) => i.uid);
        if (action === 'read' || action === 'unread') await Mail.setFlags({ accountId, folder, uids, seen: action === 'read' });
        else if (action === 'flag') await Mail.setFlags({ accountId, folder, uids, flagged: flagTo });
        else if (action === 'delete') await Mail.deleteMessages({ accountId, folder, uids });
        else {
          const target = roleFolder(folders[accountId], action);
          if (!target) throw new Error(`No ${action} folder found for this account`);
          await Mail.moveMessages({ accountId, folder, uids, target: target.fullName });
        }
      }
      if (removes) toast(`${list.length > 1 ? `${list.length} messages` : 'Message'} ${action === 'delete' ? 'deleted' : action === 'archive' ? 'archived' : 'moved to Junk'}`);
      onFoldersChanged();
    } catch (e) {
      toast(errMsg(e), 'err');
      setItems(before);
    }
  }

  async function snoozeItems(list: Item[], until: number) {
    setSnoozing(null);
    setSelected(new Set());
    const keys = new Set(list.map(keyOf));
    setItems((arr) => arr.filter((i) => !keys.has(keyOf(i))));
    try {
      for (const i of list) await Mail.snooze({ accountId: i.accountId, folder: i.folder, uid: i.uid, until });
      toast(`Snoozed until ${new Date(until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`);
    } catch (e) { toast(errMsg(e), 'err'); load(true); }
  }

  function swipe(i: Item, dir: 'left' | 'right') {
    const a = dir === 'left' ? prefs.swipeLeft : prefs.swipeRight;
    if (a === 'none') return;
    if (a === 'snooze') return setSnoozing([i]);
    apply([i], a === 'read' ? (i.seen ? 'unread' : 'read') : a);
  }

  async function markAllRead() {
    if (!confirm(`Mark everything in ${sel.label} as read?`)) return;
    try {
      let n = 0;
      for (const t of targets) n += (await Mail.markAllRead(t)).count;
      setItems((arr) => arr.map((i) => ({ ...i, seen: true })));
      toast(n ? `Marked ${n} as read` : 'Everything is already read');
      onFoldersChanged();
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  async function aiSort() {
    const cfg = await loadAiConfig();
    if (!aiReady(cfg)) return toast('Add an AI key in Settings → AI', 'err');
    setSorting(true);
    try {
      const batch = items.filter((i) => i.messageId && aiAllows(cfg, i.accountId)).slice(0, 60);
      if (!batch.length) return toast(items.some((i) => !aiAllows(cfg, i.accountId)) ? AI_OFF : 'Nothing to sort', 'err');
      const res = await classifyEmails(batch.map((m, i) => ({ i, from: fmtAddr(m.from[0]) + ` <${m.from[0]?.email}>`, subject: m.subject, preview: m.preview })));
      Object.entries(res).forEach(([i, c]) => {
        const m = batch[+i];
        if (m?.messageId && ['people', 'updates', 'newsletters', 'promotions'].includes(c)) setAiCategory(m.messageId, c as Category);
      });
      force((x) => x + 1);
      toast('Inbox sorted with AI');
    } catch (e) { toast(errMsg(e), 'err'); } finally { setSorting(false); }
  }

  const all = items.concat(results ?? []);
  const selItems = all.filter((i, idx) => selected.has(keyOf(i)) && all.findIndex((x) => keyOf(x) === keyOf(i)) === idx);
  const toggle = (i: Item) => setSelected((s) => { const n = new Set(s); n.has(keyOf(i)) ? n.delete(keyOf(i)) : n.add(keyOf(i)); return n; });

  const matchTab = (i: Item): boolean => {
    switch (tab) {
      case 'all': return true;
      case 'unread': return !i.seen;
      case 'flagged': return i.flagged;
      case 'attach': return i.hasAttachments;
      case 'important': return i.flagged || isVip(i.from[0]?.email) || isPinned(pinKey(i, i.accountId)) || (!i.seen && needsReply(i, accountById[i.accountId]));
      case 'reply': return needsReply(i, accountById[i.accountId]);
      case 'priority': { const l = scorePriority(i, accountById[i.accountId]).level; return l === 'urgent' || l === 'high'; }
      case 'overdue': return slaFor(i, accountById[i.accountId], ent.slaHours)?.state === 'overdue';
      case 'assigned': return !!assignments[itemKey(i, i.accountId)] && assignments[itemKey(i, i.accountId)].status !== 'done';
      default: return categorize(i) === tab;
    }
  };
  const filtered = (results ?? items).filter(matchTab);
  // Pinned first
  const byPriority = tab === 'priority' ? [...filtered].sort((a, b) => scorePriority(b, accountById[b.accountId]).score - scorePriority(a, accountById[a.accountId]).score) : filtered;
  const pinnedFirst = [...byPriority].sort((a, b) => Number(isPinned(pinKey(b, b.accountId))) - Number(isPinned(pinKey(a, a.accountId))));
  const groups: Item[][] = prefs.threads && !results ? groupThreads(pinnedFirst) : pinnedFirst.map((i) => [i]);

  const counts = useMemo(() => {
    const c: Partial<Record<Tab, number>> = {};
    for (const i of items) {
      if (!i.seen) {
        c.unread = (c.unread || 0) + 1;
        const cat = categorize(i);
        c[cat] = (c[cat] || 0) + 1;
      }
      if (needsReply(i, accountById[i.accountId])) c.reply = (c.reply || 0) + 1;
      const lv = scorePriority(i, accountById[i.accountId]).level;
      if (lv === 'urgent' || lv === 'high') c.priority = (c.priority || 0) + 1;
      if (slaFor(i, accountById[i.accountId], ent.slaHours)?.state === 'overdue') c.overdue = (c.overdue || 0) + 1;
      const as = assignments[itemKey(i, i.accountId)];
      if (as && as.status !== 'done') c.assigned = (c.assigned || 0) + 1;
    }
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, sorting]);

  const selecting = selected.size > 0;
  const tabs: { id: Tab; label: string; icon?: IconName }[] = [
    { id: 'all', label: 'All' },
    ...(showSmart ? [
      { id: 'priority' as Tab, label: 'Priority', icon: 'zap' as IconName },
      { id: 'reply' as Tab, label: 'Needs reply', icon: 'reply' as IconName },
      { id: 'overdue' as Tab, label: 'Overdue', icon: 'clock' as IconName },
      { id: 'assigned' as Tab, label: 'Assigned', icon: 'users' as IconName },
      { id: 'important' as Tab, label: 'Important', icon: 'star' as IconName },
      { id: 'people' as Tab, label: CATEGORY_LABEL.people, icon: 'users' as IconName },
      { id: 'updates' as Tab, label: CATEGORY_LABEL.updates, icon: 'bell' as IconName },
      { id: 'newsletters' as Tab, label: CATEGORY_LABEL.newsletters, icon: 'file' as IconName },
      { id: 'promotions' as Tab, label: CATEGORY_LABEL.promotions, icon: 'tag' as IconName },
    ] : []),
    { id: 'unread', label: 'Unread' },
    { id: 'flagged', label: 'Flagged' },
    { id: 'attach', label: 'Attachments' },
  ];

  // ---- Desktop keyboard shortcuts (Gmail/Outlook style) ----
  const onKeyRef = useRef<(e: KeyboardEvent) => void>();
  onKeyRef.current = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .sheet-wrap')) return;
      const gs = groups, cur = cursor, chosen = selItems, multi = selecting;
      const flat = gs.map((g) => g[0]);
      const idx = flat.findIndex((x) => keyOf(x) === cur);
      const current = idx >= 0 ? flat[idx] : undefined;
      const targetsOf = () => (multi ? chosen : current ? [current] : []);
      const go = (d: number) => {
        const n = flat[Math.max(0, Math.min(flat.length - 1, idx + d))];
        if (!n) return;
        setCursor(keyOf(n));
        const g = gs.find((x) => keyOf(x[0]) === keyOf(n))!;
        if (g.length > 1) onOpenThread(g); else onOpen(n);
        document.querySelector(`[data-key="${CSS.escape(keyOf(n))}"]`)?.scrollIntoView({ block: 'nearest' });
      };
      const k = e.key;
      if (k === 'j' || k === 'ArrowDown') go(idx < 0 ? 0 : 1);
      else if (k === 'k' || k === 'ArrowUp') go(idx < 0 ? 0 : -1);
      else if (k === '/') searchRef.current?.focus();
      else if (k === 'c') onCompose();
      else if (k === '[') toggleSidebar();
      else if (k === '?') setHelp(true);
      else if (k === 'x' && current) toggle(current);
      else if (k === 'e' && targetsOf().length) apply(targetsOf(), 'archive');
      else if ((k === '#' || k === 'Delete') && targetsOf().length) apply(targetsOf(), 'delete');
      else if (k === 's' && targetsOf().length) apply(targetsOf(), 'flag');
      else if (k === 'u' && targetsOf().length) apply(targetsOf(), targetsOf().every((i) => i.seen) ? 'unread' : 'read');
      else if (k === 'h' && targetsOf().length) setSnoozing(targetsOf());
      else if (/^[1-9]$/.test(k) && tabs[+k - 1]) setTab(tabs[+k - 1].id);
      else return;
      e.preventDefault();
  };
  useEffect(() => {
    if (!isDesktop || !keysActive) return;
    const onKey = (e: KeyboardEvent) => onKeyRef.current?.(e);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [keysActive]);

  return (
    <div className="pane">
      {selecting ? (
        <header className="topbar selecting">
          <button className="icon-btn" onClick={() => setSelected(new Set())}><Icon name="close" /></button>
          <div className="title">{selected.size} selected</div>
          <button className="icon-btn" title="Select all" onClick={() => setSelected(new Set(groups.flat().map(keyOf)))}><Icon name="checkCircle" /></button>
          <button className="icon-btn" title="Read/unread" onClick={() => apply(selItems, selItems.every((i) => i.seen) ? 'unread' : 'read')}><Icon name="mailOpen" /></button>
          <button className="icon-btn" title="Snooze" onClick={() => setSnoozing(selItems)}><Icon name="snooze" /></button>
          <button className="icon-btn" title="Archive" onClick={() => apply(selItems, 'archive')}><Icon name="archive" /></button>
          <button className="icon-btn" title="Delete" onClick={() => apply(selItems, 'delete')}><Icon name="trash" /></button>
        </header>
      ) : (
        <div className="search-head">
          <div className={`search-pill ${searching ? 'active' : ''}`}>
            {searching
              ? <button className="icon-btn sm" onClick={() => { setSearching(false); setQuery(''); setResults(null); }}><Icon name="back" /></button>
              : <button className="icon-btn sm" onClick={onMenu} aria-label="Menu"><Icon name="menu" /></button>}
            <input ref={searchRef} placeholder={`Search in ${sel.label}`} value={query} onFocus={() => setSearching(true)}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && runSearch(query)} enterKeyHint="search" />
            {searching && query
              ? <button className="icon-btn sm" onClick={() => runSearch(query)}><Icon name="search" /></button>
              : <button className="icon-btn sm" onClick={() => { load(true); onFoldersChanged(); }} aria-label="Refresh"><Icon name="refresh" className={loading ? 'spin' : ''} /></button>}
            {!searching && (
              <button className="acct-avatar" onClick={onMenu} style={{ background: sel.accountId === 'all' ? 'linear-gradient(135deg,#6366f1,#a855f7)' : accountById[sel.accountId]?.color }}>
                {sel.accountId === 'all' ? <Icon name="layers" size={16} /> : initials({ name: accountLabel(accountById[sel.accountId]), email: '' })}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="chips" onWheel={(e) => { if (isDesktop && Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY; }}>
        {tabs.map((t) => (
          <button key={t.id} className={`chip ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
            {t.icon && <Icon name={t.icon} size={14} />}{t.label}
            {!!counts[t.id] && <span className="chip-count">{counts[t.id]}</span>}
          </button>
        ))}
        {showSmart && canAiSort && <button className="chip ai" disabled={sorting} onClick={aiSort}><Icon name="sparkle" size={14} /> {sorting ? 'Sorting…' : 'AI sort'}</button>}
        {!results && <button className="chip" onClick={markAllRead}><Icon name="check" size={14} /> Mark all read</button>}
        {results && query && <button className="chip" onClick={() => onWebSearch(query)}><Icon name="globe" size={14} /> Web</button>}
      </div>

      <div className="list" ref={scroller} onScroll={onScroll} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
        <div className="pull" style={{ height: pull }}>{pull > 0 && <Icon name="refresh" style={{ transform: `rotate(${pull * 4}deg)` }} />}</div>
        <div className="list-title">
          <b>{sel.label}</b>
          <span className="muted">{sel.accountId === 'all' ? `${accounts.length} account${accounts.length === 1 ? '' : 's'}` : accountLabel(accountById[sel.accountId])}</span>
        </div>
        {results && <div className="list-note">{results.length} result{results.length === 1 ? '' : 's'} for “{query}”</div>}
        {groups.map((g) => {
          const i = g[0];
          const acc = accountById[i.accountId];
          const sender = ['sent', 'drafts'].includes(roleOf(i)) ? i.to[0] : i.from[0];
          const isSel = selected.has(keyOf(i));
          const unread = g.some((x) => !x.seen);
          const pinned = isPinned(pinKey(i, i.accountId));
          const vip = isVip(i.from[0]?.email);
          const pr = scorePriority(i, acc);
          const sla = slaFor(i, acc, ent.slaHours);
          const asg = assignments[itemKey(i, i.accountId)];
          const mate = asg && asg.status !== 'done' ? team.find((t) => t.id === asg.assignee) : undefined;
          const ext = ent.externalTag && analyzeSender(i, acc).external && categorize(i) === 'people';
          const names = g.length > 1 ? [...new Set(g.map((x) => fmtAddr(x.from[0]).split(' ')[0]))].slice(0, 3).join(', ') : fmtAddr(sender);
          return (
            <SwipeRow key={keyOf(i)} className={`row ${unread ? 'unread' : ''} ${isSel ? 'selected' : ''} ${cursor === keyOf(i) ? 'cursor' : ''}`}
              left={selecting ? 'none' : prefs.swipeLeft} right={selecting ? 'none' : prefs.swipeRight}
              onSwipe={(d) => swipe(i, d)} dataKey={keyOf(i)}
              onClick={() => {
                if (selecting) return toggle(i);
                setCursor(keyOf(i));
                if (g.length > 1) return onOpenThread(g);
                onOpen(i);
                const mark = (arr: Item[]) => arr.map((x) => (keyOf(x) === keyOf(i) ? { ...x, seen: true } : x));
                setItems(mark);
                setResults((r) => (r ? mark(r) : r));
              }} onLongPress={() => toggle(i)}>
              <div className="avatar" style={{ background: isSel ? 'var(--accent)' : avatarColor(sender?.email || '') }}
                onClick={(e) => { e.stopPropagation(); toggle(i); }}>
                {isSel ? <Icon name="check" size={20} /> : initials(sender)}
              </div>
              <div className="row-main">
                <div className="row-top">
                  <span className="from ellipsis">{names || '(unknown)'}</span>
                  {g.length > 1 && <span className="thread-count">{g.length}</span>}
                  {vip && <Icon name="star" size={13} className="vip" />}
                  <span className="date">{fmtDate(i.date)}</span>
                </div>
                <div className="subject ellipsis">{i.subject || '(no subject)'}</div>
                {(pr.level === 'urgent' || pr.level === 'high' || (sla && sla.state !== 'ok') || mate || ext) && (
                  <div className="tag-row">
                    {(pr.level === 'urgent' || pr.level === 'high') && <span className="prio-pill" title={pr.reasons.join(' · ')} style={{ '--c': LEVEL_META[pr.level].color } as React.CSSProperties}>{LEVEL_META[pr.level].label}</span>}
                    {sla && sla.state !== 'ok' && <span className={`sla-pill ${sla.state}`} title="Waiting for your reply"><Icon name="clock" size={11} /> {sla.state === 'overdue' ? 'Overdue' : 'Due'} {fmtWait(sla.waitingHours)}</span>}
                    {ext && <span className="ext-pill">EXT</span>}
                    {mate && <span className="assignee" title={`Assigned to ${mate.name}`}><span style={{ background: mate.color }}>{initials({ name: mate.name, email: '' })}</span>{mate.name}</span>}
                  </div>
                )}
                <div className="row-bottom">
                  {sel.accountId === 'all' && acc && <span className="acct-tag" style={{ color: acc.color, background: `${acc.color}1f` }}>{accountLabel(acc)}</span>}
                  <span className="preview ellipsis">{i.preview || ''}</span>
                  {pinned && <Icon name="pin" size={14} className="pinned" />}
                  {i.answered && <Icon name="reply" size={14} />}
                  {i.hasAttachments && <Icon name="clip" size={14} />}
                  {i.flagged && <Icon name="star" size={14} className="flag" />}
                </div>
              </div>
            </SwipeRow>
          );
        })}
        {!loading && groups.length === 0 && (
          <Empty icon={tab === 'all' && !results ? 'inbox' : 'search'} title={results ? 'No results' : tab === 'all' ? 'Inbox zero 🎉' : 'Nothing here'}
            text={results ? 'Try different words.' : tab === 'all' ? 'You are all caught up.' : 'No messages in this view.'} />
        )}
        {loading && <div className="list-loading"><div className="spinner sm" /></div>}
        <div style={{ height: 120 }} />
      </div>

      {!selecting && (
        <button className="fab" onClick={onCompose}><Icon name="pen" /> <span>Compose</span></button>
      )}

      {help && (
        <Sheet title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <div className="shortcuts">
            {SHORTCUTS.map(([k, v]) => <div key={k}><kbd>{k}</kbd><span>{v}</span></div>)}
          </div>
        </Sheet>
      )}
      {snoozing && <TimeSheet title={`Snooze ${snoozing.length > 1 ? `${snoozing.length} emails` : 'until…'}`} onClose={() => setSnoozing(null)} onPick={(at) => snoozeItems(snoozing, at)} />}
    </div>
  );
}

/** Row with long-press to select and horizontal swipe actions. */
function SwipeRow({ onLongPress, onClick, onSwipe, left, right, children, className, dataKey }: {
  onLongPress(): void; onClick(): void; onSwipe(d: 'left' | 'right'): void; dataKey?: string;
  left: SwipeAction; right: SwipeAction; children: React.ReactNode; className: string;
}) {
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState<0 | 1 | -1>(0);
  const t = useRef<number>();
  const fired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const mode = useRef<'none' | 'swipe' | 'scroll'>('none');
  const width = useRef(360);
  const THRESHOLD = 0.3;

  const onStart = (e: React.TouchEvent) => {
    fired.current = false;
    start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    mode.current = 'none';
    width.current = (e.currentTarget as HTMLElement).offsetWidth || 360;
    t.current = window.setTimeout(() => { fired.current = true; navigator.vibrate?.(20); onLongPress(); }, 450);
  };
  const onMove = (e: React.TouchEvent) => {
    if (!start.current) return;
    const x = e.touches[0].clientX - start.current.x;
    const y = e.touches[0].clientY - start.current.y;
    if (Math.abs(x) > 8 || Math.abs(y) > 8) window.clearTimeout(t.current);
    if (mode.current === 'none') {
      if (Math.abs(x) > 12 && Math.abs(x) > Math.abs(y) * 1.5) mode.current = 'swipe';
      else if (Math.abs(y) > 10) mode.current = 'scroll';
    }
    if (mode.current === 'swipe') {
      e.stopPropagation();
      if ((x > 0 && right === 'none') || (x < 0 && left === 'none')) return setDx(0);
      setDx(x);
    }
  };
  const onEnd = () => {
    window.clearTimeout(t.current);
    if (mode.current === 'swipe') {
      fired.current = true;
      if (Math.abs(dx) > width.current * THRESHOLD) {
        const dir = dx > 0 ? 1 : -1;
        const act = dir > 0 ? right : left;
        navigator.vibrate?.(15);
        if (act === 'snooze') { setDx(0); onSwipe(dir > 0 ? 'right' : 'left'); }
        else {
          setLeaving(dir);
          setTimeout(() => { onSwipe(dir > 0 ? 'right' : 'left'); setLeaving(0); setDx(0); }, 180);
        }
      } else setDx(0);
    }
    start.current = null;
  };

  const act = dx > 0 ? right : left;
  const meta = act !== 'none' && dx !== 0 ? SWIPE_META[act] : null;
  const passed = Math.abs(dx) > width.current * THRESHOLD;
  const offset = leaving ? leaving * width.current : dx;

  return (
    <div className="swipe-wrap" data-key={dataKey}>
      {meta && (
        <div className={`swipe-bg ${dx > 0 ? 'right' : 'left'}`} style={{ background: meta.color, opacity: passed ? 1 : 0.7 }}>
          <Icon name={meta.icon} style={{ transform: passed ? 'scale(1.2)' : undefined, transition: 'transform .15s' }} />
          <span>{meta.label}</span>
        </div>
      )}
      <div className={className}
        style={{ transform: offset ? `translateX(${offset}px)` : undefined, transition: start.current ? 'none' : 'transform .18s ease-out' }}
        onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd}
        onContextMenu={(e) => { e.preventDefault(); if (isDesktop) onLongPress(); }}
        onClick={() => { if (!fired.current) onClick(); }}>
        {children}
      </div>
    </div>
  );
}
