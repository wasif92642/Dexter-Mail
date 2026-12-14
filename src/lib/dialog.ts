// In-app text prompt. window.prompt() does not exist in Electron and cannot mask a password.

interface Options { value?: string; password?: boolean; type?: string; ok?: string; hint?: string }

export function askText(label: string, opt: Options = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
      const n = document.createElement(tag);
      n.className = cls;
      n.textContent = text;
      return n;
    };
    const wrap = el('div', 'sheet-wrap dialog-wrap');
    const form = el('form', 'sheet dialog');
    const input = el('input');
    input.type = opt.password ? 'password' : opt.type || 'text';
    input.value = opt.value || '';
    input.autocomplete = 'off';
    input.setAttribute('autocapitalize', 'off');
    const actions = el('div', 'row-actions');
    const cancel = el('button', 'btn ghost', 'Cancel');
    cancel.type = 'button';
    const ok = el('button', 'btn primary', opt.ok || 'OK');
    ok.type = 'submit';
    actions.append(cancel, ok);
    form.append(el('h3', '', label));
    if (opt.hint) form.append(el('p', 'muted small', opt.hint));
    form.append(input, actions);
    wrap.append(form);

    const done = (v: string | null) => { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    form.addEventListener('submit', (e) => { e.preventDefault(); done(input.value); });
    cancel.addEventListener('click', () => done(null));
    wrap.addEventListener('click', (e) => { if (e.target === wrap) done(null); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(wrap);
    input.focus();
    input.select();
  });
}
