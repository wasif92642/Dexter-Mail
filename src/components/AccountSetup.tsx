import { useState } from 'react';
import { Mail, type Account, type Security } from '../lib/mail';
import { ACCOUNT_COLORS, PRESETS, guessServers, presetForEmail } from '../lib/presets';
import { errMsg } from '../lib/util';
import { Icon } from './Icons';

interface Props { account?: Account; onCancel(): void; onSaved(): void }

const blank: Account = {
  id: '', name: '', email: '', color: ACCOUNT_COLORS[0],
  imapHost: '', imapPort: 993, imapSecurity: 'ssl',
  smtpHost: '', smtpPort: 465, smtpSecurity: 'ssl',
  username: '', password: '', signature: '', notify: true,
};

export function AccountSetup({ account, onCancel, onSaved }: Props) {
  const editing = !!account;
  const [a, setA] = useState<Account>(account ? { ...account, password: '' } : { ...blank, color: ACCOUNT_COLORS[Math.floor(Math.random() * ACCOUNT_COLORS.length)] });
  const [advanced, setAdvanced] = useState(editing);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const preset = presetForEmail(a.email);

  const set = <K extends keyof Account>(k: K, v: Account[K]) => setA((x) => ({ ...x, [k]: v }));

  function applyServers(email: string) {
    const p = presetForEmail(email);
    const s = p ? { imap: p.imap, smtp: p.smtp } : guessServers(email);
    setA((x) => ({
      ...x,
      email,
      username: x.username && x.username !== x.email ? x.username : email,
      imapHost: s.imap[0], imapPort: s.imap[1], imapSecurity: s.imap[2],
      smtpHost: s.smtp[0], smtpPort: s.smtp[1], smtpSecurity: s.smtp[2],
    }));
  }

  async function save() {
    if (!a.email.includes('@')) return setStatus({ ok: false, text: 'Enter a valid email address' });
    if (!editing && !a.password) return setStatus({ ok: false, text: 'Enter your password or app password' });
    if (!a.imapHost || !a.smtpHost) { setAdvanced(true); return setStatus({ ok: false, text: 'Enter the IMAP and SMTP servers' }); }
    setBusy(true);
    setStatus({ ok: true, text: 'Connecting to IMAP and SMTP…' });
    try {
      await Mail.saveAccount({ account: { ...a, username: a.username || a.email }, test: true });
      onSaved();
    } catch (e) {
      setStatus({ ok: false, text: errMsg(e) });
      setAdvanced(true);
    } finally { setBusy(false); }
  }

  const secSelect = (k: 'imapSecurity' | 'smtpSecurity', portK: 'imapPort' | 'smtpPort') => (
    <select value={a[k]} onChange={(e) => {
      const v = e.target.value as Security;
      set(k, v);
      if (k === 'imapSecurity') set(portK, v === 'ssl' ? 993 : 143);
      else set(portK, v === 'ssl' ? 465 : 587);
    }}>
      <option value="ssl">SSL/TLS</option>
      <option value="starttls">STARTTLS</option>
      <option value="none">None (insecure)</option>
    </select>
  );

  return (
    <div className="screen-inner">
      <header className="topbar">
        <button className="icon-btn" onClick={onCancel}><Icon name="back" /></button>
        <div className="title">{editing ? 'Edit account' : 'Add account'}</div>
      </header>
      <div className="form-scroll">
        <div className="form-card">
          <label className="lbl">Email address</label>
          <input type="email" inputMode="email" autoCapitalize="off" value={a.email} disabled={editing}
            onChange={(e) => set('email', e.target.value)} onBlur={(e) => !editing && e.target.value.includes('@') && applyServers(e.target.value.trim())}
            placeholder="you@example.com" />

          <label className="lbl">Account name (shown only in this app)</label>
          <input value={a.label || ''} onChange={(e) => set('label', e.target.value)} placeholder="e.g. Work, Personal, DP Solutions" />
          <div className="chips flat">
            {['Work', 'Personal', 'Business', 'Shopping'].map((l) => (
              <button key={l} className={`chip ${a.label === l ? 'on' : ''}`} onClick={() => set('label', l)}>{l}</button>
            ))}
          </div>

          <label className="lbl">Sender name (what recipients see)</label>
          <input value={a.name} onChange={(e) => set('name', e.target.value)} placeholder="Jane Doe" />

          <label className="lbl">{editing ? 'Password (leave empty to keep the current one)' : 'Password / App password'}</label>
          <input type="password" value={a.password} onChange={(e) => set('password', e.target.value)} autoComplete="off" />

          {preset?.note && <div className="hint"><b>{preset.label}:</b> {preset.note}</div>}
        </div>

        <button className="link pad-s" onClick={() => setAdvanced((v) => !v)}>{advanced ? '▾' : '▸'} Server settings {preset ? `(auto: ${preset.label})` : ''}</button>

        {advanced && (
          <div className="form-card">
            <label className="lbl">Quick preset</label>
            <select value="" onChange={(e) => {
              const p = PRESETS.find((x) => x.id === e.target.value);
              if (p) setA((x) => ({ ...x, imapHost: p.imap[0], imapPort: p.imap[1], imapSecurity: p.imap[2], smtpHost: p.smtp[0], smtpPort: p.smtp[1], smtpSecurity: p.smtp[2] }));
            }}>
              <option value="">Choose provider…</option>
              {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>

            <h4>Incoming (IMAP)</h4>
            <div className="grid2">
              <div><label className="lbl">Server</label><input autoCapitalize="off" value={a.imapHost} onChange={(e) => set('imapHost', e.target.value.trim())} placeholder="imap.example.com" /></div>
              <div><label className="lbl">Port</label><input type="number" value={a.imapPort} onChange={(e) => set('imapPort', +e.target.value)} /></div>
            </div>
            <label className="lbl">Security</label>{secSelect('imapSecurity', 'imapPort')}
            <label className="lbl">Username</label>
            <input autoCapitalize="off" value={a.username} onChange={(e) => set('username', e.target.value)} placeholder="Usually your full email" />

            <h4>Outgoing (SMTP)</h4>
            <div className="grid2">
              <div><label className="lbl">Server</label><input autoCapitalize="off" value={a.smtpHost} onChange={(e) => set('smtpHost', e.target.value.trim())} placeholder="smtp.example.com" /></div>
              <div><label className="lbl">Port</label><input type="number" value={a.smtpPort} onChange={(e) => set('smtpPort', +e.target.value)} /></div>
            </div>
            <label className="lbl">Security</label>{secSelect('smtpSecurity', 'smtpPort')}
          </div>
        )}

        <div className="form-card">
          <label className="lbl">Signature</label>
          <textarea rows={3} value={a.signature} onChange={(e) => set('signature', e.target.value)} placeholder={'Best regards,\nJane'} />
          <label className="lbl">Account color</label>
          <div className="colors">
            {ACCOUNT_COLORS.map((c) => (
              <button key={c} className={`swatch ${a.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => set('color', c)} />
            ))}
          </div>
          <label className="toggle-row">
            <span><Icon name="bell" size={18} /> New mail notifications</span>
            <input type="checkbox" checked={a.notify} onChange={(e) => set('notify', e.target.checked)} />
          </label>
        </div>

        {status && <div className={status.ok ? 'hint' : 'error-box'}>{status.text}</div>}

        <button className="btn primary big block" disabled={busy} onClick={save}>
          {busy ? <><div className="spinner sm light" /> Verifying…</> : editing ? 'Save changes' : 'Sign in'}
        </button>
        <div style={{ height: 40 }} />
      </div>
    </div>
  );
}
