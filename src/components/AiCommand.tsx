import { useState } from 'react';
import type { Toast } from '../App';
import { aiReady, loadAiConfig, planActions, type AiAction } from '../ai/ai';
import { parseWhen } from '../lib/automations';
import { Mail } from '../lib/mail';
import { suggestContacts } from '../lib/prefs';
import { addTask, fmtDue } from '../lib/tasks';
import { errMsg } from '../lib/util';
import type { Draft } from './Compose';
import { Icon, type IconName } from './Icons';
import { AiDots } from './ui';

interface Props { onCompose(d: Partial<Draft>): void; onAsk(q: string): void; onChanged(): void; toast: Toast }

const RULE_TEXT = { move: 'move it to', read: 'mark it as read', flag: 'flag it', delete: 'DELETE it', mute: 'don’t notify me' };

function describe(a: AiAction): { icon: IconName; title: string; detail: string; button: string } {
  const when = (s?: string | null) => { const t = parseWhen(s); return t ? fmtDue(t) : ''; };
  switch (a.type) {
    case 'task': return { icon: 'tasks', title: a.title, detail: when(a.due) ? `Reminder ${when(a.due)}` : 'No reminder', button: 'Add task' };
    case 'event': return { icon: 'calendar', title: a.title, detail: [when(a.start), a.location].filter(Boolean).join(' · '), button: 'Add event' };
    case 'email': return { icon: 'pen', title: a.subject || 'New email', detail: `${a.to ? `To ${a.to} — ` : ''}${a.body.slice(0, 160)}`, button: 'Review email' };
    case 'rule': return { icon: 'filter', title: 'New inbox rule', detail: `When ${a.field === 'any' ? 'anything' : a.field} contains “${a.contains}”, ${RULE_TEXT[a.action]}${a.action === 'move' ? ` “${a.folder}”` : ''}.`, button: 'Turn on' };
    case 'ask': return { icon: 'question', title: a.question, detail: 'Search your mail for the answer', button: 'Ask' };
  }
}

/** "Tell AI what to do": nothing runs until the user taps the button on the proposed action. */
export function AiCommand({ onCompose, onAsk, onChanged, toast }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [actions, setActions] = useState<AiAction[]>([]);

  async function plan() {
    if (!text.trim() || busy) return;
    if (!aiReady(await loadAiConfig())) return toast('Add an AI key in Settings → AI', 'err');
    setBusy(true);
    setActions([]);
    try {
      const a = await planActions(text.trim());
      if (!a.length) toast('I couldn’t turn that into an action. Try “Remind me to…”', 'err');
      setActions(a);
    } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); }
  }

  async function run(a: AiAction) {
    try {
      if (a.type === 'task') {
        await addTask({ title: a.title, due: parseWhen(a.due) });
        toast('Task added');
        onChanged();
      } else if (a.type === 'event') {
        const start = parseWhen(a.start);
        if (!start) throw new Error('The date wasn’t understood. Try saying the day and time.');
        await Mail.addToCalendar({ title: a.title, start, end: parseWhen(a.end) ?? start + 3_600_000, location: a.location });
      } else if (a.type === 'email') {
        const to = a.to && !a.to.includes('@') ? suggestContacts(a.to, 1)[0]?.email ?? '' : a.to ?? '';
        onCompose({ to, subject: a.subject || '', body: a.body });
      } else if (a.type === 'rule') {
        const { value } = await Mail.secureGet({ key: 'rules' });
        const rules = value ? JSON.parse(value) : [];
        rules.push({ id: 'r' + Date.now(), enabled: true, accountId: '', field: a.field, contains: a.contains, action: a.action, folder: a.folder || '' });
        await Mail.secureSet({ key: 'rules', value: JSON.stringify(rules) });
        toast('Rule is on for new mail · manage it in Settings → Rules');
      } else {
        onAsk(a.question);
      }
      setActions((l) => l.filter((x) => x !== a));
      setText('');
    } catch (e) { toast(errMsg(e), 'err'); }
  }

  return (
    <div className="group">
      <div className="card command">
        <Icon name="sparkle" size={18} className="ai-ink" />
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && plan()} placeholder="Tell AI: remind me to call Sam at 3pm" />
        <button className="icon-btn sm" aria-label="Speak" onClick={() => Mail.dictate({ prompt: 'What should I do?' }).then((r) => r.text && setText(r.text)).catch((e) => toast(errMsg(e), 'err'))}><Icon name="mic" size={18} /></button>
        <button className="icon-btn sm ai-ink" aria-label="Go" disabled={busy || !text.trim()} onClick={plan}><Icon name="send" size={18} /></button>
      </div>
      {busy && <div className="pad-card"><AiDots /></div>}
      {actions.map((a, i) => {
        const d = describe(a);
        return (
          <div key={i} className="card command-result">
            <Icon name={d.icon} size={20} className="ai-ink" />
            <div className="grow"><b>{d.title}</b><small className="muted block">{d.detail}</small></div>
            <button className="btn sm primary" onClick={() => run(a)}>{d.button}</button>
          </div>
        );
      })}
    </div>
  );
}
