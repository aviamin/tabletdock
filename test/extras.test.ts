import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shortcutPath, startupOn, setStartup, shortcutScript } from '../helper/startup.mjs';
import { createApp } from '../server/app';
import { imageExt } from '../server/extras';
import { parsePc, pcLine, type Pc } from '../server/pc';
import { openStore } from '../server/store';
import type { ButtonAction, ExtrasDTO, PcCommand } from '../shared';

const PC = '127.0.0.1', TABLET = '192.168.1.40';
const undo: (() => void)[] = [];
afterEach(() => { undo.splice(0).forEach(f => f()); vi.useRealTimers(); });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);

async function setup(fetchFn: typeof fetch = async () => new Response('', { status: 404 })) {
  let addr = PC;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdock-'));
  const sent: PcCommand[] = [], pressed: ButtonAction[] = [];
  const pc: Pc = { state: () => ({ ...parsePc('{}')!.pc, front: 'Code', gpu: 5 }), idle: () => 0, send(c) { sent.push(c); return true; }, press(a) { pressed.push(a); return true; }, onChange() {}, stop() {} };
  const db = openStore(':memory:');
  const a = createApp({ db, helperToken: 't'.repeat(64), port: 8916, demo: false, webDir: 'none', dataDir: '', log() {}, fetchFn, pc, photoDir: path.join(dir, 'photos'), remoteAddress: () => addr });
  undo.push(() => { a.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const req = (p: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
    const host = addr === PC ? 'localhost:8916' : '192.168.1.10:8916', raw = body instanceof Uint8Array;
    return a.app.request(`http://${host}${p}`, { method, headers: { host, ...(body === undefined ? {} : raw ? { 'content-length': String(body.length) } : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: raw ? body as unknown as BodyInit : JSON.stringify(body) }) });
  };
  const code = a.pairing.code().code;
  addr = TABLET;
  const cookie = (await req('/api/pair', 'POST', { code, name: 'Tab' })).headers.get('set-cookie')!.split(';')[0]!;
  const tablet = (p: string, method?: string, body?: unknown) => { addr = TABLET; return req(p, method, body, { cookie }); };
  const local = (p: string, method?: string, body?: unknown) => { addr = PC; return req(p, method, body); };
  const stranger = (p: string, method?: string, body?: unknown) => { addr = TABLET; return req(p, method, body); };
  return { tablet, local, stranger, sent, pressed, dir, db };
}

describe('who may do what', () => {
  it('gives a screen that is not paired nothing', async () => {
    const { stranger } = await setup();
    for (const [p, m, b] of [['/api/extras'], ['/api/pc'], ['/api/history'], ['/api/setup/all'], ['/api/photos/abc'], ['/api/pc', 'POST', { cmd: 'mute', on: true }], ['/api/buttons/press', 'POST', { id: 'lock' }], ['/api/photos', 'POST', JPEG], ['/api/notes', 'PUT', { notes: 'x' }]] as [string, string?, unknown?][]) expect((await stranger(p, m, b)).status, `${m} ${p}`).toBe(401);
  });
  it('keeps setup, buttons and calendars to the PC', async () => {
    const { tablet } = await setup();
    for (const [p, m, b] of [['/api/setup/all'], ['/api/setup/buttons', 'PUT', { buttons: [] }], ['/api/setup/calendar', 'PUT', { url: 'https://x.y/a.ics' }], ['/api/setup/startup', 'PUT', { on: true }], ['/api/setup/screentime', 'PUT', { on: true }], ['/api/setup/photos', 'POST', {}], ['/api/setup/notice', 'POST', { text: 'x' }], ['/api/setup/job', 'POST', { id: 'a', state: 'running' }]] as [string, string?, unknown?][]) expect((await tablet(p, m, b)).status, p).toBe(403);
  });
  it('lets a tablet press a button by its id only, and never tells it what the button does', async () => {
    const { tablet, local, pressed } = await setup();
    const def = { id: 'b1', label: 'Secret', icon: 'star', action: { kind: 'text', value: 'hunter2' } };
    expect((await local('/api/setup/buttons', 'PUT', { buttons: [def] })).status).toBe(200);
    const seen = await (await tablet('/api/extras')).text();
    expect(seen).toContain('Secret');
    expect(seen).not.toContain('hunter2');
    expect((await tablet('/api/buttons/press', 'POST', { id: 'b1' })).status).toBe(200);
    expect((await tablet('/api/buttons/press', 'POST', { id: 'nope', action: { kind: 'keys', value: 'Win+R' } })).status).toBe(404);
    expect(pressed).toEqual([def.action]);
  });
  it('never lets a tablet choose an address for the PC to fetch', async () => {
    const got: string[] = [];
    const { tablet, local } = await setup(async (u) => { got.push(String(u)); return new Response('<rss><item><title>Hi</title></item></rss>'); });
    expect((await tablet('/api/sources', 'PUT', { feed: 'http://192.168.1.1/admin' })).status).toBe(403);
    expect((await tablet('/api/sources', 'PUT', { github: '../../etc' })).status).toBe(400);
    expect(got).toEqual([]);
    expect((await tablet('/api/sources', 'PUT', { feed: 'bbc' })).status).toBe(200);
    expect((await local('/api/sources', 'PUT', { feed: 'https://example.com/rss' })).status).toBe(200);
    expect(got).toEqual(['https://feeds.bbci.co.uk/news/rss.xml', 'https://example.com/rss']);
  });
  it('refuses a calendar link that is not one, and never shows a saved one again', async () => {
    const { local, tablet } = await setup(async u => new Response(String(u).includes('good') ? 'BEGIN:VCALENDAR\nEND:VCALENDAR' : '<html>'));
    expect((await local('/api/setup/calendar', 'PUT', { url: 'file:///c:/x' })).status).toBe(400);
    expect((await local('/api/setup/calendar', 'PUT', { url: 'https://bad.example/' })).status).toBe(400);
    expect((await local('/api/setup/calendar', 'PUT', { url: 'webcal://good.example/private-key.ics' })).status).toBe(200);
    for (const r of [await local('/api/setup/all'), await tablet('/api/extras')]) expect(await r.text()).not.toContain('private-key');
  });
});

describe('PC commands', () => {
  it('checks each one and passes on nothing else', async () => {
    const { tablet, sent } = await setup();
    for (const b of [{ cmd: 'volume', value: 101 }, { cmd: 'volume', value: '5' }, { cmd: 'keys', text: '91,82' }, { cmd: 'text', text: 'x' }, { cmd: 'lock' }, { cmd: 'mute' }, { cmd: 'appVolume', value: 5 }, {}]) expect((await tablet('/api/pc', 'POST', b)).status, JSON.stringify(b)).toBe(400);
    expect((await tablet('/api/pc', 'POST', { cmd: 'volume', value: 30, extra: 1 })).status).toBe(200);
    expect(sent).toEqual([{ cmd: 'volume', value: 30 }]);
  });
  it('writes one line whatever the text holds', () => {
    const l = pcLine({ cmd: 'clip', text: 'a\nlock\t1\t' });
    expect(l.split('\n')).toHaveLength(1);
    expect(l.split('\t')).toHaveLength(3);
    expect(Buffer.from(l.split('\t')[2]!, 'base64').toString()).toBe('a\nlock\t1\t');
    expect(pcLine({ cmd: 'mute', on: true })).toBe('mute\t1\t');
  });
  it('reads a report with missing or wrong parts', () => {
    expect(parsePc('nope')).toBeNull();
    expect(parsePc('{"volume":"x","gpu":3,"procs":[null,{"name":"a","cpu":1}],"front":5}')!.pc).toMatchObject({ volume: null, gpu: 3, front: null, procs: [{ name: 'a', cpu: 1, mb: 0 }], apps: [] });
  });
});

describe('photos', () => {
  it('keeps real pictures only, and serves them by id, never by path', async () => {
    const { tablet, dir } = await setup();
    expect((await tablet('/api/photos', 'POST', new TextEncoder().encode('<svg onload=alert(1)>'))).status).toBe(400);
    const x = await (await tablet('/api/photos', 'POST', JPEG)).json() as ExtrasDTO;
    expect(x.photos).toHaveLength(1);
    expect(fs.readdirSync(path.join(dir, 'photos'))).toHaveLength(1);
    const r = await tablet(`/api/photos/${x.photos[0]}`);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    for (const p of ['..%2F..%2Fdata', 'photos', '%2e%2e']) expect((await tablet(`/api/photos/${p}`)).status, p).toBe(404);
  });
  it('knows pictures by their bytes', () => {
    expect(imageExt(JPEG)).toBe('.jpg');
    expect(imageExt(new TextEncoder().encode('GIF89a'))).toBe('.gif');
    expect(imageExt(new TextEncoder().encode('MZ'))).toBeNull();
  });
});

describe('the focus timer', () => {
  it('runs, pauses, ends by itself, counts the round and starts the break', async () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 1, 10) });
    const { tablet } = await setup();
    const go = async (b: object) => (await (await tablet('/api/focus', 'POST', b)).json() as ExtrasDTO).focus;
    expect(await go({ do: 'set', focusMin: 10, breakMin: 2 })).toMatchObject({ leftMs: 600_000, running: false });
    expect((await go({ do: 'start' })).running).toBe(true);
    vi.advanceTimersByTime(240_000);
    expect(await go({ do: 'pause' })).toMatchObject({ running: false, leftMs: 360_000 });
    await go({ do: 'start' });
    vi.advanceTimersByTime(360_000);
    const f = (await (await tablet('/api/extras')).json() as ExtrasDTO).focus;
    expect(f).toMatchObject({ mode: 'break', running: true, doneToday: 1 });
    expect(f.week.at(-1)).toBe(10);
    vi.advanceTimersByTime(120_000);
    expect((await (await tablet('/api/extras')).json() as ExtrasDTO).focus).toMatchObject({ mode: 'focus', running: false, leftMs: 600_000 });
    expect((await tablet('/api/focus', 'POST', { do: 'set', focusMin: 0, breakMin: 5 })).status).toBe(400);
  });
});

describe('screen time', () => {
  it('counts nothing until it is turned on, and forgets when turned off', async () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 1, 10) });
    const { tablet, local } = await setup();
    const time = async () => (await (await tablet('/api/extras')).json() as ExtrasDTO).screenTime;
    vi.advanceTimersByTime(120_000);
    expect(await time()).toMatchObject({ on: false, apps: [] });
    await local('/api/setup/screentime', 'PUT', { on: true });
    vi.advanceTimersByTime(120_000);
    const t = await time();
    expect(t.apps).toHaveLength(1);
    expect(t.apps[0]!.name).toBe('Code');
    expect(t.apps[0]!.min).toBeCloseTo(2, 1);
    expect(t.hours[10]).toBeCloseTo(2, 1);
    await local('/api/setup/screentime', 'PUT', { on: false });
    expect(await time()).toMatchObject({ on: false, apps: [] });
  });
});

describe('jobs, lists and pages', () => {
  it('follows a job from start to end', async () => {
    const { local, tablet } = await setup();
    await local('/api/setup/job', 'POST', { id: 'j1', label: 'npm test', state: 'running' });
    await local('/api/setup/job', 'POST', { id: 'j1', state: 'failed' });
    expect((await (await tablet('/api/extras')).json() as ExtrasDTO).jobs).toMatchObject([{ label: 'npm test', state: 'failed' }]);
    expect((await local('/api/setup/job', 'POST', { id: 'other', state: 'ok' })).status).toBe(404);
  });
  it('checks lists', async () => {
    const { tablet } = await setup();
    expect((await tablet('/api/lists', 'PUT', { countdowns: [{ id: 'a', label: 'x', date: 'soon' }] })).status).toBe(400);
    expect((await tablet('/api/lists', 'PUT', { zones: ['Mars/Base'] })).status).toBe(400);
    expect((await tablet('/api/lists', 'PUT', { zones: ['Asia/Tokyo'], countdowns: [{ id: 'a', label: 'x', date: '2027-01-01' }] })).status).toBe(200);
  });
  it('keeps a layout for each page', async () => {
    const { tablet } = await setup();
    const id = '6d1c1a52-3a5e-4c0e-9d0e-2f1d8b7a1c11', layout = { v: 1, panels: ['clock'], place: { clock: { x: 0, y: 0, w: 3, h: 3 } } };
    expect((await tablet(`/api/desk/layout/${id}?page=2`, 'PUT', { layout, version: 0 })).status).toBe(200);
    expect((await (await tablet(`/api/desk/layout/${id}`)).json() as { layout: unknown }).layout).toBeNull();
    expect((await (await tablet(`/api/desk/layout/${id}?page=2`)).json() as { layout: unknown }).layout).toEqual(layout);
    for (const p of ['6', '-1', 'x', '1.5']) expect((await tablet(`/api/desk/layout/${id}?page=${p}`)).status, p).toBe(400);
  });
});

describe('start with Windows', () => {
  it('writes one shortcut and takes it away again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "td o'ck-"));
    undo.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const env = { ...process.env, APPDATA: dir };
    expect(shortcutScript("C:\\a'b.lnk", 'node', 'C:\\x y\\t.mjs', ['--no-open'])).toContain("'C:\\a''b.lnk'");
    expect(await setStartup(true, { bin: 'x', env, platform: 'linux' })).toBe(false);
    if (process.platform !== 'win32') return;
    expect(await setStartup(true, { bin: path.join(dir, 'tabletdock.mjs'), env })).toBe(true);
    expect(startupOn(env)).toBe(true);
    expect(fs.readdirSync(path.dirname(shortcutPath(env)!))).toEqual(['TabletDock.lnk']);
    await setStartup(false, { bin: 'x', env });
    expect(startupOn(env)).toBe(false);
  }, 20_000);
});
