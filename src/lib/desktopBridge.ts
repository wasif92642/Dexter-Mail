// The same Mail API as the Android plugin, served by the Electron main process.
import { askText } from './dialog';
import type { MailPluginApi } from './mail';
import { toLocalInput } from './util';
import type { DesktopBridge } from './platform';

export function createDesktopMail(bridge: DesktopBridge): MailPluginApi {
  // Electron's built-in confirm/alert can leave text fields unable to take focus on Windows.
  window.confirm = (m?: string) => bridge.confirm(String(m ?? ''));
  window.alert = (m?: string) => bridge.alert(String(m ?? ''));
  routeHttpThroughMain(bridge);

  return new Proxy({} as MailPluginApi, {
    get(_t, method: string) {
      if (method === 'then') return undefined;
      if (method === 'addListener') {
        return async (event: string, cb: (d: unknown) => void) => {
          const off = bridge.on(event, cb);
          return { remove: async () => off() };
        };
      }
      if (method === 'setSystemBars') {
        return () => bridge.invoke('setSystemBars', { theme: localStorage.getItem('theme') || 'system' });
      }
      // The phone opens its calendar app for these two; here the app asks itself.
      if (method === 'addToCalendar') return (o: { title?: string; start?: number }) => addEvent(bridge, o);
      if (method === 'openCalendarEvent') {
        return async ({ id }: { id: number }) => {
          if (bridge.confirm('Remove this event from Dexter Mail?')) await bridge.invoke('deleteCalendarEvent', { id });
        };
      }
      return (args?: unknown) => bridge.invoke(method, args);
    },
  });
}

async function addEvent(bridge: DesktopBridge, o: { title?: string; start?: number }) {
  if (o.start) return bridge.invoke('addToCalendar', o);
  const title = await askText('New event', { value: o.title, ok: 'Next' });
  if (!title?.trim()) return;
  const when = await askText('When does it start?', { type: 'datetime-local', value: toLocalInput(Date.now() + 3_600_000), ok: 'Add' });
  if (when) await bridge.invoke('addToCalendar', { ...o, title: title.trim(), start: new Date(when).getTime() });
}

/** AI providers and unsubscribe links do not allow browser (CORS) requests; the phone app has the same bypass. */
function routeHttpThroughMain(bridge: DesktopBridge) {
  const local = window.fetch.bind(window);
  let seq = 0;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/^https?:/i.test(url)) return local(input, init);
    const id = `h${++seq}`;
    const signal = init?.signal;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const abort = () => { bridge.invoke('httpAbort', { id }); };
    signal?.addEventListener('abort', abort);
    try {
      const r = await bridge.invoke('http', {
        id, url, method: init?.method || 'GET',
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return new Response([101, 204, 205, 304].includes(r.status) ? null : r.body, { status: r.status, headers: r.headers });
    } catch (e) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      throw e;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  };
}
