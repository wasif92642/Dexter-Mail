import { useEffect, useState } from 'react';
import type { Item, Toast } from '../App';
import { aiAllows, aiReady, loadAiConfig } from '../ai/ai';
import { useAiConfig } from '../ai/useAiConfig';
import { buildPlan, draftReply, getPlan, hasDraft, onPlanChanged, savePlan, type Plan, type PlanTask, type Priority } from '../lib/automations';
import { Mail, fmtAddr, type Account } from '../lib/mail';
import { addTask, fmtDue, updateTask } from '../lib/tasks';
import { avatarColor, errMsg, initials } from '../lib/util';
import { Icon } from './Icons';
import { AiDots } from './ui';

const GROUPS: { id: Priority; label: string }[] = [
  { id: 'now', label: 'Do first' },
  { id: 'today', label: 'Today' },
  { id: 'later', label: 'Can wait' },
];

interface Props { accounts: Account[]; onOpen(i: Item): void; onChanged(): void; toast: Toast }

export function DailyPlan({ accounts, onOpen, onChanged, toast }: Props) {
  const [plan, setPlan] = useState<Plan | null>(getPlan);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState('');
  const [showSkip, setShowSkip] = useState(false);
  const aiCfg = useAiConfig();

  useEffect(() => onPlanChanged(() => setPlan(getPlan())), []);

  async function generate() {
    if (!aiReady(await loadAiConfig())) return toast('Add an AI key in Settings → AI', 'err');
    setBusy(true);
    try { setPlan(await buildPlan(accounts)); } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); }
  }

  const update = (id: string, patch: Partial<PlanTask>) => {
    const p = getPlan() || plan!;
    const next = { ...p, tasks: p.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
    setPlan(next);
    savePlan(next);
  };

  async function tick(t: PlanTask) {
    update(t.id, { done: !t.done });
    if (t.taskId) { await updateTask(t.taskId, { done: !t.done }); onChanged(); }
  }

  async function keep(t: PlanTask) {
    const m = t.mail;
    const task = await addTask({
      title: t.title, note: t.why, due: t.due, priority: t.priority === 'now' ? 'high' : 'normal',
      source: m && { accountId: m.accountId, folder: m.folder, uid: m.uid, subject: m.subject, from: m.from },
    });
    update(t.id, { taskId: task.id });
    toast(t.due && t.due > Date.now() ? `Saved · reminder ${fmtDue(t.due)}` : 'Saved to Tasks');
    onChanged();
  }

  async function draft(t: PlanTask) {
    setDrafting(t.id);
    try {
      await draftReply(t.mail!, accounts.find((a) => a.id === t.mail!.accountId));
      toast('Draft saved to your Drafts folder – review & send');
    } catch (e) { toast(errMsg(e), 'err'); } finally { setDrafting(''); }
  }

  async function clearSkipped() {
    const p = plan!;
    try {
      const groups = new Map<string, Item[]>();
      p.skip.forEach((m) => groups.set(m.accountId, [...(groups.get(m.accountId) || []), m]));
      for (const [accountId, list] of groups) await Mail.setFlags({ accountId, folder: 'INBOX', uids: list.map((m) => m.uid), seen: true });
      const next = { ...p, skip: [] };
      setPlan(next);
      savePlan(next);
      toast(`Marked ${p.skip.length} as read`);
      onChanged();
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  const done = plan?.tasks.filter((t) => t.done).length ?? 0;
  const total = plan?.tasks.length ?? 0;

  return (
    <>
      <div className="ai-hero">
        <div className="grow">
          <b>{plan ? plan.headline : 'Plan my day'}</b>
          <p>{plan ? `Updated ${new Date(plan.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'A clear summary and a checklist for today.'}</p>
        </div>
        <button className="btn primary" disabled={busy} onClick={generate}><Icon name={plan ? 'refresh' : 'sparkle'} size={17} className={busy && plan ? 'spin' : ''} /> {plan ? 'Refresh' : 'Summarize'}</button>
      </div>

      {busy && !plan && <div className="ai-card"><AiDots /></div>}

      {plan && (
        <>
          {plan.overview && <div className="group"><div className="card pad-card plan-overview">{plan.overview}</div></div>}

          {total > 0 && (
            <div className="group">
              <div className="group-title">My checklist <span>{done}/{total} done</span></div>
              <div className="progress"><i style={{ width: `${(done / total) * 100}%` }} /></div>
              {GROUPS.map((g) => {
                const list = plan.tasks.filter((t) => t.priority === g.id);
                if (!list.length) return null;
                return (
                  <div key={g.id}>
                    <div className={`prio-label ${g.id}`}>{g.label}</div>
                    <div className="card list-card">
                      {list.map((t) => (
                        <div key={t.id} className={`task-row ${t.done ? 'done' : ''}`}>
                          <button className="task-check" onClick={() => tick(t)} aria-label={t.done ? 'Mark not done' : 'Mark done'}><Icon name={t.done ? 'checkCircle' : 'circle'} size={22} /></button>
                          <div className="grow">
                            <div className="task-title">{t.title}</div>
                            {t.why && <div className="plan-why">{t.why}</div>}
                            {t.due && <div className="task-meta"><span className={t.due < Date.now() && !t.done ? 'danger' : ''}>{fmtDue(t.due)}</span></div>}
                            {!t.done && (
                              <div className="plan-actions">
                                {t.mail && <button className="chip sm" onClick={() => onOpen(t.mail!)}><Icon name="mail" size={13} /> Open email</button>}
                                {t.mail && !hasDraft(t.mail) && aiAllows(aiCfg, t.mail.accountId) && <button className="chip sm ai" disabled={!!drafting} onClick={() => draft(t)}><Icon name="sparkle" size={13} /> {drafting === t.id ? 'Writing…' : 'Draft reply'}</button>}
                                {!t.taskId && <button className="chip sm" onClick={() => keep(t)}><Icon name="plus" size={13} /> Save task</button>}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {plan.reads.length > 0 && (
            <div className="group">
              <div className="group-title">Worth reading <span>{plan.reads.length}</span></div>
              <div className="card list-card">
                {plan.reads.map((r) => (
                  <button key={`${r.mail.accountId}${r.mail.uid}`} className="read-row" onClick={() => onOpen(r.mail)}>
                    <span className="avatar sm" style={{ background: avatarColor(r.mail.from[0]?.email || '') }}>{initials(r.mail.from[0])}</span>
                    <span className="grow">
                      <b className="block ellipsis">{fmtAddr(r.mail.from[0])}</b>
                      <small className="muted block ellipsis">{r.mail.subject}</small>
                      <span className="read-gist">{r.gist}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {plan.skip.length > 0 && (
            <div className="group">
              <div className="group-title">Safe to skip <span>{plan.skip.length}</span>
                <button className="link small push" onClick={() => setShowSkip((s) => !s)}>{showSkip ? 'Hide' : 'Review'}</button>
              </div>
              {showSkip && (
                <div className="card list-card">
                  {plan.skip.map((m) => (
                    <button key={`${m.accountId}${m.uid}`} className="mini-mail" onClick={() => onOpen(m)}>
                      <span className="grow ellipsis"><b>{fmtAddr(m.from[0])}</b><small className="muted block ellipsis">{m.subject}</small></span>
                    </button>
                  ))}
                  <div className="pad-card"><button className="btn block" onClick={clearSkipped}><Icon name="mailOpen" size={16} /> Mark all {plan.skip.length} as read</button></div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}
