import { useState } from 'react';
import { Browser } from '@capacitor/browser';
import type { Toast } from '../App';
import { aiReady, chat, loadAiConfig } from '../ai/ai';
import { errMsg } from '../lib/util';
import { Icon } from './Icons';

const ENGINES = [
  { id: 'google', label: 'Google', url: 'https://www.google.com/search?q=' },
  { id: 'ddg', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  { id: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=' },
];

export function WebSearch({ initial, onBack, toast }: { initial?: string; onBack(): void; toast: Toast }) {
  const [q, setQ] = useState(initial || '');
  const [engine, setEngine] = useState(() => localStorage.getItem('engine') || 'google');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);

  function openSearch() {
    if (!q.trim()) return;
    localStorage.setItem('engine', engine);
    const e = ENGINES.find((x) => x.id === engine)!;
    Browser.open({ url: e.url + encodeURIComponent(q.trim()), toolbarColor: '#0f172a' });
  }

  async function askAi() {
    if (!q.trim()) return;
    const cfg = await loadAiConfig();
    if (!aiReady(cfg)) return toast('Add an AI key in Settings → AI', 'err');
    setBusy(true);
    setAnswer('');
    try {
      setAnswer(await chat(q.trim(), {
        webSearch: true,
        system: 'You are a research assistant. Use web search results when available. Be concise and include source links at the end.',
        maxTokens: 1200,
      }));
    } catch (e) { setAnswer(errMsg(e)); } finally { setBusy(false); }
  }

  const linkify = (t: string) => t.split(/(https?:\/\/[^\s)\]]+)/g).map((part, i) =>
    /^https?:/.test(part) ? <a key={i} href="#" onClick={(e) => { e.preventDefault(); Browser.open({ url: part }); }}>{part}</a> : part);

  return (
    <div className="screen-inner">
      <header className="topbar">
        <button className="icon-btn" onClick={onBack}><Icon name="back" /></button>
        <div className="title">Web search</div>
      </header>
      <div className="form-scroll">
        <div className="form-card">
          <div className="search-row">
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the internet…" enterKeyHint="search"
              onKeyDown={(e) => e.key === 'Enter' && openSearch()} />
          </div>
          <div className="chips flat">
            {ENGINES.map((e) => <button key={e.id} className={`chip ${engine === e.id ? 'on' : ''}`} onClick={() => setEngine(e.id)}>{e.label}</button>)}
          </div>
          <div className="row-actions">
            <button className="btn" onClick={openSearch}><Icon name="globe" size={18} /> Open results</button>
            <button className="btn primary" disabled={busy} onClick={askAi}><Icon name="sparkle" size={18} /> Ask AI (with web)</button>
          </div>
          <p className="muted small">“Ask AI” uses live web search on Gemini, OpenRouter, OpenAI and Claude. With a custom provider it answers from the model’s own knowledge.</p>
        </div>
        {(busy || answer) && (
          <div className="ai-card">
            <div className="ai-card-head"><Icon name="sparkle" size={16} /> AI answer</div>
            {busy ? <div className="dots"><span /><span /><span /></div> : <div className="ai-text">{linkify(answer)}</div>}
            {answer && !busy && <button className="link small" onClick={() => navigator.clipboard?.writeText(answer).then(() => toast('Copied'))}>Copy answer</button>}
          </div>
        )}
      </div>
    </div>
  );
}
