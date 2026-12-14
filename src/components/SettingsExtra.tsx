import { useEffect, useState } from 'react';
import { Mail, accountLabel, type Account, type NotifyStatus } from '../lib/mail';
import type { Toast } from '../App';
import { errMsg } from '../lib/util';
import { getSignatures, getSnippets, saveSignatures, saveSnippets, type Signature, type Snippet } from '../lib/prefs';
import { loadNotifyPrefs, saveNotifyPrefs, type NotifyPrefs } from '../lib/smart';
import { device, isDesktop } from '../lib/platform';
import { Icon } from './Icons';
import { Empty, Header, Section, Toggle } from './ui';

// ======================= Notification check-up =======================

export function NotifyCheck({ accounts, onBack, toast }: { accounts: Account[]; onBack(): void; toast: Toast }) {
  const [st, setSt] = useState<NotifyStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [np, setNp] = useState<NotifyPrefs | null>(null);
  const [vipText, setVipText] = useState('');
  const [brief, setBrief] = useState<{ enabled: boolean; hour: number; minute: number } | null>(null);

  const refresh = () => Mail.notificationStatus().then(setSt).catch((e) => toast(errMsg(e), 'err'));
  useEffect(() => {
    refresh();
    loadNotifyPrefs().then((p) => { setNp(p); setVipText(p.vips.join(', ')); });
    Mail.getBriefing().then(setBrief).catch(() => setBrief({ enabled: false, hour: 8, minute: 0 }));
    const onVis = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function checkNow() {
    setChecking(true);
    try {
      const { results } = await Mail.checkNow();
      const bad = Object.entries(results).filter(([, r]) => !r.ok);
      const n = Object.values(results).reduce((s, r) => s + (r.count || 0), 0);
      if (bad.length) toast(`${accountLabel(accounts.find((a) => a.id === bad[0][0]))}: ${bad[0][1].error}`, 'err');
      else toast(n ? `${n} new email notification${n > 1 ? 's' : ''} posted` : 'Connected ✓ – no new mail since last check');
      refresh();
    } catch (e) { toast(errMsg(e), 'err'); } finally { setChecking(false); }
  }

  const updNp = (p: Partial<NotifyPrefs>) => setNp((x) => { const n = { ...x!, ...p }; saveNotifyPrefs(n); return n; });
  const updBrief = (p: Partial<{ enabled: boolean; hour: number; minute: number }>) => setBrief((x) => {
    const n = { ...x!, ...p };
    Mail.setBriefing(n).catch((e) => toast(errMsg(e), 'err'));
    return n;
  });

  const rows: { ok: boolean; label: string; fix?: () => void; fixLabel?: string; hint?: string }[] = st ? [
    { ok: st.permission && st.enabled, label: 'Notifications allowed', fix: () => Mail.requestNotificationPermission().then(() => Mail.openNotificationSettings()).finally(refresh), fixLabel: 'Allow' },
    { ok: st.channelImportance >= 4, label: 'Pop-up (heads-up) alerts', hint: st.channelImportance === 0 ? 'The “New email” category is turned off' : 'Set “New email” to “Pop on screen” / Urgent', fix: () => Mail.openNotificationSettings({ channel: 'new_mail' }), fixLabel: 'Open' },
    { ok: st.batteryUnrestricted, label: 'Battery: unrestricted', hint: 'Lets the app check mail while your phone sleeps', fix: () => Mail.requestBatteryExemption().finally(() => setTimeout(refresh, 1500)), fixLabel: 'Fix' },
    { ok: st.realtime && st.syncEnabled, label: 'Instant push (IMAP IDLE)', hint: 'New mail within seconds', fix: () => Mail.getSyncSettings().then((s) => Mail.setSyncSettings({ ...s, enabled: true, realtime: true })).then(refresh), fixLabel: 'Turn on' },
  ].filter((r) => !isDesktop || !r.label.startsWith('Battery')) : [];
  const allGood = rows.length > 0 && rows.every((r) => r.ok);
  const oem = (st?.manufacturer || '').toLowerCase();
  const aggressive = /xiaomi|redmi|poco|oppo|realme|vivo|iqoo|huawei|honor|infinix|tecno|itel|oneplus|samsung|asus|meizu/.test(oem);

  return (
    <div className="screen-inner">
      <Header title="Notifications" sub="Check-up & alert preferences" onBack={onBack} />
      <div className="scroll">
        <div className={`health ${allGood ? 'good' : 'warn'}`}>
          <Icon name={allGood ? 'checkCircle' : 'bell'} size={28} />
          <div className="grow">
            <b>{!st ? 'Checking…' : allGood ? 'Alerts are set up correctly' : 'Some settings block your alerts'}</b>
            <small>{allGood ? 'You’ll get pop-ups and lock-screen notifications.' : 'Fix the items below, then send a test.'}</small>
          </div>
        </div>

        <Section title="Status" icon="shield">
          {rows.map((r) => (
            <div key={r.label} className="check-row">
              <span className={`check-dot ${r.ok ? 'ok' : 'bad'}`}><Icon name={r.ok ? 'check' : 'close'} size={14} /></span>
              <span className="grow">{r.label}{!r.ok && r.hint && <small className="muted block">{r.hint}</small>}</span>
              {!r.ok && r.fix && <button className="btn sm primary" onClick={r.fix}>{r.fixLabel}</button>}
            </div>
          ))}
          {aggressive && (
            <div className="check-row">
              <span className="check-dot warn"><Icon name="zap" size={14} /></span>
              <span className="grow">Autostart / background launch<small className="muted block">{st?.manufacturer} phones may stop background apps. Enable Autostart for Dexter Mail.</small></span>
              <button className="btn sm" onClick={() => Mail.openAutostartSettings().then((r) => { if (!r.opened) toast('Find “Autostart” or “Background activity” for Dexter Mail in this screen'); })}>Open</button>
            </div>
          )}
          <div className="row-actions pad-card">
            <button className="btn" onClick={() => Mail.testNotification().then((r) => toast(r.posted ? 'Test sent – check your notification bar' : 'Blocked – allow notifications first', r.posted ? 'ok' : 'err'))}><Icon name="bell" size={16} /> Send test</button>
            <button className="btn primary" disabled={checking} onClick={checkNow}><Icon name="refresh" size={16} className={checking ? 'spin' : ''} /> Check mail now</button>
          </div>
        </Section>

        <Section title="Last check per account" icon="clock">
          {accounts.map((a) => {
            const c = st?.checks?.[a.id];
            return (
              <div key={a.id} className="check-row">
                <span className="acct-dot" style={{ background: a.color }} />
                <span className="grow">{accountLabel(a)}
                  <small className={`block ${c?.error ? 'danger' : 'muted'}`}>
                    {!c ? 'Not checked yet' : c.error ? `Error: ${c.error}` : `OK · ${new Date(c.at).toLocaleString([], { hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' })}`}
                  </small>
                </span>
                {!a.notify && <span className="badge-soft">muted</span>}
              </div>
            );
          })}
        </Section>

        {np && (
          <Section title="VIP & quiet hours" icon="star">
            <div className="pad-card">
              <label className="lbl">VIP senders (always alert, even in quiet hours)</label>
              <textarea rows={2} value={vipText} onChange={(e) => setVipText(e.target.value)}
                onBlur={() => updNp({ vips: vipText.split(/[,\n]/).map((s) => s.trim()).filter(Boolean) })}
                placeholder="boss@company.com, @important-client.com" />
              <Toggle label="Only notify for VIPs" hint="Other mail arrives silently" checked={np.vipOnly} onChange={(v) => updNp({ vipOnly: v })} />
              <Toggle label="Quiet hours" hint="No sound or pop-up (VIPs still alert)" checked={np.quiet.enabled} onChange={(v) => updNp({ quiet: { ...np.quiet, enabled: v } })} />
              {np.quiet.enabled && (
                <div className="grid2 even">
                  <div><label className="lbl">From</label><input type="time" value={np.quiet.start} onChange={(e) => updNp({ quiet: { ...np.quiet, start: e.target.value } })} /></div>
                  <div><label className="lbl">To</label><input type="time" value={np.quiet.end} onChange={(e) => updNp({ quiet: { ...np.quiet, end: e.target.value } })} /></div>
                </div>
              )}
            </div>
          </Section>
        )}

        {brief && (
          <Section title="Morning briefing" icon="sun">
            <div className="pad-card">
              <Toggle label="Daily briefing notification" hint="Unread count, tasks due and today’s events" checked={brief.enabled} onChange={(v) => updBrief({ enabled: v })} />
              {brief.enabled && (
                <>
                  <label className="lbl">Time</label>
                  <input type="time" value={`${String(brief.hour).padStart(2, '0')}:${String(brief.minute).padStart(2, '0')}`}
                    onChange={(e) => { const [h, m] = e.target.value.split(':').map(Number); updBrief({ hour: h, minute: m }); }} />
                </>
              )}
            </div>
          </Section>
        )}
        <div style={{ height: 40 }} />
      </div>
    </div>
  );
}

// ======================= Rules =======================

interface Rule { id: string; enabled: boolean; accountId: string; field: 'from' | 'subject' | 'to' | 'any'; contains: string; action: 'move' | 'read' | 'flag' | 'delete' | 'mute'; folder?: string }
const ACTIONS: Record<Rule['action'], string> = { move: 'Move to folder', read: 'Mark as read (no alert)', flag: 'Flag it', delete: 'Delete it', mute: 'Don’t notify me' };
const FIELDS: Record<Rule['field'], string> = { from: 'Sender', subject: 'Subject', to: 'Recipient', any: 'Anywhere' };

export function Rules({ accounts, onBack, toast }: { accounts: Account[]; onBack(): void; toast: Toast }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [edit, setEdit] = useState<Rule | null>(null);

  useEffect(() => { Mail.secureGet({ key: 'rules' }).then(({ value }) => { try { setRules(value ? JSON.parse(value) : []); } catch { setRules([]); } }); }, []);
  const persist = (r: Rule[]) => { setRules(r); Mail.secureSet({ key: 'rules', value: JSON.stringify(r) }).catch((e) => toast(errMsg(e), 'err')); };

  function save() {
    if (!edit) return;
    if (!edit.contains.trim()) return toast('Enter the text to match', 'err');
    if (edit.action === 'move' && !edit.folder?.trim()) return toast('Enter a folder name', 'err');
    persist(rules.some((r) => r.id === edit.id) ? rules.map((r) => (r.id === edit.id ? edit : r)) : [...rules, edit]);
    setEdit(null);
    toast('Rule saved – applies to new mail');
  }

  const newRule = (): Rule => ({ id: 'r' + Date.now(), enabled: true, accountId: '', field: 'from', contains: '', action: 'move', folder: '' });

  return (
    <div className="screen-inner">
      <Header title="Rules" sub="Automatically sort new incoming mail" onBack={onBack}>
        <button className="icon-btn" onClick={() => setEdit(newRule())}><Icon name="plus" /></button>
      </Header>
      <div className="scroll">
        {edit ? (
          <div className="card pad-card m16 form-stack">
            <label className="lbl">When</label>
            <div className="grid2 even">
              <select value={edit.field} onChange={(e) => setEdit({ ...edit, field: e.target.value as Rule['field'] })}>
                {Object.entries(FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <select value={edit.accountId} onChange={(e) => setEdit({ ...edit, accountId: e.target.value })}>
                <option value="">All accounts</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
              </select>
            </div>
            <label className="lbl">contains (comma = any of)</label>
            <input value={edit.contains} onChange={(e) => setEdit({ ...edit, contains: e.target.value })} placeholder="e.g. @bank.com, invoice, receipt" autoCapitalize="off" />
            <label className="lbl">Then</label>
            <select value={edit.action} onChange={(e) => setEdit({ ...edit, action: e.target.value as Rule['action'] })}>
              {Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            {edit.action === 'move' && (
              <>
                <label className="lbl">Folder name (created if missing)</label>
                <input value={edit.folder} onChange={(e) => setEdit({ ...edit, folder: e.target.value })} placeholder="Finance" />
              </>
            )}
            <div className="row-actions">
              <button className="btn ghost" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn primary" onClick={save}>Save rule</button>
            </div>
          </div>
        ) : rules.length === 0 ? (
          <Empty icon="filter" title="No rules yet" text="Example: When sender contains “@bank.com” → move to “Finance”.">
            <button className="btn primary" onClick={() => setEdit(newRule())}><Icon name="plus" size={16} /> Create a rule</button>
          </Empty>
        ) : (
          <div className="card list-card m16">
            {rules.map((r) => (
              <div key={r.id} className="check-row">
                <Icon name="filter" size={18} />
                <span className="grow" onClick={() => setEdit(r)}>
                  <b>{FIELDS[r.field]} contains “{r.contains}”</b>
                  <small className="muted block">→ {ACTIONS[r.action]}{r.action === 'move' ? `: ${r.folder}` : ''}{r.accountId ? ` · ${accountLabel(accounts.find((a) => a.id === r.accountId))}` : ''}</small>
                </span>
                <input type="checkbox" className="switch" checked={r.enabled} onChange={(e) => persist(rules.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked } : x)))} />
                <button className="icon-btn sm danger" onClick={() => persist(rules.filter((x) => x.id !== r.id))}><Icon name="trash" size={16} /></button>
              </div>
            ))}
          </div>
        )}
        <p className="muted small pad-s">Rules run on your {device} when new mail arrives (first matching rule wins).</p>
      </div>
    </div>
  );
}

// ======================= Writing: signatures & snippets =======================

export function Writing({ onBack, toast }: { onBack(): void; toast: Toast }) {
  const [sigs, setSigs] = useState<Signature[]>(getSignatures);
  const [snips, setSnips] = useState<Snippet[]>(getSnippets);
  const updSig = (s: Signature[]) => { setSigs(s); saveSignatures(s); };
  const updSnip = (s: Snippet[]) => { setSnips(s); saveSnippets(s); };

  return (
    <div className="screen-inner">
      <Header title="Writing" sub="Signatures & text shortcuts" onBack={onBack} />
      <div className="scroll">
        <Section title="Signatures" icon="pen" action={<button className="link small" onClick={() => updSig([...sigs, { id: 's' + Date.now(), name: 'New signature', text: '' }])}>+ Add</button>}>
          {sigs.map((s, i) => (
            <div key={s.id} className="pad-card form-stack bordered">
              <div className="row-inline">
                <input value={s.name} onChange={(e) => updSig(sigs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="Name" />
                <button className="icon-btn sm danger" onClick={() => updSig(sigs.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button>
              </div>
              <textarea rows={3} value={s.text} onChange={(e) => updSig(sigs.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} placeholder="Signature text" />
            </div>
          ))}
          <p className="muted small pad-card">Each account also has its own default signature (Settings → Accounts). Switch signatures in Compose with the ✎ button.</p>
        </Section>

        <Section title="Text shortcuts" icon="zap" action={<button className="link small" onClick={() => updSnip([...snips, { key: ';new', text: '' }])}>+ Add</button>}>
          {snips.map((s, i) => (
            <div key={i} className="pad-card form-stack bordered">
              <div className="row-inline">
                <input className="mono" value={s.key} onChange={(e) => updSnip(snips.map((x, j) => (j === i ? { ...x, key: e.target.value.startsWith(';') ? e.target.value.replace(/\s/g, '') : `;${e.target.value.replace(/\s/g, '')}` } : x)))} />
                <button className="icon-btn sm danger" onClick={() => updSnip(snips.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button>
              </div>
              <textarea rows={2} value={s.text} onChange={(e) => updSnip(snips.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} placeholder="Expands to…" />
            </div>
          ))}
          <p className="muted small pad-card">Type a shortcut like <code>;thx</code> followed by a space in Compose and it expands automatically.</p>
        </Section>
        <button className="btn block" onClick={() => toast('Saved')}>Done</button>
        <div style={{ height: 40 }} />
      </div>
    </div>
  );
}
