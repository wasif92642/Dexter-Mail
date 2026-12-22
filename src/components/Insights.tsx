import { useEffect, useMemo, useState } from 'react';
import { Mail, accountLabel, fmtAddr, type Account, type Folder } from '../lib/mail';
import type { Item, Toast } from '../App';
import { avatarColor, errMsg, fmtDate, initials } from '../lib/util';
import { fetchInbox, draftReply, hasDraft } from '../lib/automations';
import { CATEGORY_LABEL, categorize, type Category } from '../lib/smart';
import { aiAllows, aiReady, loadAiConfig } from '../ai/ai';
import {
  LEVEL_META, analyzeSender, fmtMinutes, fmtWait, getAssignments, getEnterpriseSettings, getTeam, getWfLog, logSaving,
  onEnterpriseChanged, runWorkflows, savingsSummary, scorePriority, slaFor, getWorkflows,
} from '../lib/enterprise';
import { Icon, type IconName } from './Icons';
import { AiDots } from './ui';

interface Props {
  accounts: Account[];
  folders: Record<string, Folder[]>;
  onOpen(i: Item): void;
  onScreen(s: 'workflows' | 'team'): void;
  onAsk(q: string): void;
  onMenu?(): void;
  toast: Toast;
}

const DAY = 86_400_000;

/** Team & inbox analytics, SLA watch-list and one-click time savers. Everything here is computed on the device. */
export function Insights({ accounts, folders, onOpen, onScreen, onAsk, onMenu, toast }: Props) {
  const [mail, setMail] = useState<Item[] | null>(null);
  const [, force] = useState(0);
  const [busy, setBusy] = useState('');

  const load = () => fetchInbox(accounts).then(setMail).catch((e) => toast(errMsg(e), 'err'));
  useEffect(() => { load(); return onEnterpriseChanged(() => force((x) => x + 1)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const acc = (id: string) => accounts.find((a) => a.id === id);
  const sla = getEnterpriseSettings().slaHours;
  const stats = useMemo(() => {
    const list = mail || [];
    const scored = list.map((m) => ({ m, p: scorePriority(m, acc(m.accountId)), s: slaFor(m, acc(m.accountId), sla), r: analyzeSender(m, acc(m.accountId)) }));
    const waiting = scored.filter((x) => x.s);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = Array.from({ length: 7 }, (_, i) => {
      const start = today.getTime() - (6 - i) * DAY;
      return { label: new Date(start).toLocaleDateString([], { weekday: 'short' }), n: list.filter((m) => m.date >= start && m.date < start + DAY).length };
    });
    const cats: Record<Category, number> = { people: 0, updates: 0, newsletters: 0, promotions: 0 };
    list.forEach((m) => { cats[categorize(m)]++; });
    const senders = new Map<string, { name: string; email: string; n: number }>();
    list.forEach((m) => {
      const f = m.from[0]; if (!f) return;
      const s = senders.get(f.email) || { name: fmtAddr(f), email: f.email, n: 0 };
      s.n++; senders.set(f.email, s);
    });
    return {
      unread: list.filter((m) => !m.seen).length,
      waiting,
      overdue: waiting.filter((x) => x.s!.state === 'overdue'),
      urgent: scored.filter((x) => x.p.level === 'urgent' || x.p.level === 'high').sort((a, b) => b.p.score - a.p.score),
      risky: scored.filter((x) => x.r.level !== 'low'),
      avgWait: waiting.length ? waiting.reduce((n, x) => n + x.s!.waitingHours, 0) / waiting.length : 0,
      days, cats, senders: [...senders.values()].sort((a, b) => b.n - a.n).slice(0, 5),
      total: list.length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mail, sla]);

  const saved = savingsSummary(7);
  const assignments = Object.values(getAssignments());
  const team = getTeam();
  const log = getWfLog().slice(0, 4);
  const maxDay = Math.max(1, ...stats.days.map((d) => d.n));
  const maxCat = Math.max(1, ...Object.values(stats.cats));

  // ---------- One-click time savers ----------
  async function smartTriage() {
    if (!mail) return;
    const flag = stats.urgent.filter((x) => x.p.level === 'urgent' && !x.m.flagged).map((x) => x.m);
    const quiet = mail.filter((m) => !m.seen && ['newsletters', 'promotions'].includes(categorize(m)));
    if (!flag.length && !quiet.length) return toast('Inbox is already triaged');
    if (!confirm(`Smart triage will flag ${flag.length} urgent email${flag.length === 1 ? '' : 's'} and mark ${quiet.length} newsletter${quiet.length === 1 ? '' : 's'}/promotion${quiet.length === 1 ? '' : 's'} as read. Continue?`)) return;
    setBusy('triage');
    try {
      for (const m of flag) await Mail.setFlags({ accountId: m.accountId, folder: m.folder, uids: [m.uid], flagged: true });
      for (const m of quiet) await Mail.setFlags({ accountId: m.accountId, folder: m.folder, uids: [m.uid], seen: true });
      logSaving('Smart triage', flag.length * 0.5 + quiet.length * 0.3);
      toast(`Triaged ${flag.length + quiet.length} emails`);
      await load();
    } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(''); }
  }

  async function runAll() {
    if (!mail) return;
    if (!getWorkflows().some((w) => w.enabled)) { toast('No workflows switched on yet'); return onScreen('workflows'); }
    setBusy('wf');
    try {
      const r = await runWorkflows(mail, accounts, folders);
      toast(r.handled ? `Workflows handled ${r.handled} email${r.handled === 1 ? '' : 's'}` : 'No new emails matched your workflows', r.errors.length ? 'err' : 'ok');
      await load();
    } finally { setBusy(''); }
  }

  async function draftOverdue() {
    const cfg = await loadAiConfig();
    if (!aiReady(cfg)) return toast('Add an AI key in Settings → AI to draft replies', 'err');
    const list = stats.waiting.filter((x) => aiAllows(cfg, x.m.accountId) && !hasDraft(x.m)).sort((a, b) => b.p.score - a.p.score).slice(0, 5);
    if (!list.length) return toast('Every waiting email already has a draft');
    setBusy('draft');
    let n = 0;
    try {
      for (const x of list) { await draftReply(x.m, acc(x.m.accountId)); n++; }
      logSaving('AI reply drafts', n * 4);
      toast(`${n} reply draft${n === 1 ? '' : 's'} saved to Drafts for review`);
    } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(''); }
  }

  const kpis: { icon: IconName; label: string; value: string; tone?: 'bad' | 'good'; hint: string }[] = [
    { icon: 'mail', label: 'Unread', value: String(stats.unread), hint: `${stats.total} recent emails across ${accounts.length} account${accounts.length === 1 ? '' : 's'}` },
    { icon: 'reply', label: 'Awaiting reply', value: String(stats.waiting.length), hint: stats.waiting.length ? `Average wait ${fmtWait(stats.avgWait)}` : 'Nobody is waiting on you' },
    { icon: 'clock', label: `Over ${sla}h SLA`, value: String(stats.overdue.length), tone: stats.overdue.length ? 'bad' : 'good', hint: 'Replies past your response target' },
    { icon: 'zap', label: 'Time saved (7d)', value: fmtMinutes(saved.minutes), tone: 'good', hint: `${saved.count} automated actions` },
  ];

  return (
    <div className="pane">
      <header className="topbar big">
        {onMenu && <button className="icon-btn" onClick={onMenu} aria-label="Menu"><Icon name="menu" /></button>}
        <div className="title">Insights<small>Priorities, response times and automation · no AI tokens used</small></div>
        <button className="icon-btn" onClick={load} aria-label="Refresh"><Icon name="refresh" className={mail ? '' : 'spin'} /></button>
      </header>
      <div className="scroll insights">
        <div className="kpis">
          {kpis.map((k) => (
            <div key={k.label} className={`kpi ${k.tone || ''}`} title={k.hint}>
              <span className="kpi-icon"><Icon name={k.icon} size={18} /></span>
              <b>{mail ? k.value : '–'}</b>
              <span>{k.label}</span>
              <small>{k.hint}</small>
            </div>
          ))}
        </div>

        <section className="section-block">
          <div className="section-head"><Icon name="sparkle" size={16} /><span className="grow">Save time now</span></div>
          <div className="savers">
            <button className="saver" disabled={!!busy || !mail} onClick={smartTriage}>
              <span className="saver-icon"><Icon name="filter" size={20} /></span>
              <span className="grow"><b>Smart triage</b><small>Flag urgent mail, clear newsletters. On-device.</small></span>
              {busy === 'triage' ? <AiDots /> : <Icon name="back" size={16} style={{ transform: 'rotate(180deg)' }} />}
            </button>
            <button className="saver" disabled={!!busy || !mail} onClick={runAll}>
              <span className="saver-icon"><Icon name="zap" size={20} /></span>
              <span className="grow"><b>Run workflows</b><small>{getWorkflows().filter((w) => w.enabled).length} active rules route, assign and create tasks.</small></span>
              {busy === 'wf' ? <AiDots /> : <Icon name="back" size={16} style={{ transform: 'rotate(180deg)' }} />}
            </button>
            <button className="saver ai" disabled={!!busy || !mail} onClick={draftOverdue}>
              <span className="saver-icon"><Icon name="pen" size={20} /></span>
              <span className="grow"><b>AI: draft replies to waiting mail</b><small>Top 5 by priority, saved as drafts for review.</small></span>
              {busy === 'draft' ? <AiDots /> : <Icon name="back" size={16} style={{ transform: 'rotate(180deg)' }} />}
            </button>
            <button className="saver ai" disabled={!!busy} onClick={() => onAsk('Summarize my unread emails and list what I need to do today')}>
              <span className="saver-icon"><Icon name="question" size={20} /></span>
              <span className="grow"><b>AI: what needs me today?</b><small>Ask your inbox for a briefing with sources.</small></span>
              <Icon name="back" size={16} style={{ transform: 'rotate(180deg)' }} />
            </button>
          </div>
        </section>

        <div className="insight-grid">
          <section className="section-block">
            <div className="section-head"><Icon name="star" size={16} /><span className="grow">Priority queue</span><span>{stats.urgent.length}</span></div>
            <div className="card list-card">
              {!mail && <div className="pad-card"><AiDots /></div>}
              {mail && stats.urgent.length === 0 && <div className="pad-card muted">Nothing urgent. 🎉</div>}
              {stats.urgent.slice(0, 6).map(({ m, p, s }) => (
                <button key={`${m.accountId}:${m.uid}`} className="mini-mail" onClick={() => onOpen(m)} title={p.reasons.join(' · ')}>
                  <div className="avatar sm" style={{ background: avatarColor(m.from[0]?.email || '') }}>{initials(m.from[0])}</div>
                  <div className="grow">
                    <div className="row-top"><b className="ellipsis">{fmtAddr(m.from[0])}</b><span className="date">{fmtDate(m.date)}</span></div>
                    <div className="small ellipsis">{m.subject}</div>
                    <div className="tag-row">
                      <span className="prio-pill" style={{ '--c': LEVEL_META[p.level].color } as React.CSSProperties}>{LEVEL_META[p.level].label} · {p.score}</span>
                      {s && s.state !== 'ok' && <span className={`sla-pill ${s.state}`}><Icon name="clock" size={11} /> {fmtWait(s.waitingHours)}</span>}
                      {accounts.length > 1 && <span className="muted small ellipsis">{accountLabel(acc(m.accountId))}</span>}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>

          <section className="section-block">
            <div className="section-head"><Icon name="clock" size={16} /><span className="grow">Reply SLA watch-list</span><span>{sla}h target</span></div>
            <div className="card list-card">
              {mail && stats.waiting.length === 0 && <div className="pad-card muted">No one is waiting for a reply.</div>}
              {[...stats.waiting].sort((a, b) => b.s!.waitingHours - a.s!.waitingHours).slice(0, 6).map(({ m, s }) => (
                <button key={`${m.accountId}:${m.uid}`} className="mini-mail" onClick={() => onOpen(m)}>
                  <span className={`sla-dot ${s!.state}`} />
                  <div className="grow">
                    <div className="row-top"><b className="ellipsis">{fmtAddr(m.from[0])}</b><span className={`sla-pill ${s!.state}`}>{s!.state === 'overdue' ? 'Overdue' : s!.state === 'due' ? 'Due soon' : 'On track'} · {fmtWait(s!.waitingHours)}</span></div>
                    <div className="small ellipsis muted">{m.subject}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>

          <section className="section-block">
            <div className="section-head"><Icon name="calendar" size={16} /><span className="grow">Incoming mail · last 7 days</span></div>
            <div className="card pad-card">
              <div className="vbars" role="img" aria-label={`Emails per day: ${stats.days.map((d) => `${d.label} ${d.n}`).join(', ')}`}>
                {stats.days.map((d, i) => (
                  <div key={i} className="vbar" title={`${d.label}: ${d.n} email${d.n === 1 ? '' : 's'}`}>
                    <span className="vbar-n">{d.n || ''}</span>
                    <i style={{ height: `${(d.n / maxDay) * 100}%` }} />
                    <small>{d.label}</small>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="section-block">
            <div className="section-head"><Icon name="layers" size={16} /><span className="grow">What fills your inbox</span></div>
            <div className="card pad-card hbars">
              {(Object.keys(stats.cats) as Category[]).map((c) => (
                <div key={c} className="hbar" title={`${CATEGORY_LABEL[c]}: ${stats.cats[c]}`}>
                  <span className="hbar-label">{CATEGORY_LABEL[c]}</span>
                  <span className="hbar-track"><i style={{ width: `${(stats.cats[c] / maxCat) * 100}%` }} /></span>
                  <b>{stats.cats[c]}</b>
                </div>
              ))}
              <div className="hbar-sep" />
              <div className="muted small" style={{ marginBottom: 6 }}>Top senders</div>
              {stats.senders.map((s) => (
                <div key={s.email} className="hbar" title={`${s.email}: ${s.n}`}>
                  <span className="hbar-label ellipsis">{s.name}</span>
                  <span className="hbar-track"><i style={{ width: `${(s.n / (stats.senders[0]?.n || 1)) * 100}%` }} /></span>
                  <b>{s.n}</b>
                </div>
              ))}
            </div>
          </section>

          <section className="section-block">
            <div className="section-head"><Icon name="users" size={16} /><span className="grow">Team workload</span>
              <button className="link small" onClick={() => onScreen('team')}>Open queue</button></div>
            <div className="card list-card">
              {team.map((t) => {
                const mine = assignments.filter((a) => a.assignee === t.id);
                const open = mine.filter((a) => a.status === 'open').length;
                const pending = mine.filter((a) => a.status === 'pending').length;
                const done = mine.filter((a) => a.status === 'done').length;
                return (
                  <div key={t.id} className="mini-mail">
                    <div className="avatar sm" style={{ background: t.color }}>{initials({ name: t.name, email: '' })}</div>
                    <div className="grow"><b>{t.name}</b><div className="muted small">{t.role}</div></div>
                    <span className="status-pill open" title="Open">{open}</span>
                    <span className="status-pill pending" title="Pending">{pending}</span>
                    <span className="status-pill done" title="Done">{done}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="section-block">
            <div className="section-head"><Icon name="shield" size={16} /><span className="grow">Security</span><span>{stats.risky.length} flagged</span></div>
            <div className="card list-card">
              {mail && stats.risky.length === 0 && <div className="pad-card muted">No suspicious senders found.</div>}
              {stats.risky.slice(0, 4).map(({ m, r }) => (
                <button key={`${m.accountId}:${m.uid}`} className="mini-mail" onClick={() => onOpen(m)}>
                  <span className={`risk-icon ${r.level}`}><Icon name="junk" size={16} /></span>
                  <div className="grow">
                    <div className="row-top"><b className="ellipsis">{m.from[0]?.email}</b><span className={`risk-pill ${r.level}`}>{r.level === 'high' ? 'Likely phishing' : 'Suspicious'}</span></div>
                    <div className="small muted ellipsis">{r.signals[0]}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>

          <section className="section-block">
            <div className="section-head"><Icon name="zap" size={16} /><span className="grow">Automation activity</span>
              <button className="link small" onClick={() => onScreen('workflows')}>Manage</button></div>
            <div className="card list-card">
              {log.length === 0 && <div className="pad-card muted">No workflow runs yet.</div>}
              {log.map((l, i) => (
                <div key={i} className="mini-mail">
                  <span className="saver-icon sm"><Icon name="zap" size={14} /></span>
                  <div className="grow"><b className="small">{l.workflow}</b><div className="muted small ellipsis">{l.count} email{l.count === 1 ? '' : 's'} · {l.actions}</div></div>
                  <span className="date">{fmtDate(l.at)}{l.auto ? ' · auto' : ''}</span>
                </div>
              ))}
              {Object.entries(saved.byKind).length > 0 && (
                <div className="pad-card small muted">Saved this week: {Object.entries(saved.byKind).map(([k, v]) => `${k} ${fmtMinutes(v)}`).join(' · ')}</div>
              )}
            </div>
          </section>
        </div>
        <div style={{ height: 24 }} />
      </div>
    </div>
  );
}
