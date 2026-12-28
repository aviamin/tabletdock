import { test, expect, onTestFinished } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { trackKey, type MusicTrack } from '@shared';
import {
  createLyrics, parseLrc, LYRICS_CACHE_MAX, LYRICS_NONE_MS, LYRICS_TIMEOUT_MS, LYRICS_URL, LYRICS_USER_AGENT,
} from '../server/lyrics';

const DAY = 24 * 60 * 60_000;

const track = (over: Partial<MusicTrack> = {}): MusicTrack => ({
  title: 'Song', artist: 'Band', album: 'Album', durationMs: 200_400, kind: 'track',
  uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', art: 'abcdef012345', ...over,
});

const SYNCED = '[00:12.50] Second line\n[00:01.00] First line\n[00:20.00]\n';

/** A fake LRCLIB: answers each call with the next reply (the last one repeats) and records what it was asked. */
function fakeLrclib(...replies: Array<{ status: number; body?: unknown } | Error>) {
  const calls: Array<{ url: URL; init: RequestInit | undefined }> = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), init });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? 'Not found' : JSON.stringify(r.body), {
      status: r.status, headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const found = (over: Record<string, unknown> = {}) => ({
  status: 200, body: { id: 1, syncedLyrics: SYNCED, plainLyrics: 'First line\nSecond line', instrumental: false, ...over },
});

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-lyrics-'));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'lyrics-cache.json');
}

function clock(start = '2026-12-07T12:00:00.000Z') {
  let t = Date.parse(start);
  return { now: () => new Date(t), advance: (ms: number) => { t += ms; } };
}

test('parseLrc reads times and sorts', () => {
  expect(parseLrc(SYNCED)).toEqual([
    { ms: 1000, text: 'First line' },
    { ms: 12_500, text: 'Second line' },
    { ms: 20_000, text: '' },
  ]);
  // Metadata tags and untimed lines are dropped; one line with two stamps is kept at both; .xxx and :xx fractions read.
  expect(parseLrc('[ar:Band]\n[ti:Song]\nno time\n[01:02.345][00:03:10] Chorus\r\n[00:00] Start')).toEqual([
    { ms: 0, text: 'Start' },
    { ms: 3100, text: 'Chorus' },
    { ms: 62_345, text: 'Chorus' },
  ]);
});

test('synced wins over plain', async () => {
  const net = fakeLrclib(found());
  const lyrics = createLyrics({ fetch: net.fetch, file: null, now: clock().now });
  const t = track();
  expect(await lyrics.forTrack(t)).toEqual({ key: trackKey(t), kind: 'synced', lines: parseLrc(SYNCED) });
});

test('plain when no synced', async () => {
  const net = fakeLrclib(found({ syncedLyrics: null, plainLyrics: 'One\n\nTwo\n' }));
  const lyrics = createLyrics({ fetch: net.fetch, file: null, now: clock().now });
  expect(await lyrics.forTrack(track())).toEqual({
    key: trackKey(track()), kind: 'plain', lines: [{ ms: null, text: 'One' }, { ms: null, text: '' }, { ms: null, text: 'Two' }],
  });
});

test('none on 404 and on instrumental', async () => {
  const none = { key: trackKey(track()), kind: 'none', lines: [] };
  const missing = fakeLrclib({ status: 404, body: { code: 404, name: 'TrackNotFound' } });
  expect(await createLyrics({ fetch: missing.fetch, file: null, now: clock().now }).forTrack(track())).toEqual(none);
  const instrumental = fakeLrclib(found({ instrumental: true, syncedLyrics: null, plainLyrics: null }));
  expect(await createLyrics({ fetch: instrumental.fetch, file: null, now: clock().now }).forTrack(track())).toEqual(none);
  const empty = fakeLrclib(found({ syncedLyrics: null, plainLyrics: null }));
  expect(await createLyrics({ fetch: empty.fetch, file: null, now: clock().now }).forTrack(track())).toEqual(none);
});

test('the request carries only artist, title, album and duration', async () => {
  const net = fakeLrclib(found());
  await createLyrics({ fetch: net.fetch, file: null, now: clock().now }).forTrack(track({ title: 'A & B?', artist: 'C/D' }));
  expect(net.calls).toHaveLength(1);
  const { url, init } = net.calls[0]!;
  expect(`${url.origin}${url.pathname}`).toBe(LYRICS_URL);
  expect(LYRICS_URL).toBe('https://lrclib.net/api/get');
  expect([...url.searchParams.keys()].sort()).toEqual(['album_name', 'artist_name', 'duration', 'track_name']);
  expect(Object.fromEntries(url.searchParams)).toEqual({ artist_name: 'C/D', track_name: 'A & B?', album_name: 'Album', duration: '200' });
  expect(url.hash).toBe('');
  expect(url.username + url.password).toBe('');
  // Only the User-Agent goes with it; no cookies, no body, and it gives up after 5 s.
  expect(new Headers(init?.headers).get('user-agent')).toBe('TabletDock (https://github.com/aviamin/tabletdock)');
  expect(LYRICS_USER_AGENT).toBe('TabletDock (https://github.com/aviamin/tabletdock)');
  expect([...new Headers(init?.headers).keys()]).toEqual(['user-agent']);
  expect(init?.body).toBeUndefined();
  expect(init?.method ?? 'GET').toBe('GET');
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  expect(LYRICS_TIMEOUT_MS).toBe(5000);
});

test('cache hit skips fetch', async () => {
  const file = tmpFile();
  const net = fakeLrclib(found());
  const lyrics = createLyrics({ fetch: net.fetch, file, now: clock().now });
  const first = await lyrics.forTrack(track());
  expect(await lyrics.forTrack(track())).toEqual(first);
  expect(net.calls).toHaveLength(1);
  // The cache is on disk (atomically written, no tmp left over), so a restarted server doesn't ask again.
  expect(fs.readdirSync(path.dirname(file))).toEqual(['lyrics-cache.json']);
  const later = fakeLrclib(found());
  const t = clock('2027-02-01T12:00:00.000Z');
  expect(await createLyrics({ fetch: later.fetch, file, now: t.now }).forTrack(track())).toEqual(first);
  expect(later.calls).toHaveLength(0);
  // A hit is kept 90 days, then fetched again.
  const old = fakeLrclib(found());
  expect(await createLyrics({ fetch: old.fetch, file, now: clock('2026-12-07T12:00:00.000Z').now }).forTrack(track())).toEqual(first);
  const stale = createLyrics({ fetch: old.fetch, file, now: () => new Date(Date.parse('2026-12-07T12:00:00.000Z') + 91 * DAY) });
  await stale.forTrack(track());
  expect(old.calls).toHaveLength(1);
});

test('none is cached 7 days, then refetched', async () => {
  const file = tmpFile();
  const t = clock();
  const net = fakeLrclib({ status: 404 }, found());
  const lyrics = createLyrics({ fetch: net.fetch, file, now: t.now });
  expect((await lyrics.forTrack(track())).kind).toBe('none');
  t.advance(LYRICS_NONE_MS - 1000);
  expect((await lyrics.forTrack(track())).kind).toBe('none');
  expect(net.calls).toHaveLength(1);
  expect(LYRICS_NONE_MS).toBe(7 * DAY);
  t.advance(2000);
  expect((await lyrics.forTrack(track())).kind).toBe('synced');
  expect(net.calls).toHaveLength(2);
});

test('a 400, 404, 410 or 422 is cached as none for 7 days; 401, 403, 408, 429 and 5xx are not', async () => {
  for (const status of [400, 404, 422]) {
    const net = fakeLrclib({ status }, found());
    const lyrics = createLyrics({ fetch: net.fetch, file: tmpFile(), now: clock().now });
    expect((await lyrics.forTrack(track())).kind).toBe('none');
    expect((await lyrics.forTrack(track())).kind).toBe('none');
    expect(net.calls).toHaveLength(1);
  }
  for (const status of [401, 403, 408, 429, 500, 503]) {
    const net = fakeLrclib({ status }, found());
    const lyrics = createLyrics({ fetch: net.fetch, file: tmpFile(), now: clock().now });
    expect((await lyrics.forTrack(track())).kind).toBe('none');
    expect((await lyrics.forTrack(track())).kind).toBe('synced');
    expect(net.calls).toHaveLength(2);
  }
});

test('network error is not cached', async () => {
  const file = tmpFile();
  const fails = [new TypeError('fetch failed'), { status: 503, body: { error: 'busy' } }, { status: 200, body: 'not json at all' }];
  for (const [i, fail] of fails.entries()) {
    const net = fakeLrclib(fail, found());
    const lyrics = createLyrics({ fetch: net.fetch, file, now: clock().now });
    const t = track({ title: `Song ${i}` });
    expect(await lyrics.forTrack(t)).toEqual({ key: trackKey(t), kind: 'none', lines: [] });
    expect((await lyrics.forTrack(t)).kind).toBe('synced');
    expect(net.calls).toHaveLength(2);
  }
});

test('cache stops at 500 entries', async () => {
  const file = tmpFile();
  const t = clock();
  const net = fakeLrclib(found());
  const lyrics = createLyrics({ fetch: net.fetch, file, now: t.now });
  expect(LYRICS_CACHE_MAX).toBe(500);
  for (let i = 0; i < 500; i++) { await lyrics.forTrack(track({ title: `Song ${i}` })); t.advance(1000); }
  // Song 0 is used again, so Song 1 is now the least recently used and the one that goes.
  await lyrics.forTrack(track({ title: 'Song 0' }));
  await lyrics.forTrack(track({ title: 'Song 500' }));
  expect(net.calls).toHaveLength(501);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Array<{ key: string }> };
  expect(onDisk.entries).toHaveLength(500);
  const keys = new Set(onDisk.entries.map(e => e.key));
  expect(keys.has(trackKey(track({ title: 'Song 1' })))).toBe(false);
  expect(keys.has(trackKey(track({ title: 'Song 0' })))).toBe(true);
  await lyrics.forTrack(track({ title: 'Song 0' }));
  expect(net.calls).toHaveLength(501);
  await lyrics.forTrack(track({ title: 'Song 1' }));
  expect(net.calls).toHaveLength(502);
});

test('a corrupt or missing cache file reads as empty', async () => {
  const file = tmpFile();
  for (const junk of ['{not json', '[]', '{"entries":[{"key":5}]}']) {
    fs.writeFileSync(file, junk);
    const net = fakeLrclib(found());
    const lyrics = createLyrics({ fetch: net.fetch, file, now: clock().now });
    expect((await lyrics.forTrack(track())).kind).toBe('synced');
    expect(net.calls).toHaveLength(1);
  }
  const missing = fakeLrclib(found());
  expect((await createLyrics({ fetch: missing.fetch, file: path.join(path.dirname(file), 'nope', 'x.json'), now: clock().now })
    .forTrack(track())).kind).toBe('synced');
});

test('three requests for the same trackKey at once make one LRCLIB call', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  let calls = 0;
  const fetch = (async () => {
    calls++;
    await gate;
    return new Response(JSON.stringify(found().body), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  const lyrics = createLyrics({ fetch, file: tmpFile(), now: clock().now });
  const all = Promise.all([lyrics.forTrack(track()), lyrics.forTrack(track()), lyrics.forTrack(track({ uri: null, art: null }))]);
  release();
  const [a, b, c] = await all;
  expect(calls).toBe(1);
  expect(a.kind).toBe('synced');
  expect(b).toEqual(a);
  expect(c).toEqual(a);
});
