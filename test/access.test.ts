import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { allowedHost, hostName, isPrivateIp, lanAddresses } from '../server/net';
import { createPairing, PAIR_TTL_MS } from '../server/pairing';
import { openStore } from '../server/store';

const PC = '127.0.0.1', TABLET = '192.168.1.40', LAN = '192.168.1.10:8916';
const open: { close(): void }[] = [];
afterEach(() => { open.splice(0).forEach(a => a.close()); });

function setup(from = TABLET, fetchFn: typeof fetch = async () => new Response('{}')) {
  let addr = from;
  const a = createApp({ db: openStore(':memory:'), helperToken: 't'.repeat(64), port: 8916, demo: false, webDir: 'no-such-dir', dataDir: '', log() {}, fetchFn, remoteAddress: () => addr });
  open.push(a);
  const req = (path: string, init: RequestInit & { host?: string } = {}) => {
    const { host = addr === PC ? 'localhost:8916' : LAN, ...rest } = init;
    const headers = new Headers(rest.headers);
    headers.set('host', host);
    return a.app.request(`http://${host}${path}`, { ...rest, headers });
  };
  const json = (body: unknown, extra: Record<string, string> = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
  const pair = async () => {
    const res = await req('/api/pair', json({ code: a.pairing.code().code, name: 'Tab' }));
    return res.headers.get('set-cookie')!.split(';')[0]!;
  };
  return { ...a, req, json, pair, as: (x: string) => { addr = x; } };
}

describe('who can use it', () => {
  it('refuses a screen that is not paired, on every kind of route', async () => {
    const { req, json } = setup();
    for (const p of ['/api/me', '/api/desk', '/api/desk/apps', '/api/todos', '/api/desk/lyrics', '/api/screens/code', '/api/nope']) expect((await req(p)).status, p).toBe(401);
    expect((await req('/api/desk/launch', json({ app: 'vscode' }))).status).toBe(401);
    expect((await req('/api/desk/music', json({ cmd: 'play' }))).status).toBe(401);
  });

  it('lets a paired screen in, with a cookie scripts cannot read', async () => {
    const { req, json, pairing } = setup();
    const res = await req('/api/pair', json({ code: pairing.code().code, name: 'Tab' }));
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Strict/);
    const me = await req('/api/me', { headers: { cookie: set.split(';')[0]! } });
    expect(await me.json()).toEqual({ ok: true, local: false, demo: false });
  });

  it('only the PC itself may see the code or remove screens', async () => {
    const t = setup();
    const cookie = await t.pair();
    expect((await t.req('/api/screens/code', { headers: { cookie } })).status).toBe(403);
    expect((await t.req('/api/screens/list', { headers: { cookie } })).status).toBe(403);
    t.as(PC);
    expect((await t.req('/api/screens/code')).status).toBe(200);
    const list = await (await t.req('/api/screens/list')).json() as { id: string }[];
    expect(list).toHaveLength(1);
    await t.req(`/api/screens/${list[0]!.id}`, { method: 'DELETE' });
    t.as(TABLET);
    expect((await t.req('/api/me', { headers: { cookie } })).status).toBe(401);
  });

  it('does not mistake a proxy, a tunnel or a spoofed Host for the PC', async () => {
    const t = setup(PC);
    expect((await t.req('/api/me', { host: 'pc.tail1234.ts.net' })).status).toBe(401);
    expect((await t.req('/api/me', { headers: { 'x-forwarded-for': '8.8.8.8' } })).status).toBe(401);
    t.as(TABLET);
    expect((await t.req('/api/me', { host: 'localhost:8916' })).status).toBe(401);
  });

  it('refuses other websites: rebinding by Host, and posts by Origin', async () => {
    const t = setup(PC);
    expect((await t.req('/api/desk', { host: 'evil.example:8916' })).status).toBe(421);
    for (const origin of ['https://evil.example', 'null', 'http://localhost:3000']) expect((await t.req('/api/desk/launch', t.json({ app: 'x' }, { origin }))).status, origin).toBe(403);
    expect((await t.req('/ws', { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await t.req('/api/desk/launch', t.json({ app: 'x' }, { origin: 'http://localhost:8916' }))).status).toBe(409); // allowed, but no PC helper here
  });

  it('keeps the helper socket to the PC', async () => {
    const t = setup();
    const cookie = await t.pair();
    expect((await t.req('/helper/ws', { headers: { cookie } })).status).toBe(404);
  });
});

describe('pairing codes', () => {
  it('work once, ignore spaces and case, and run out', () => {
    let now = 1e12;
    const p = createPairing(openStore(':memory:'), () => now);
    const { code } = p.code();
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
    expect(p.redeem(`${code.slice(0, 4).toLowerCase()} ${code.slice(4)}`, 'a')).toMatch(/^[0-9a-f]{64}$/);
    expect(p.redeem(code, 'b')).toBeNull();
    const next = p.code().code;
    expect(next).not.toBe(code);
    now += PAIR_TTL_MS;
    expect(p.redeem(next, 'c')).toBeNull();
  });

  it('stop guessing after 10 tries a minute, even with the right code', () => {
    let now = 1e12;
    const p = createPairing(openStore(':memory:'), () => now);
    const { code } = p.code();
    for (let i = 0; i < 10; i++) expect(p.redeem('WRONGONE', 'x')).toBeNull();
    expect(p.redeem(code, 'x')).toBe('busy');
    now += 60_001;
    expect(p.redeem(code, 'x')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never saves the token itself', () => {
    const db = openStore(':memory:');
    const p = createPairing(db);
    const token = p.redeem(p.code().code, 'x') as string;
    expect(JSON.stringify(db.prepare('SELECT * FROM settings').all())).not.toContain(token);
    expect(p.who(token)).toBeTruthy();
    expect(p.who('0'.repeat(64))).toBeNull();
  });
});

describe('addresses', () => {
  it('answers to home networks and this PC only', () => {
    for (const h of ['localhost:8916', '127.0.0.1', '[::1]:8916', '192.168.0.4:8916', '10.1.2.3', '172.20.0.2', 'pc.local', 'a.b.ts.net']) expect(allowedHost(hostName(h), 'mypc'), h).toBe(true);
    for (const h of ['evil.com', '192.168.0.4.evil.com', 'x.local.evil.com', '8.8.8.8', 'ts.net.evil.com', '', '172.32.0.1']) expect(allowedHost(hostName(h), 'mypc'), h).toBe(false);
    expect(isPrivateIp('192.168.1.999')).toBe(false);
  });
  it('offers the real Wi-Fi address before virtual adapters', () => {
    const a = (address: string) => [{ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null }] as never;
    expect(lanAddresses({ 'vEthernet (WSL)': a('172.20.0.1'), 'Wi-Fi': a('10.0.0.8'), Tailscale: a('100.80.1.1') })).toEqual(['10.0.0.8', '172.20.0.1', '100.80.1.1']);
  });
});

describe('to-dos and settings', () => {
  it('cleans what it saves and refuses junk', async () => {
    const t = setup(PC);
    const put = (body: unknown) => t.req('/api/todos', { ...t.json(body), method: 'PUT' });
    expect((await put({ todos: 'x' })).status).toBe(400);
    expect(await (await put({ todos: [{ id: 'a', text: '  milk ', done: 1 }, { id: 'a', text: 'dup' }, { id: 'b', text: ' ' }, null] })).json()).toEqual([{ id: 'a', text: 'milk', done: false }]);
    expect((await put({ todos: [{ id: 'a', text: 'x'.repeat(40_000) }] })).status).toBe(413);
  });
  it('says so when a city is not found, and keeps the old one', async () => {
    const t = setup(PC, async () => Response.json({ results: [] }));
    const r = await t.req('/api/settings', { ...t.json({ city: 'Nowhereville' }), method: 'PUT' });
    expect(r.status).toBe(400);
    expect(await (await t.req('/api/settings')).json()).toEqual({ city: '' });
  });
});
