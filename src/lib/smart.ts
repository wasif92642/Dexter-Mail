// Smart inbox: categories, VIP/importance, conversation grouping, pins, unsubscribe, offline cache, formatting.
import DOMPurify from 'dompurify';
import { Browser } from '@capacitor/browser';
import { Mail, type Account, type MessageBody, type MessageHeader } from './mail';
import { escapeHtml } from './util';

// ---------------- Categories ----------------

export type Category = 'people' | 'updates' | 'newsletters' | 'promotions';
export const CATEGORY_LABEL: Record<Category, string> = { people: 'People', updates: 'Updates', newsletters: 'Newsletters', promotions: 'Promotions' };

const PROMO = /\b(sale|% ?off|offer|deal|discount|coupon|promo|free shipping|limited time|save \d+|black friday|cyber monday|flash)\b/i;
const AUTOMATED = /(no-?reply|do-?not-?reply|notifications?|alerts?|updates?|mailer|news|info|support|billing|account|security|team|hello|digest|orders?|statements?|itinerary|receipts?|invoices?|tickets|status|shipping|\bap|\bci|builds?|people|hr|payroll|remittance)@/i;

const aiCats: Record<string, Category> = (() => { try { return JSON.parse(localStorage.getItem('aiCats') || '{}'); } catch { return {}; } })();
export function setAiCategory(messageId: string, c: Category) {
  aiCats[messageId] = c;
  const keys = Object.keys(aiCats);
  if (keys.length > 2000) keys.slice(0, 500).forEach((k) => delete aiCats[k]);
  try { localStorage.setItem('aiCats', JSON.stringify(aiCats)); } catch { /* full */ }
}

export const hasAiCategory = (messageId: string) => !!aiCats[messageId];

export function categorize(m: MessageHeader): Category {
  if (m.messageId && aiCats[m.messageId]) return aiCats[m.messageId];
  const from = m.from[0]?.email || '';
  if (m.bulk) return PROMO.test(m.subject) ? 'promotions' : 'newsletters';
  if (PROMO.test(m.subject) && AUTOMATED.test(from)) return 'promotions';
  if (AUTOMATED.test(from)) return 'updates';
  return 'people';
}

/** Mail from a real person, addressed to you, that you haven't answered yet. */
export function needsReply(m: MessageHeader, account?: Account): boolean {
  if (m.answered || categorize(m) !== 'people') return false;
  if (Date.now() - m.date > 14 * 86_400_000) return false;
  const me = account?.email.toLowerCase();
  return !me || m.to.some((a) => a.email.toLowerCase() === me) || m.cc.some((a) => a.email.toLowerCase() === me);
}

// ---------------- VIP & notification prefs (shared with native) ----------------

export interface NotifyPrefs { vipOnly: boolean; vips: string[]; quiet: { enabled: boolean; start: string; end: string } }
let notifyPrefs: NotifyPrefs = { vipOnly: false, vips: [], quiet: { enabled: false, start: '22:00', end: '07:00' } };

export async function loadNotifyPrefs(): Promise<NotifyPrefs> {
  const { value } = await Mail.secureGet({ key: 'notify_prefs' });
  if (value) { try { notifyPrefs = { ...notifyPrefs, ...JSON.parse(value) }; } catch { /* keep default */ } }
  return notifyPrefs;
}
export async function saveNotifyPrefs(p: NotifyPrefs) {
  notifyPrefs = p;
  await Mail.secureSet({ key: 'notify_prefs', value: JSON.stringify(p) });
}
export const isVip = (email?: string) => {
  const e = (email || '').toLowerCase();
  return !!e && notifyPrefs.vips.some((v) => { const x = v.trim().toLowerCase(); return x.startsWith('@') ? e.endsWith(x) : e === x; });
};

// ---------------- Pins ----------------

let pins: string[] = (() => { try { return JSON.parse(localStorage.getItem('pins') || '[]'); } catch { return []; } })();
export const pinKey = (m: { messageId?: string; uid: number }, accountId: string) => m.messageId || `${accountId}:${m.uid}`;
export const isPinned = (k: string) => pins.includes(k);
export function togglePin(k: string) {
  pins = pins.includes(k) ? pins.filter((x) => x !== k) : [k, ...pins].slice(0, 200);
  localStorage.setItem('pins', JSON.stringify(pins));
  return pins.includes(k);
}

// ---------------- Conversations ----------------

export const threadSubject = (s: string) => s.replace(/^\s*((re|fwd?|aw|wg|sv|tr)\s*(\[\d+\])?:\s*)+/i, '').trim().toLowerCase();

export function groupThreads<T extends MessageHeader & { accountId: string }>(items: T[]): T[][] {
  const map = new Map<string, T[]>();
  for (const m of items) {
    const k = `${m.accountId}|${threadSubject(m.subject) || `#${m.uid}`}`;
    const g = map.get(k);
    if (g) g.push(m); else map.set(k, [m]);
  }
  return [...map.values()]; // items are newest-first so groups keep that order
}

// ---------------- Unsubscribe ----------------

export async function unsubscribe(msg: MessageBody, accountId: string): Promise<string> {
  if (!msg.unsubscribe) throw new Error('No unsubscribe link in this email');
  const links = [...msg.unsubscribe.matchAll(/<([^>]+)>/g)].map((m) => m[1].trim());
  const http = links.find((l) => /^https:/i.test(l));
  const mailto = links.find((l) => /^mailto:/i.test(l));
  if (http && /One-Click/i.test(msg.unsubscribePost || '')) {
    const r = await fetch(http, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
    if (!r.ok) throw new Error(`Server replied ${r.status}`);
    return 'Unsubscribed';
  }
  if (mailto) {
    const [addr, query] = mailto.slice(7).split('?');
    const subject = new URLSearchParams(query || '').get('subject') || 'unsubscribe';
    await Mail.send({ accountId, to: decodeURIComponent(addr), subject, text: 'unsubscribe', html: '<p>unsubscribe</p>' });
    return 'Unsubscribe request sent';
  }
  if (http) { await Browser.open({ url: http }); return 'Opened unsubscribe page'; }
  throw new Error('No usable unsubscribe link');
}

// ---------------- Offline message cache ----------------

const CACHE_KEY = 'msgcache';
type CacheMap = Record<string, { t: number; m: MessageBody }>;
const readCache = (): CacheMap => { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; } };

export function getCachedMessage(key: string): MessageBody | null {
  return readCache()[key]?.m ?? null;
}
export function cacheMessage(key: string, m: MessageBody) {
  if ((m.html?.length || 0) + (m.text?.length || 0) > 250_000) return;
  const c = readCache();
  c[key] = { t: Date.now(), m };
  const keys = Object.keys(c).sort((a, b) => c[b].t - c[a].t);
  keys.slice(40).forEach((k) => delete c[k]);
  for (let i = 0; i < 5; i++) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); return; } catch {
      const ks = Object.keys(c).sort((a, b) => c[a].t - c[b].t);
      ks.slice(0, Math.ceil(ks.length / 3)).forEach((k) => delete c[k]);
    }
  }
}

// ---------------- Lightweight formatting (Markdown-style) ----------------

/** **bold**, _italic_, ~~strike~~, [link](url), "- " bullets, "1. " numbered lists. */
export function markdownToHtml(src: string): string {
  const inline = (s: string) => escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])_(.+?)_(?=[\s).,!?]|$)/g, '$1<i>$2</i>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2">$2</a>');
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  for (const line of src.split('\n')) {
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const type = ul ? 'ul' : ol ? 'ol' : null;
    if (list && type !== list) { out.push(`</${list}>`); list = null; }
    if (type && !list) { out.push(`<${type}>`); list = type; }
    if (type) out.push(`<li>${inline((ul || ol)![1])}</li>`);
    else out.push(line.trim() ? `${inline(line)}<br>` : '<br>');
  }
  if (list) out.push(`</${list}>`);
  return DOMPurify.sanitize(`<div style="font-family:sans-serif;font-size:14px;line-height:1.5">${out.join('')}</div>`);
}

export const markdownToText = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/~~(.+?)~~/g, '$1').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');
