// Minimal iCalendar (RFC 5545) parsing for meeting invites, and REPLY generation for Accept/Decline.

export interface IcsProp { name: string; params: Record<string, string>; value: string; raw: string }
export interface IcsEvent {
  method: string;
  uid: string;
  summary: string;
  description: string;
  location: string;
  start: number;
  end: number;
  allDay: boolean;
  organizerEmail: string;
  organizerName: string;
  sequence: string;
  rawProps: IcsProp[];
}

function unfold(text: string) {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function parseLine(line: string): IcsProp | null {
  const idx = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/); // first colon outside quotes
  if (idx < 0) return null;
  const head = line.slice(0, idx);
  const value = line.slice(idx + 1);
  const [name, ...ps] = head.split(';');
  const params: Record<string, string> = {};
  ps.forEach((p) => { const [k, v] = p.split('='); if (k) params[k.toUpperCase()] = (v || '').replace(/^"|"$/g, ''); });
  return { name: name.toUpperCase(), params, value, raw: line };
}

const unescape = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

function parseDate(p?: IcsProp): { ms: number; allDay: boolean } {
  if (!p) return { ms: 0, allDay: false };
  const v = p.value.trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return { ms: Date.parse(v) || 0, allDay: false };
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h) return { ms: new Date(+y, +mo - 1, +d).getTime(), allDay: true };
  // Times with TZID are treated as phone-local time (good enough for most invites).
  if (z) return { ms: Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s || 0)), allDay: false };
  return { ms: new Date(+y, +mo - 1, +d, +h, +mi, +(s || 0)).getTime(), allDay: false };
}

export function parseIcs(text: string): IcsEvent | null {
  const lines = unfold(text);
  let method = '';
  let inEvent = false;
  const props: IcsProp[] = [];
  for (const l of lines) {
    if (/^METHOD:/i.test(l)) method = l.split(':')[1].trim().toUpperCase();
    if (/^BEGIN:VEVENT/i.test(l)) { inEvent = true; continue; }
    if (/^END:VEVENT/i.test(l)) break;
    if (inEvent) { const p = parseLine(l); if (p) props.push(p); }
  }
  if (!props.length) return null;
  const get = (n: string) => props.find((p) => p.name === n);
  const start = parseDate(get('DTSTART'));
  let end = parseDate(get('DTEND'));
  if (!end.ms) end = { ms: start.ms + (start.allDay ? 86_400_000 : 3_600_000), allDay: start.allDay };
  const org = get('ORGANIZER');
  return {
    method: method || 'PUBLISH',
    uid: get('UID')?.value || '',
    summary: unescape(get('SUMMARY')?.value || '(no title)'),
    description: unescape(get('DESCRIPTION')?.value || ''),
    location: unescape(get('LOCATION')?.value || ''),
    start: start.ms,
    end: end.ms,
    allDay: start.allDay,
    organizerEmail: (org?.value || '').replace(/^mailto:/i, ''),
    organizerName: org?.params.CN || '',
    sequence: get('SEQUENCE')?.value || '0',
    rawProps: props,
  };
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export type PartStat = 'ACCEPTED' | 'DECLINED' | 'TENTATIVE';

export function buildReply(ev: IcsEvent, me: { email: string; name?: string }, status: PartStat): string {
  const keep = ['DTSTART', 'DTEND', 'SUMMARY', 'ORGANIZER', 'LOCATION', 'RECURRENCE-ID'];
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Dexter Mail//EN',
    'VERSION:2.0',
    'METHOD:REPLY',
    'BEGIN:VEVENT',
    `UID:${ev.uid}`,
    `DTSTAMP:${stamp()}`,
    `SEQUENCE:${ev.sequence}`,
    ...ev.rawProps.filter((p) => keep.includes(p.name)).map((p) => p.raw),
    `ATTENDEE;PARTSTAT=${status}${me.name ? `;CN="${me.name.replace(/"/g, '')}"` : ''}:mailto:${me.email}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n');
}

export function fmtRange(start: number, end: number, allDay: boolean) {
  const s = new Date(start);
  const e = new Date(end);
  const day = s.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  if (allDay) return `${day} · All day`;
  const t = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return s.toDateString() === e.toDateString() ? `${day} · ${t(s)} – ${t(e)}` : `${day} ${t(s)} → ${e.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${t(e)}`;
}
