import { describe, expect, it } from 'vitest';
import { fetchGithub, parseFeed, parseIcs, repeats } from '../server/feeds';
import { parseButtons, parseKeys, webUrl, DEFAULT_BUTTONS } from '../shared';

const cal = (...ev: string[]) => `BEGIN:VCALENDAR\r\n${ev.map(e => `BEGIN:VEVENT\r\n${e.trim().replace(/\n\s*/g, '\r\n')}\r\nEND:VEVENT`).join('\r\n')}\r\nEND:VCALENDAR`;
const at = (s: string) => Date.parse(s);
const starts = (text: string, from: string, to: string) => parseIcs(text, at(from), at(to)).map(e => new Date(e.start).toISOString());

describe('calendars', () => {
  it('reads UTC and zoned times, across a clock change', () => {
    const c = cal(`UID:a
      SUMMARY:Class\\, room 2
      DTSTART;TZID=America/New_York:20260302T090000
      DTEND;TZID=America/New_York:20260302T100000
      RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4
      EXDATE;TZID=America/New_York:20260304T090000`);
    // New York goes from UTC-5 to UTC-4 on 8 March 2026: the class stays at 9.
    expect(starts(c, '2026-03-01T00:00Z', '2026-04-01T00:00Z')).toEqual(['2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z', '2026-03-11T13:00:00.000Z']);
    expect(parseIcs(c, at('2026-03-01T00:00Z'), at('2026-04-01T00:00Z'))[0]).toMatchObject({ title: 'Class, room 2', allDay: false });
  });
  it('moves one meeting of a series, skips a cancelled one, and joins folded lines', () => {
    const c = cal(`UID:b
      SUMMARY:Standup
      DTSTART:20260601T080000Z
      DURATION:PT30M
      RRULE:FREQ=DAILY;UNTIL=20260603T235959Z`, `UID:b
      SUMMARY:Standup moved
      RECURRENCE-ID:20260602T080000Z
      DTSTART:20260602T110000Z
      DTEND:20260602T113000Z`, `UID:c
      STATUS:CANCELLED
      SUMMARY:No
      DTSTART:20260602T120000Z`).replace('SUMMARY:Standup moved', 'SUMMARY:Standup mo\r\n ved');
    const l = parseIcs(c, at('2026-06-01T00:00Z'), at('2026-06-10T00:00Z'));
    expect(l.map(e => [e.title, new Date(e.start).toISOString()])).toEqual([['Standup', '2026-06-01T08:00:00.000Z'], ['Standup moved', '2026-06-02T11:00:00.000Z'], ['Standup', '2026-06-03T08:00:00.000Z']]);
    expect(l[0]!.end - l[0]!.start).toBe(1_800_000);
  });
  it('counts months, years and the last Friday', () => {
    const go = (s: string, r: string, u: string) => [...repeats(at(s), r, at(u))].map(t => new Date(t).toISOString().slice(0, 10));
    expect(go('2026-01-31T10:00Z', 'FREQ=MONTHLY', '2026-06-01T00:00Z')).toEqual(['2026-01-31', '2026-03-31', '2026-05-31']);
    expect(go('2026-01-30T10:00Z', 'FREQ=MONTHLY;BYDAY=-1FR', '2026-04-01T00:00Z')).toEqual(['2026-01-30', '2026-02-27', '2026-03-27']);
    expect(go('2024-05-05T10:00Z', 'FREQ=YEARLY;INTERVAL=2', '2029-01-01T00:00Z')).toEqual(['2024-05-05', '2026-05-05', '2028-05-05']);
    expect(go('2026-01-05T10:00Z', 'FREQ=WEEKLY;INTERVAL=2', '2026-02-10T00:00Z')).toEqual(['2026-01-05', '2026-01-19', '2026-02-02']);
  });
  it('survives junk, and a rule that never ends', () => {
    expect(parseIcs('hello', 0, 1e13)).toEqual([]);
    expect(parseIcs(cal('SUMMARY:x\nDTSTART:never'), 0, 1e13)).toEqual([]);
    const old = cal('UID:z\nSUMMARY:Old\nDTSTART:20100101T080000Z\nDTEND:20100101T090000Z\nRRULE:FREQ=DAILY');
    expect(starts(old, '2026-06-01T00:00Z', '2026-06-03T00:00Z')).toEqual(['2026-06-01T08:00:00.000Z', '2026-06-02T08:00:00.000Z']);
  });
});

describe('news and GitHub', () => {
  it('reads RSS and Atom titles as plain text', () => {
    expect(parseFeed('<rss><channel><title>Site</title><item><title><![CDATA[Cats &amp; <b>dogs</b>]]></title><pubDate>Mon, 01 Jun 2026 10:00:00 GMT</pubDate></item></channel></rss>')).toEqual([{ title: 'Cats & dogs', at: at('2026-06-01T10:00Z') }]);
    expect(parseFeed('<feed><entry><title type="html">It&#8217;s &#x41;</title></entry></feed>')).toEqual([{ title: 'It’s A', at: null }]);
  });
  it('reads the public contribution graph', async () => {
    const html = '<h2>1,234 contributions\n in the last year</h2><td data-date="2026-06-02" data-level="3"></td><td data-level="1" data-date="2026-06-01"></td>';
    expect(await fetchGithub('a', async () => new Response(html), '2026-06-02')).toEqual({ user: 'a', error: false, total: 1234, days: [{ date: '2026-06-01', level: 1 }, { date: '2026-06-02', level: 3 }] });
    expect((await fetchGithub('a', async () => new Response(html), '2026-06-01')).days).toHaveLength(1); // tomorrow's empty square is left out
    expect((await fetchGithub('a', async () => new Response('', { status: 404 }))).error).toBe(true);
  });
});

describe('buttons', () => {
  it('knows keys', () => {
    expect(parseKeys('Ctrl+Shift+M')).toEqual([0x11, 0x10, 0x4d]);
    expect(parseKeys('win + f12')).toEqual([0x5b, 0x7b]);
    for (const s of ['', 'Ctrl+', 'Ctrl+Ctrl', 'Hyper+Q', 'a+b+c+d+e+f', 'constructor']) expect(parseKeys(s), s).toBeNull();
  });
  it('takes web addresses only', () => {
    expect(webUrl('youtube.com')).toBe('https://youtube.com/');
    for (const s of ['javascript:alert(1)', 'file:///c:/', 'https://a:b@c.d', '', 'ms-settings:', 5]) expect(webUrl(s), String(s)).toBeNull();
  });
  it('refuses a list with any bad button', () => {
    expect(parseButtons(DEFAULT_BUTTONS)).toEqual(DEFAULT_BUTTONS);
    const ok = DEFAULT_BUTTONS[0]!;
    for (const bad of [{ ...ok, action: { kind: 'sys', value: 'format' } }, { ...ok, action: { kind: 'run', value: 'calc.exe' } }, { ...ok, label: ' ' }, { ...ok, id: 'A B' }, null]) expect(parseButtons([bad])).toBeNull();
    expect(parseButtons([ok, ok])).toBeNull();
  });
});
