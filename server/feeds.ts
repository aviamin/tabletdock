import { dayKey, type AgendaDTO, type EventDTO, type GithubDTO, type NewsDTO } from '../shared';

/** Calendar links (iCalendar), news feeds (RSS and Atom) and GitHub's public contribution graph. No account or key for any. */

const MAX_BYTES = 6 * 1024 * 1024;
export async function getText(url: string, fetchFn: typeof fetch): Promise<string | null> {
  try {
    const r = await fetchFn(url, { headers: { 'user-agent': 'TabletDock', accept: '*/*' }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok || Number(r.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
    const b = await r.arrayBuffer();
    return b.byteLength > MAX_BYTES ? null : new TextDecoder().decode(b);
  } catch { return null; }
}

// ---- calendar

/** Clock time in a zone, as if it were UTC. */
function wall(ms: number, zone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(ms).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second);
}
/** The moment a zone's clock shows this time; a bad zone means this PC's own. */
function fromWall(asUtc: number, zone: string | null): number {
  if (zone) {
    try {
      let t = asUtc - (wall(asUtc, zone) - asUtc);
      t += asUtc - wall(t, zone);
      return t;
    } catch { /* an unknown zone name */ }
  }
  const d = new Date(asUtc);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime();
}

interface When { asUtc: number; zone: string | null; utc: boolean; allDay: boolean }
function when(value: string, params: string): When | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const asUtc = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return { asUtc, zone: /TZID="?([^";:]+)/i.exec(params)?.[1] ?? null, utc: !!m[7], allDay: !m[4] };
}
const moment = (w: When, asUtc = w.asUtc) => (w.utc ? asUtc : fromWall(asUtc, w.allDay ? null : w.zone));

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY_MS = 86_400_000;

/** The starts (clock time as UTC) of a repeating event up to `until`. Daily, weekly, monthly and yearly, with INTERVAL, COUNT, UNTIL, BYDAY and BYMONTHDAY. */
export function* repeats(start: number, rule: string, until: number): Generator<number> {
  const r = Object.fromEntries(rule.toUpperCase().split(';').map(p => p.split('=')) as [string, string][]);
  const every = Math.max(1, Number(r.INTERVAL) || 1), count = Number(r.COUNT) || Infinity;
  const stop = r.UNTIL ? Math.min(until, (when(r.UNTIL, '')?.asUtc ?? until) + (r.UNTIL.includes('T') ? 0 : DAY_MS - 1)) : until;
  const by = (r.BYDAY?.split(',') ?? []).map(d => ({ n: parseInt(d, 10) || 0, day: DAYS.indexOf(d.slice(-2)) })).filter(d => d.day >= 0);
  const s = new Date(start), time = start % DAY_MS, midnight = start - time;
  let given = 0;
  for (let i = 0; i < 6000; i++) {
    let days: number[] = [];
    if (r.FREQ === 'DAILY') days = [midnight + i * every * DAY_MS].filter(d => !by.length || by.some(b => b.day === new Date(d).getUTCDay()));
    else if (r.FREQ === 'WEEKLY') {
      const monday = midnight - ((s.getUTCDay() + 6) % 7) * DAY_MS + i * every * 7 * DAY_MS;
      days = (by.length ? by.map(b => b.day) : [s.getUTCDay()]).map(d => monday + ((d + 6) % 7) * DAY_MS);
    } else if (r.FREQ === 'MONTHLY' || r.FREQ === 'YEARLY') {
      const y = s.getUTCFullYear() + (r.FREQ === 'YEARLY' ? i * every : 0), m = (r.FREQ === 'YEARLY' && r.BYMONTH ? Number(r.BYMONTH) - 1 : s.getUTCMonth()) + (r.FREQ === 'MONTHLY' ? i * every : 0);
      const first = new Date(Date.UTC(y, m, 1)), len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      if (by.length) {
        for (const b of by) {
          const all = Array.from({ length: len }, (_, k) => k + 1).filter(k => new Date(Date.UTC(y, m, k)).getUTCDay() === b.day);
          for (const k of b.n > 0 ? all.slice(b.n - 1, b.n) : b.n < 0 ? all.slice(b.n, b.n === -1 ? undefined : b.n + 1) : all) days.push(Date.UTC(y, m, k));
        }
      } else for (const k of (r.BYMONTHDAY ?? String(s.getUTCDate())).split(',').map(Number)) { const d = k < 0 ? len + 1 + k : k; if (d >= 1 && d <= len) days.push(first.getTime() + (d - 1) * DAY_MS); }
    } else { yield start; return; }
    for (const d of days.sort((a, b) => a - b)) {
      const t = d + time;
      if (t < start) continue;
      if (t > stop || ++given > count) return;
      yield t;
    }
    if (midnight + i * DAY_MS > stop && !days.length && r.FREQ === 'DAILY') return;
  }
}

const plain = (s: string) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').replace(/\s+/g, ' ').trim();

/** The events of an iCalendar file that touch [from, to), soonest first, at most 60. */
export function parseIcs(text: string, from: number, to: number): EventDTO[] {
  const out: EventDTO[] = [], moved = new Set<string>();
  const blocks = text.replace(/\r?\n[ \t]/g, '').split(/^BEGIN:VEVENT\s*$/m).slice(1).map(b => b.split(/^END:VEVENT/m)[0]!);
  const parsed = blocks.map((b) => {
    // Alarms inside an event have their own lines.
    const lines = b.replace(/^BEGIN:VALARM[\s\S]*?^END:VALARM\s*$/gm, '').split(/\r?\n/);
    const all = (k: string) => lines.map(l => new RegExp(`^${k}((?:;[^:]*)?):(.*)$`, 'i').exec(l)).filter(m => m !== null);
    const get = (k: string) => all(k)[0];
    const s = get('DTSTART'), e = get('DTEND'), rid = get('RECURRENCE-ID');
    const uid = get('UID')?.[2] ?? '', start = s ? when(s[2]!, s[1]!) : null, end = e ? when(e[2]!, e[1]!) : null, was = rid ? when(rid[2]!, rid[1]!) : null;
    if (was) moved.add(`${uid} ${moment(was)}`);
    const dur = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(get('DURATION')?.[2] ?? '');
    return { uid, start, end, was, rule: get('RRULE')?.[2], skip: all('EXDATE').flatMap(m => m[2]!.split(',').map(v => when(v, m[1]!)).filter(w => w !== null).map(w => moment(w))),
      length: dur ? ((+(dur[1] ?? 0) * 7 + +(dur[2] ?? 0)) * 24 + +(dur[3] ?? 0)) * 3_600_000 + +(dur[4] ?? 0) * 60_000 : null,
      title: plain(get('SUMMARY')?.[2] ?? '') || 'Busy', where: plain(get('LOCATION')?.[2] ?? ''), off: /CANCELLED/i.test(get('STATUS')?.[2] ?? '') };
  });
  for (const p of parsed) {
    if (!p.start || p.off) continue;
    const length = Math.max(0, p.end ? moment(p.end) - moment(p.start) : p.length ?? (p.start.allDay ? DAY_MS : 0));
    const starts = p.rule && !p.was ? repeats(p.start.asUtc, p.rule, to + DAY_MS) : [p.start.asUtc];
    for (const asUtc of starts) {
      const start = moment(p.start, asUtc);
      if (start >= to) break;
      if (start + Math.max(length, 1) <= from || p.skip.includes(start) || (!p.was && moved.has(`${p.uid} ${start}`))) continue;
      out.push({ title: p.title.slice(0, 120), where: p.where.slice(0, 120), start, end: start + length, allDay: p.start.allDay });
      if (out.length > 2000) break;
    }
  }
  return out.sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay)).slice(0, 60);
}

export async function fetchAgenda(url: string, fetchFn: typeof fetch, now = Date.now()): Promise<AgendaDTO> {
  const t = await getText(url, fetchFn);
  if (!t || !/BEGIN:VCALENDAR/i.test(t)) return { set: true, error: true, events: [] };
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  return { set: true, error: false, events: parseIcs(t, today.getTime(), now + 45 * DAY_MS) };
}

// ---- news

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };
const decode = (s: string): string => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, '')
  .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))) : NAMED[e.toLowerCase()] ?? m)).replace(/\s+/g, ' ').trim();

export function parseFeed(xml: string): NewsDTO['items'] {
  const out: NewsDTO['items'] = [];
  for (const m of xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)) {
    const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(m[0])?.[1] ?? '');
    const at = Date.parse(/<(?:pubDate|published|updated|dc:date)[^>]*>([^<]*)</i.exec(m[0])?.[1] ?? '');
    if (title) out.push({ title: title.slice(0, 200), at: Number.isNaN(at) ? null : at });
    if (out.length >= 20) break;
  }
  return out;
}

// ---- GitHub

export async function fetchGithub(user: string, fetchFn: typeof fetch, today = dayKey(new Date())): Promise<GithubDTO> {
  const html = await getText(`https://github.com/users/${encodeURIComponent(user)}/contributions`, fetchFn);
  const days = [...(html ?? '').matchAll(/<td[^>]*\bdata-date="(\d{4}-\d\d-\d\d)"[^>]*>/g)]
    .map(m => ({ date: m[1]!, level: Math.min(4, Number(/data-level="(\d)"/.exec(m[0])?.[1] ?? 0)) }))
    // GitHub's day starts at midnight UTC, so its last square can be tomorrow here, which would end every streak.
    .filter(d => d.date <= today).sort((a, b) => a.date.localeCompare(b.date)).slice(-371);
  const total = /([\d,]+)\s+contributions?\s+in the last year/i.exec(html ?? '')?.[1];
  return { user, error: !days.length, total: total ? Number(total.replace(/,/g, '')) : null, days };
}
