import { Mail, isDesktop, isNative } from './mail';
import { applyLayout } from './layout';

const media = window.matchMedia('(prefers-color-scheme: dark)');

export function isDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : media.matches;
}

/** Keeps the Android status/navigation bar icons readable for the current theme. */
export function syncSystemBars() {
  if (isNative || isDesktop) Mail.setSystemBars({ dark: isDark() }).catch(() => {});
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', isDark() ? '#0b0f19' : '#ffffff');
}

export function applyTheme(t: string) {
  if (t === 'system') { localStorage.removeItem('theme'); delete document.documentElement.dataset.theme; }
  else { localStorage.setItem('theme', t); document.documentElement.dataset.theme = t; }
  syncSystemBars();
}

export function initTheme() {
  const t = localStorage.getItem('theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  syncSystemBars();
  media.addEventListener?.('change', syncSystemBars);
  if (isDesktop) document.documentElement.classList.add('desktop');
  applyLayout();
  if (isNative) {
    // Fallback in case the native inset injection ran before the page loaded.
    Mail.getInsets().then((i) => {
      const s = document.documentElement.style;
      if (i.top != null) s.setProperty('--sat', `${i.top}px`);
      if (i.bottom != null) s.setProperty('--sab', `${i.bottom}px`);
    }).catch(() => {});
  }
}
