import { useEffect, useRef, useState } from 'react';
import { Browser } from '@capacitor/browser';
import { Mail, accountLabel, type Account, type SyncSettings } from '../lib/mail';
import type { Toast } from '../App';
import { PROVIDERS, chat, loadAiConfig, modelFor, saveAiConfig, type AiConfig, type ProviderId } from '../ai/ai';
import { errMsg } from '../lib/util';
import { LOCAL_BACKUP_KEYS, getPrefs, savePrefs, type Prefs, type SwipeAction } from '../lib/prefs';
import { applyTheme } from '../lib/theme';
import { Icon, type IconName } from './Icons';
import { Header, Section, Toggle } from './ui';

export type SettingsPage = 'notify' | 'rules' | 'writing';

interface Props {
  accounts: Account[];
  onBack(): void;
  onEditAccount(a: Account): void;
  onAddAccount(): void;
  onAccountsChanged(): void;
  onOpen(p: SettingsPage): void;
  toast: Toast;
}

export function Settings({ accounts, onBack, onEditAccount, onAddAccount, onAccountsChanged, onOpen, toast }: Props) {
  const [ai, setAi] = useState<AiConfig | null>(null);
  const [sync, setSync] = useState<SyncSettings | null>(null);
  const [testing, setTesting] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [theme, setTheme] = useState(localStorage.getItem('theme') || 'system');
  const [images, setImages] = useState(localStorage.getItem('alwaysImages') === '1');
  const [prefs, setPrefs] = useState<Prefs>(getPrefs);
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadAiConfig().then(setAi);
    Mail.getSyncSettings().then(setSync).catch(() => setSync({ enabled: true, intervalMinutes: 15, realtime: true }));
  }, []);

  const updPrefs = (p: Partial<Prefs>) => setPrefs((x) => { const n = { ...x, ...p }; savePrefs(n); return n; });
  const updAi = (patch: Partial<AiConfig>) => setAi((c) => { const n = { ...c!, ...patch }; saveAiConfig(n); return n; });
  const updSync = async (patch: Partial<SyncSettings>) => {
    const n = { ...sync!, ...patch };
    setSync(n);
    try { await Mail.setSyncSettings(n); } catch (e) { toast(errMsg(e), 'err'); }
  };

  async function testAi() {
    setTesting(true);
    try {
      const r = await chat('Reply with exactly: OK, connected.', { maxTokens: 20, temperature: 0 });
      toast(`${PROVIDERS.find((p) => p.id === ai!.provider)!.label}: ${r.slice(0, 60)}`);
    } catch (e) { toast(errMsg(e), 'err'); } finally { setTesting(false); }
  }

  async function removeAccount(a: Account) {
    if (!confirm(`Remove ${accountLabel(a)} (${a.email}) from this device?`)) return;
    try { await Mail.deleteAccount({ id: a.id }); onAccountsChanged(); toast('Account removed'); } catch (e) { toast(errMsg(e), 'err'); }
  }

  async function toggleLock(v: boolean) {
    if (v) {
      const r = await Mail.authenticate({ reason: 'Turn on app lock' });
      if (!r.available) return toast('Set up a fingerprint or screen lock on your phone first', 'err');
      if (!r.ok) return;
    }
    updPrefs({ appLock: v });
  }

  async function exportBackup() {
    const local: Record<string, string | null> = {};
    LOCAL_BACKUP_KEYS.forEach((k) => { local[k] = localStorage.getItem(k); });
    const secure: Record<string, string | null> = {};
    for (const k of ['tasks', 'rules', 'notify_prefs']) secure[k] = (await Mail.secureGet({ key: k })).value;
    const aiCfg = await loadAiConfig();
    const backup = {
      app: 'Dexter Mail', version: 3, created: new Date().toISOString(),
      accounts: accounts.map(({ password: _p, ...a }) => a),
      ai: { ...aiCfg, keys: {} }, // keys are never exported
      local, secure,
    };
    await Mail.shareFile({ name: `dexter-backup-${new Date().toISOString().slice(0, 10)}.json`, text: JSON.stringify(backup, null, 2) });
  }

  async function importBackup(f?: File) {
    if (!f) return;
    try {
      const b = JSON.parse(await f.text());
      if (b.app !== 'Dexter Mail') throw new Error('Not a Dexter Mail backup file');
      Object.entries(b.local || {}).forEach(([k, v]) => { if (typeof v === 'string') localStorage.setItem(k, v); });
      for (const [k, v] of Object.entries(b.secure || {})) if (typeof v === 'string') await Mail.secureSet({ key: k, value: v });
      const cur = await loadAiConfig();
      if (b.ai) await saveAiConfig({ ...cur, ...b.ai, keys: cur.keys });
      let added = 0;
      for (const a of (b.accounts || []) as Account[]) {
        if (accounts.some((x) => x.email === a.email)) continue;
        await Mail.saveAccount({ account: { ...a, password: '' }, test: false });
        added++;
      }
      onAccountsChanged();
      toast(added ? `Restored. Enter the password for ${added} restored account${added > 1 ? 's' : ''} (tap the account).` : 'Backup restored');
      setPrefs(getPrefs());
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  const prov = ai ? PROVIDERS.find((p) => p.id === ai.provider)! : null;
  const swipeOpts: [SwipeAction, string][] = [['archive', 'Archive'], ['delete', 'Delete'], ['snooze', 'Snooze'], ['read', 'Mark read / unread'], ['flag', 'Flag'], ['none', 'Nothing']];
  const link = (icon: IconName, title: string, sub: string, onClick: () => void) => (
    <button className="link-row" onClick={onClick}>
      <span className="link-icon"><Icon name={icon} size={19} /></span>
      <span className="grow">{title}<small className="muted block">{sub}</small></span>
      <span className="chev">›</span>
    </button>
  );

  return (
    <div className="screen-inner">
      <Header title="Settings" onBack={onBack} />
      <div className="scroll">
        <Section title="Accounts" icon="user">
          {accounts.map((a) => (
            <div key={a.id} className="link-row">
              <span className="acct-avatar lg" style={{ background: a.color }}>{accountLabel(a).slice(0, 1).toUpperCase()}</span>
              <span className="grow ellipsis" onClick={() => onEditAccount(a)}>
                <b>{accountLabel(a)}</b><small className="muted block ellipsis">{a.email} · sends as “{a.name || a.email}”</small>
              </span>
              <button className="icon-btn sm" onClick={() => onEditAccount(a)}><Icon name="pen" size={17} /></button>
              <button className="icon-btn sm danger" onClick={() => removeAccount(a)}><Icon name="trash" size={17} /></button>
            </div>
          ))}
          <button className="link-row" onClick={onAddAccount}><span className="link-icon accent"><Icon name="plus" size={19} /></span><span className="grow">Add account</span></button>
        </Section>

        <Section title="Notifications & sync" icon="bell">
          {link('shield', 'Notification check-up', 'Fix missing alerts, VIPs, quiet hours, morning briefing', () => onOpen('notify'))}
          {sync && (
            <div className="pad-card">
              <Toggle label="Check for new mail in the background" checked={sync.enabled} onChange={(v) => updSync({ enabled: v })} />
              <Toggle label="Instant push" hint="IMAP IDLE – new mail within seconds (shows a small silent notification)" checked={sync.realtime} disabled={!sync.enabled} onChange={(v) => updSync({ realtime: v })} />
              <label className="lbl">Backup check every</label>
              <select value={sync.intervalMinutes} disabled={!sync.enabled} onChange={(e) => updSync({ intervalMinutes: +e.target.value })}>
                {[15, 30, 60, 120, 360].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}
              </select>
            </div>
          )}
        </Section>

        <Section title="AI assistant" icon="sparkle">
          {ai && prov && (
            <div className="pad-card form-stack">
              <label className="lbl">Provider</label>
              <select value={ai.provider} onChange={(e) => updAi({ provider: e.target.value as ProviderId })}>
                {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}{(p.id === 'custom' ? ai.customBaseUrl : ai.keys[p.id]) ? '  ✓' : ''}</option>)}
              </select>
              {ai.provider === 'custom' && (
                <>
                  <label className="lbl">Base URL (OpenAI-compatible)</label>
                  <input autoCapitalize="off" value={ai.customBaseUrl} onChange={(e) => updAi({ customBaseUrl: e.target.value.trim() })} placeholder="https://api.groq.com/openai/v1" />
                </>
              )}
              <label className="lbl">API key {ai.provider === 'custom' && '(optional)'}</label>
              <div className="row-inline">
                <input type={showKey ? 'text' : 'password'} autoCapitalize="off" autoComplete="off" value={ai.keys[ai.provider] || ''}
                  onChange={(e) => updAi({ keys: { ...ai.keys, [ai.provider]: e.target.value.trim() } })} placeholder="Paste your key" />
                <button className="icon-btn sm" onClick={() => setShowKey((s) => !s)}>{showKey ? '🙈' : '👁'}</button>
              </div>
              {prov.keyUrl && <button className="link small" onClick={() => Browser.open({ url: prov.keyUrl })}>Get a {prov.label} key ↗</button>}
              <label className="lbl">Model</label>
              <input autoCapitalize="off" value={ai.models[ai.provider] ?? ''} placeholder={modelFor(ai)}
                onChange={(e) => updAi({ models: { ...ai.models, [ai.provider]: e.target.value.trim() } })} />
              <label className="lbl">Writing tone</label>
              <input value={ai.tone} onChange={(e) => updAi({ tone: e.target.value })} />
              <Toggle label="AI typing suggestions while composing" checked={ai.autoSuggest} onChange={(v) => updAi({ autoSuggest: v })} />
              <button className="btn block" disabled={testing} onClick={testAi}>{testing ? 'Testing…' : 'Test connection'}</button>
              <p className="muted small">Keys are stored encrypted on this phone and only sent to the provider you choose.</p>
            </div>
          )}
        </Section>

        <Section title="Inbox & time savers" icon="zap">
          <div className="pad-card form-stack">
            <Toggle label="Conversation view" hint="Group replies into threads" checked={prefs.threads} onChange={(v) => updPrefs({ threads: v })} />
            <Toggle label="Smart inbox tabs" hint="Important, Needs reply, People, Updates, Newsletters, Promotions" checked={prefs.smartTabs} onChange={(v) => updPrefs({ smartTabs: v })} />
            <div className="grid2 even">
              <div>
                <label className="lbl">Swipe right</label>
                <select value={prefs.swipeRight} onChange={(e) => updPrefs({ swipeRight: e.target.value as SwipeAction })}>
                  {swipeOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div>
                <label className="lbl">Swipe left</label>
                <select value={prefs.swipeLeft} onChange={(e) => updPrefs({ swipeLeft: e.target.value as SwipeAction })}>
                  {swipeOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
            </div>
            <label className="lbl">Undo send window</label>
            <select value={prefs.undoSeconds} onChange={(e) => updPrefs({ undoSeconds: +e.target.value })}>
              {[0, 5, 10, 20, 30].map((n) => <option key={n} value={n}>{n ? `${n} seconds` : 'Off (send immediately)'}</option>)}
            </select>
          </div>
          {link('filter', 'Rules', 'Auto-move, mark read or mute incoming mail', () => onOpen('rules'))}
          {link('pen', 'Writing', 'Signatures & text shortcuts', () => onOpen('writing'))}
        </Section>

        <Section title="Security & privacy" icon="lock">
          <div className="pad-card">
            <Toggle label="App lock" hint="Fingerprint / face / PIN when opening the app" checked={prefs.appLock} onChange={toggleLock} />
            <Toggle label="Always load remote images" hint="Off = images are blocked until you tap “Show” (stops tracking pixels)" checked={images}
              onChange={(v) => { setImages(v); localStorage.setItem('alwaysImages', v ? '1' : '0'); }} />
          </div>
        </Section>

        <Section title="Appearance" icon="sun">
          <div className="segmented m-card">
            {(['system', 'light', 'dark'] as const).map((t) => (
              <button key={t} className={theme === t ? 'on' : ''} onClick={() => { setTheme(t); applyTheme(t); }}>
                <Icon name={t === 'light' ? 'sun' : t === 'dark' ? 'moon' : 'phone'} size={16} /> {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </Section>

        <Section title="Backup" icon="download">
          {link('download', 'Export settings', 'Accounts (without passwords), templates, rules, tasks, preferences', exportBackup)}
          {link('upload', 'Restore from backup', 'Pick a dexter-backup .json file', () => importRef.current?.click())}
          <input ref={importRef} type="file" accept="application/json,.json" hidden onChange={(e) => { importBackup(e.target.files?.[0]); e.target.value = ''; }} />
        </Section>

        <p className="muted small center">Dexter Mail 1.2 · personal build</p>
        <div style={{ height: 40 }} />
      </div>
    </div>
  );
}
