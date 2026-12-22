import { useEffect, useRef, useState } from 'react';
import { DEFAULT_LAYOUT, LIMITS, applyLayout, getLayout, onLayout, setLayout } from '../lib/layout';

/**
 * Drag handles for the desktop three-pane layout: one between the sidebar and the list,
 * one between the list and the reading pane. Double-click resets, arrow keys nudge.
 */
export function PaneResizers() {
  const [layout, setL] = useState(getLayout);
  const [dragging, setDragging] = useState<'' | 'side' | 'list'>('');
  const start = useRef({ x: 0, w: 0 });

  useEffect(() => {
    applyLayout();
    const off = onLayout(setL);
    const onResize = () => applyLayout();
    window.addEventListener('resize', onResize);
    return () => { off(); window.removeEventListener('resize', onResize); };
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const w = start.current.w + (e.clientX - start.current.x);
      if (dragging === 'side') {
        // Dragging far to the left folds the sidebar away, like most mail apps.
        if (w < LIMITS.side[0] - 80) setLayout({ sideHidden: true }, false);
        else setLayout({ side: w, sideHidden: false }, false);
      } else setLayout({ list: w }, false);
    };
    const up = () => { setDragging(''); setLayout({}, true); };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.documentElement.classList.add('resizing');
    return () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.documentElement.classList.remove('resizing');
    };
  }, [dragging]);

  const begin = (which: 'side' | 'list') => (e: React.PointerEvent) => {
    e.preventDefault();
    const el = document.documentElement;
    const cur = parseInt(getComputedStyle(el).getPropertyValue(which === 'side' ? '--side-w' : '--list-w')) || 0;
    start.current = { x: e.clientX, w: which === 'side' && layout.sideHidden ? LIMITS.side[0] : cur };
    setDragging(which);
  };
  const keys = (which: 'side' | 'list') => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16;
    const d = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    if (!d) return;
    e.preventDefault();
    setLayout(which === 'side' ? { side: layout.side + d, sideHidden: false } : { list: layout.list + d });
  };

  return (
    <>
      <div className={`pane-resizer side ${dragging === 'side' ? 'active' : ''}`} role="separator" aria-orientation="vertical"
        aria-label="Resize sidebar" tabIndex={0} title="Drag to resize · double-click to reset"
        onPointerDown={begin('side')} onKeyDown={keys('side')}
        onDoubleClick={() => setLayout({ side: DEFAULT_LAYOUT.side, sideHidden: false })} />
      <div className={`pane-resizer list ${dragging === 'list' ? 'active' : ''}`} role="separator" aria-orientation="vertical"
        aria-label="Resize message list" tabIndex={0} title="Drag to resize · double-click to reset"
        onPointerDown={begin('list')} onKeyDown={keys('list')}
        onDoubleClick={() => setLayout({ list: DEFAULT_LAYOUT.list })} />
    </>
  );
}
