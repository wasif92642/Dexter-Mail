// Desktop pane sizes (sidebar / message list) and list density, kept per device in localStorage.

export type Density = 'comfortable' | 'compact';
export interface Layout { side: number; list: number; sideHidden: boolean; density: Density }

export const DEFAULT_LAYOUT: Layout = { side: 280, list: 420, sideHidden: false, density: 'comfortable' };
export const LIMITS = { side: [200, 520], list: [300, 760] } as const;
/** The reading pane always keeps at least this much room. */
const MIN_READING = 380;

const KEY = 'layout';
let current: Layout = (() => {
  try { return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULT_LAYOUT }; }
})();
const listeners = new Set<(l: Layout) => void>();

export const getLayout = () => current;
export const onLayout = (fn: (l: Layout) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.round(Math.min(hi, Math.max(lo, v)));

/** Writes the sizes to CSS variables; clamps so the reading pane never disappears. */
export function applyLayout(l: Layout = current) {
  const root = document.documentElement;
  const side = l.sideHidden ? 0 : clamp(l.side, LIMITS.side);
  const maxList = Math.max(LIMITS.list[0], window.innerWidth - side - MIN_READING);
  const list = Math.min(clamp(l.list, LIMITS.list), maxList);
  root.style.setProperty('--side-w', `${side}px`);
  root.style.setProperty('--list-w', `${list}px`);
  root.classList.toggle('side-hidden', l.sideHidden);
  root.classList.toggle('compact', l.density === 'compact');
}

export function setLayout(patch: Partial<Layout>, persist = true) {
  current = { ...current, ...patch };
  applyLayout(current);
  if (persist) { try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* full */ } }
  listeners.forEach((f) => f(current));
}

export const toggleSidebar = () => setLayout({ sideHidden: !current.sideHidden });
