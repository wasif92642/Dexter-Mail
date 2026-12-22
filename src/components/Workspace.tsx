// Workflows (if-this-then-that automation over the inbox) and the team queue (assigned emails).
import { useEffect, useState } from 'react';
import { accountLabel, fmtAddr, type Account, type Folder } from '../lib/mail';
import type { Item, Toast } from '../App';
import { avatarColor, errMsg, fmtDate, initials } from '../lib/util';
import { fetchInbox } from '../lib/automations';
import { CATEGORY_LABEL } from '../lib/smart';
import {
  ACTION_LABEL, BOOL_FIELDS, COND_LABEL, LEVEL_META, WORKFLOW_TEMPLATES, assign, describeAction, getAssignments, getEnterpriseSettings,
  getTeam, getWfLog, getWorkflows, matches, onEnterpriseChanged, runWorkflows, saveEnterpriseSettings, saveTeam, saveWorkflows,
  type ActionKind, type CondField, type Status, type Teammate, type Workflow,
} from '../lib/enterprise';
import { Icon } from './Icons';
import { AiDots, Empty, Header, Toggle } from './ui';

const PALETTE = ['#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#22c55e', '#a855f7', '#ef4444'];
const DEFAULT_NAMES: Record<string, [string, string]> = { finance: ['Finance team', 'Finance'], sales: ['Sales team', 'Sales'], it: ['IT support', 'IT'] };

/** Workflows can assign to a teammate that doesn't exist yet (from a template): add a placeholder. */
function ensureTeammates(wf: Pick<Workflow, 'actions'>) {
  const team = getTeam();
  const missing = wf.actions.filter((a) => a.kind === 'assign' && a.value && !team.some((t) => t.id === a.value)).map((a) => a.value!);
  if (!missing.length) return;
  saveTeam([...team, ...[...new Set(missing)].map((id, i) => ({
    id, name: DEFAULT_NAMES[id]?.[0] || id, role: DEFAULT_NAMES[id]?.[1] || 'Team', email: '', color: PALETTE[(team.length + i) % PALETTE.length],
  }))]);
}

export function Workflows({ accounts, folders, onBack, toast }: { accounts: Account[]; folders: Record<string, Folder[]>; onBack(): void; toast: Toast }) {
  const [list, setList] = useState<Workflow[]>(getWorkflows);
  const [edit, setEdit] = useState<Workflow | null>(null);
  const [mail, setMail] = useState<Item[] | null>(null);
  const [running, setRunning] = useState('');
  const [tab, setTab] = useState<'mine' | 'templates' | 'log'>(() => (getWorkflows().length ? 'mine' : 'templates'));

  useEffect(() => {
    fetchInbox(accounts).then(setMail).catch(() => setMail([]));
    return onEnterpriseChanged(() => setList(getWorkflows()));
  }, [accounts]);

  const persist = (l: Workflow[]) => { setList(l); saveWorkflows(l); };
  const acc = (id: string) => accounts.find((a) => a.id === id);
  const hitsOf = (wf: Workflow) => (mail || []).filter((m) => matches(wf, m, acc(m.accountId)));

  function addTemplate(t: typeof WORKFLOW_TEMPLATES[number]) {
    ensureTeammates(t);
    const wf: Workflow = { ...t, id: 'w' + Date.now().toString(36), runs: 0 };
    persist([...list, wf]);
    setTab('mine');
    toast(`Added “${t.name}”`);
  }

  function save() {
    if (!edit) return;
    if (!edit.name.trim()) return toast('Give the workflow a name', 'err');
    if (!edit.conditions.length || edit.conditions.some((c) => !BOOL_FIELDS.includes(c.field) && !c.value.trim())) return toast('Fill in every condition', 'err');
    if (!edit.actions.length) return toast('Add at least one action', 'err');
    ensureTeammates(edit);
    persist(list.some((w) => w.id === edit.id) ? list.map((w) => (w.id === edit.id ? edit : w)) : [...list, edit]);
    setEdit(null);
    toast('Workflow saved');
  }

  async function run(wf?: Workflow) {
    if (!mail) return;
    setRunning(wf?.id || 'all');
    try {
      const r = await runWorkflows(mail, accounts, folders, { only: wf?.id });
      toast(r.errors.length ? r.errors[0] : r.handled ? `Handled ${r.handled} email${r.handled === 1 ? '' : 's'}` : 'No new emails matched', r.errors.length ? 'err' : 'ok');
      setMail(await fetchInbox(accounts));
    } catch (e) { toast(errMsg(e), 'err'); } finally { setRunning(''); }
  }

  const blank = (): Workflow => ({ id: 'w' + Date.now().toString(36), name: '', enabled: true, auto: false, match: 'all', conditions: [{ field: 'subject', value: '' }], actions: [{ kind: 'flag' }], runs: 0 });
  const team = getTeam();
  const allFolders = [...new Set(Object.values(folders).flat().filter((f) => f.selectable && f.role === 'other').map((f) => f.fullName))];

  if (edit) {
    const setCond = (i: number, patch: Partial<Workflow['conditions'][number]>) => setEdit({ ...edit, conditions: edit.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
    const setAct = (i: number, patch: Partial<Workflow['actions'][number]>) => setEdit({ ...edit, actions: edit.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
    const preview = hitsOf(edit);
    return (
      <div className="screen-inner">
        <Header title={list.some((w) => w.id === edit.id) ? 'Edit workflow' : 'New workflow'} onBack={() => setEdit(null)}>
          <button className="btn primary sm send-btn" onClick={save}>Save</button>
        </Header>
        <div className="form-scroll">
          <div className="form-card form-stack">
            <label className="lbl">Name</label>
            <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Route purchase orders" />
            <label className="lbl">Account</label>
            <select value={edit.accountId || ''} onChange={(e) => setEdit({ ...edit, accountId: e.target.value || undefined })}>
              <option value="">All accounts</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
            </select>
          </div>

          <div className="form-card form-stack">
            <div className="row-inline"><b className="grow">When</b>
              <div className="segmented sm">
                <button className={edit.match === 'all' ? 'on' : ''} onClick={() => setEdit({ ...edit, match: 'all' })}>all match</button>
                <button className={edit.match === 'any' ? 'on' : ''} onClick={() => setEdit({ ...edit, match: 'any' })}>any matches</button>
              </div>
            </div>
            {edit.conditions.map((c, i) => (
              <div key={i} className="wf-line">
                <select value={c.field} onChange={(e) => setCond(i, { field: e.target.value as CondField, value: '' })}>
                  {Object.entries(COND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                {c.field === 'category' ? (
                  <select value={c.value} onChange={(e) => setCond(i, { value: e.target.value })}>
                    <option value="">Choose…</option>
                    {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                ) : c.field === 'priority' ? (
                  <select value={c.value} onChange={(e) => setCond(i, { value: e.target.value })}>
                    <option value="">Choose…</option>
                    {Object.entries(LEVEL_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                ) : BOOL_FIELDS.includes(c.field) ? <span className="muted small grow">yes</span> : (
                  <input value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} type={c.field === 'waiting' ? 'number' : 'text'}
                    placeholder={c.field === 'domain' ? 'vendor.com, partner.org' : c.field === 'waiting' ? '4' : 'words, comma = any of'} autoCapitalize="off" />
                )}
                <button className="icon-btn sm" aria-label="Remove condition" onClick={() => setEdit({ ...edit, conditions: edit.conditions.filter((_, j) => j !== i) })}><Icon name="close" size={16} /></button>
              </div>
            ))}
            <button className="link small" style={{ textAlign: 'left' }} onClick={() => setEdit({ ...edit, conditions: [...edit.conditions, { field: 'subject', value: '' }] })}>+ Add condition</button>
          </div>

          <div className="form-card form-stack">
            <b>Then</b>
            {edit.actions.map((a, i) => (
              <div key={i} className="wf-line">
                <select value={a.kind} onChange={(e) => setAct(i, { kind: e.target.value as ActionKind, value: undefined })}>
                  {Object.entries(ACTION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                {a.kind === 'assign' ? (
                  <select value={a.value || ''} onChange={(e) => setAct(i, { value: e.target.value })}>
                    <option value="">Choose…</option>
                    {team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                ) : a.kind === 'move' ? (
                  <>
                    <input list="wf-folders" value={a.value || ''} onChange={(e) => setAct(i, { value: e.target.value })} placeholder="Folder name" />
                    <datalist id="wf-folders">{allFolders.map((f) => <option key={f} value={f} />)}</datalist>
                  </>
                ) : a.kind === 'task' ? (
                  <input value={a.value || ''} onChange={(e) => setAct(i, { value: e.target.value })} placeholder="Task prefix, e.g. Follow up" />
                ) : <span className="grow" />}
                <button className="icon-btn sm" aria-label="Remove action" onClick={() => setEdit({ ...edit, actions: edit.actions.filter((_, j) => j !== i) })}><Icon name="close" size={16} /></button>
              </div>
            ))}
            <button className="link small" style={{ textAlign: 'left' }} onClick={() => setEdit({ ...edit, actions: [...edit.actions, { kind: 'flag' }] })}>+ Add action</button>
            <Toggle label="Run automatically" hint="Runs when the app opens and when new mail arrives" checked={edit.auto} onChange={(auto) => setEdit({ ...edit, auto })} />
          </div>

          <div className="form-card">
            <b>Test on your inbox</b>
            <p className="muted small">{mail ? `${preview.length} of ${mail.length} recent emails match right now.` : 'Loading…'}</p>
            {preview.slice(0, 5).map((m) => (
              <div key={`${m.accountId}:${m.uid}`} className="mini-mail compact-row">
                <div className="avatar sm" style={{ background: avatarColor(m.from[0]?.email || '') }}>{initials(m.from[0])}</div>
                <div className="grow"><b className="small ellipsis block">{fmtAddr(m.from[0])}</b><span className="small muted ellipsis block">{m.subject}</span></div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const log = getWfLog();
  return (
    <div className="screen-inner">
      <Header title="Workflows" sub="Automate routing, assignment and follow-ups" onBack={onBack}>
        <button className="icon-btn" title="Run all now" disabled={!!running || !mail} onClick={() => run()}><Icon name="zap" /></button>
        <button className="icon-btn" title="New workflow" onClick={() => setEdit(blank())}><Icon name="plus" /></button>
      </Header>
      <div className="scroll">
        <div className="m16">
          <div className="segmented">
            <button className={tab === 'mine' ? 'on' : ''} onClick={() => setTab('mine')}>My workflows ({list.length})</button>
            <button className={tab === 'templates' ? 'on' : ''} onClick={() => setTab('templates')}>Templates</button>
            <button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>History</button>
          </div>
        </div>

        {tab === 'mine' && (
          <>
            {list.length === 0 && <Empty icon="zap" title="No workflows yet" text="Start from a template or build your own if-this-then-that rule."><button className="btn primary" onClick={() => setTab('templates')}>Browse templates</button></Empty>}
            {list.map((wf) => {
              const hits = mail ? hitsOf(wf).length : null;
              return (
                <div key={wf.id} className={`card wf-card ${wf.enabled ? '' : 'off'}`}>
                  <div className="wf-head">
                    <span className="saver-icon"><Icon name="zap" size={18} /></span>
                    <div className="grow">
                      <b>{wf.name}</b>
                      <div className="muted small">{wf.auto ? 'Automatic' : 'Manual'} · {wf.runs} handled{wf.lastRun ? ` · last ${fmtDate(wf.lastRun)}` : ''}{wf.accountId ? ` · ${accountLabel(acc(wf.accountId))}` : ''}</div>
                    </div>
                    <input type="checkbox" className="switch" checked={wf.enabled} aria-label="Enabled"
                      onChange={(e) => persist(list.map((w) => (w.id === wf.id ? { ...w, enabled: e.target.checked } : w)))} />
                  </div>
                  <div className="wf-flow">
                    <span className="wf-when">{wf.match === 'all' ? 'When all' : 'When any'}</span>
                    {wf.conditions.map((c, i) => <span key={i} className="chip sm">{COND_LABEL[c.field]}{c.value ? `: ${c.field === 'priority' ? LEVEL_META[c.value as keyof typeof LEVEL_META]?.label : c.field === 'category' ? CATEGORY_LABEL[c.value as keyof typeof CATEGORY_LABEL] : c.value}` : ''}</span>)}
                    <Icon name="back" size={14} style={{ transform: 'rotate(180deg)' }} className="muted" />
                    {wf.actions.map((a, i) => <span key={i} className="chip sm ai">{describeAction(a)}</span>)}
                  </div>
                  <div className="row-actions">
                    <span className="muted small grow">{hits === null ? '' : `${hits} matching now`}</span>
                    <button className="btn sm ghost" onClick={() => setEdit(wf)}>Edit</button>
                    <button className="btn sm ghost danger" onClick={() => { if (confirm(`Delete “${wf.name}”?`)) persist(list.filter((w) => w.id !== wf.id)); }}>Delete</button>
                    <button className="btn sm" disabled={!!running || !wf.enabled || !mail} onClick={() => run(wf)}>{running === wf.id ? <AiDots /> : 'Run now'}</button>
                  </div>
                </div>
              );
            })}
          </>
        )}

        {tab === 'templates' && WORKFLOW_TEMPLATES.map((t) => (
          <div key={t.name} className="card wf-card">
            <div className="wf-head">
              <span className="saver-icon"><Icon name="sparkle" size={18} /></span>
              <div className="grow"><b>{t.name}</b><div className="muted small">{t.description}</div></div>
              <button className="btn sm primary" disabled={list.some((w) => w.name === t.name)} onClick={() => addTemplate(t)}>{list.some((w) => w.name === t.name) ? 'Added' : 'Add'}</button>
            </div>
            <div className="wf-flow">
              {t.actions.map((a, i) => <span key={i} className="chip sm ai">{ACTION_LABEL[a.kind]}{a.value ? ` · ${DEFAULT_NAMES[a.value]?.[0] || a.value}` : ''}</span>)}
            </div>
          </div>
        ))}

        {tab === 'log' && (
          <div className="card list-card m16">
            {log.length === 0 && <div className="pad-card muted">No runs yet.</div>}
            {log.slice(0, 50).map((l, i) => (
              <div key={i} className="mini-mail">
                <div className="grow"><b className="small">{l.workflow}</b><div className="muted small">{l.count} email{l.count === 1 ? '' : 's'} · {l.actions}</div></div>
                <span className="date">{fmtDate(l.at)}{l.auto ? ' · auto' : ''}</span>
              </div>
            ))}
          </div>
        )}
        <div style={{ height: 40 }} />
      </div>
    </div>
  );
}

const STATUS_LABEL: Record<Status, string> = { open: 'Open', pending: 'Waiting', done: 'Done' };

export function TeamQueue({ onBack, onOpenMail, toast }: { onBack(): void; onOpenMail(i: Item): void; toast: Toast }) {
  const [, force] = useState(0);
  const [who, setWho] = useState<string>('all');
  const [status, setStatus] = useState<Status | 'all'>('open');
  const [adding, setAdding] = useState(false);
  const [mate, setMate] = useState<Teammate>({ id: '', name: '', email: '', role: '', color: PALETTE[0] });
  const [settings, setSettings] = useState(getEnterpriseSettings);
  useEffect(() => onEnterpriseChanged(() => force((x) => x + 1)), []);

  const team = getTeam();
  const all = Object.entries(getAssignments()).map(([key, a]) => ({ key, ...a }));
  const shown = all.filter((a) => (who === 'all' || a.assignee === who) && (status === 'all' || a.status === status)).sort((a, b) => b.updated - a.updated);
  const toItem = (a: typeof all[number]): Item => ({ uid: a.uid, accountId: a.accountId, folder: a.folder, subject: a.subject, from: a.from ? [a.from] : [], to: [], cc: [], date: a.date, seen: true, flagged: false, answered: false, hasAttachments: false, messageId: a.key.includes('@') ? a.key : undefined });

  function addMate() {
    if (!mate.name.trim()) return toast('Enter a name', 'err');
    const id = mate.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString(36).slice(-3);
    saveTeam([...team, { ...mate, id, color: PALETTE[team.length % PALETTE.length] }]);
    setMate({ id: '', name: '', email: '', role: '', color: PALETTE[0] });
    setAdding(false);
  }

  return (
    <div className="screen-inner">
      <Header title="Team queue" sub={`${all.filter((a) => a.status !== 'done').length} open conversations`} onBack={onBack}>
        <button className="icon-btn" title="Add teammate" onClick={() => setAdding((x) => !x)}><Icon name="plus" /></button>
      </Header>
      <div className="scroll">
        {adding && (
          <div className="card pad-card m16 form-stack">
            <b>Add teammate</b>
            <input placeholder="Name" value={mate.name} onChange={(e) => setMate({ ...mate, name: e.target.value })} />
            <div className="grid2 even">
              <input placeholder="Email (optional)" value={mate.email} onChange={(e) => setMate({ ...mate, email: e.target.value })} />
              <input placeholder="Role, e.g. Support" value={mate.role} onChange={(e) => setMate({ ...mate, role: e.target.value })} />
            </div>
            <div className="row-actions"><button className="btn ghost sm" onClick={() => setAdding(false)}>Cancel</button><button className="btn primary sm" onClick={addMate}>Add</button></div>
          </div>
        )}
        <div className="chips">
          <button className={`chip ${who === 'all' ? 'on' : ''}`} onClick={() => setWho('all')}>Everyone</button>
          {team.map((t) => (
            <button key={t.id} className={`chip ${who === t.id ? 'on' : ''}`} onClick={() => setWho(t.id)}>
              <span className="acct-dot sm" style={{ background: t.color }} />{t.name}
              <span className="chip-count">{all.filter((a) => a.assignee === t.id && a.status !== 'done').length}</span>
            </button>
          ))}
        </div>
        <div className="m16"><div className="segmented">
          {(['open', 'pending', 'done', 'all'] as const).map((s) => (
            <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s === 'all' ? 'All' : STATUS_LABEL[s]} ({all.filter((a) => s === 'all' || a.status === s).length})</button>
          ))}
        </div></div>
        <div className="card list-card m16">
          {shown.length === 0 && <div className="pad-card muted">Nothing here. Assign an email from the reading pane (Team panel) or with a workflow.</div>}
          {shown.map((a) => {
            const t = team.find((x) => x.id === a.assignee);
            return (
              <div key={a.key} className="mini-mail">
                <button className="grow row-inline link-like" onClick={() => onOpenMail(toItem(a))}>
                  <div className="avatar sm" style={{ background: t?.color || '#64748b' }} title={t?.name}>{initials({ name: t?.name || '?', email: '' })}</div>
                  <div className="grow">
                    <div className="row-top"><b className="ellipsis">{a.subject}</b><span className="date">{fmtDate(a.updated)}</span></div>
                    <div className="muted small ellipsis">{fmtAddr(a.from)} · {t?.name || a.assignee}{a.notes.length ? ` · ${a.notes.length} note${a.notes.length === 1 ? '' : 's'}` : ''}</div>
                  </div>
                </button>
                <select className="status-select" value={a.status} onChange={(e) => { assign(toItem(a), { status: e.target.value as Status }); }}>
                  {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                </select>
              </div>
            );
          })}
        </div>

        <div className="group"><div className="group-title">Policies</div>
          <div className="card pad-card">
            <div className="toggle-row"><span className="grow">Reply SLA target<small className="muted block">Emails waiting longer are marked overdue</small></span>
              <select style={{ width: 120 }} value={settings.slaHours} onChange={(e) => { const s = { ...settings, slaHours: +e.target.value }; setSettings(s); saveEnterpriseSettings(s); }}>
                {[2, 4, 8, 24, 48, 72].map((h) => <option key={h} value={h}>{h} hours</option>)}
              </select>
            </div>
            <Toggle label="Tag external senders" hint="Shows EXTERNAL on mail from outside your domain" checked={settings.externalTag} onChange={(v) => { const s = { ...settings, externalTag: v }; setSettings(s); saveEnterpriseSettings(s); }} />
            <Toggle label="Phishing warnings" hint="Look-alike domains, spoofed names, payment-change requests" checked={settings.phishing} onChange={(v) => { const s = { ...settings, phishing: v }; setSettings(s); saveEnterpriseSettings(s); }} />
            <Toggle label="Data-loss check before sending" hint="Card numbers, IBAN, CNIC, passwords, API keys, confidential to external" checked={settings.dlp} onChange={(v) => { const s = { ...settings, dlp: v }; setSettings(s); saveEnterpriseSettings(s); }} />
          </div>
        </div>
        <div style={{ height: 40 }} />
      </div>
    </div>
  );
}
