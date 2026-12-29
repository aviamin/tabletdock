import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseKeys, type ButtonAction, type PcApp, type PcCommand, type PcDTO, type PcProc } from '../shared';

/** The live PC: helper/pc-controls.ps1 on Windows, a pretend one in the demo and in tests. */
export interface Pc {
  state(): PcDTO | null;
  /** Seconds since the last key press or mouse move. */
  idle(): number;
  send(c: PcCommand): boolean;
  press(a: ButtonAction): boolean;
  onChange(cb: () => void): void;
  stop(): void;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []);

export function parsePc(line: string): { pc: PcDTO; idle: number } | null {
  let o: Record<string, unknown>;
  try { o = JSON.parse(line.replace(/^\uFEFF/, '')) as Record<string, unknown>; } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  return {
    idle: num(o.idle) ?? 0,
    pc: {
      volume: num(o.volume), muted: flag(o.muted), mic: flag(o.mic), brightness: num(o.brightness), gpu: num(o.gpu), readBps: num(o.readBps), writeBps: num(o.writeBps),
      downBps: num(o.downBps), upBps: num(o.upBps), ping: num(o.ping), uptime: num(o.uptime), front: typeof o.front === 'string' ? o.front.slice(0, 80) : null,
      apps: list(o.apps).slice(0, 8).map((a): PcApp => ({ name: String(a.name).slice(0, 80), volume: num(a.volume) ?? 0, muted: a.muted === true })),
      procs: list(o.procs).slice(0, 12).map((p): PcProc => ({ name: String(p.name).slice(0, 60), cpu: num(p.cpu) ?? 0, mb: num(p.mb) ?? 0 })),
    },
  };
}

/** The script's own line for a command: name, number, base64 text. Nothing from a request reaches a shell. */
export function pcLine(c: PcCommand | { cmd: 'keys' | 'text'; text: string } | { cmd: 'lock' | 'displayOff' }): string {
  const n = 'value' in c ? c.value : 'on' in c ? Number(c.on) : 0;
  const t = 'text' in c ? c.text : 'name' in c ? c.name : '';
  return `${c.cmd}\t${n}\t${Buffer.from(t, 'utf8').toString('base64')}`;
}

export function openUrl(url: string): void {
  // The system's own link opener; the address is one argument, never a command line.
  const root = process.env.SystemRoot || 'C:\\Windows';
  spawn(path.join(root, 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

export function createWindowsPc(pkg: string, log: (line: string) => void): Pc {
  let child: ChildProcess | null = null, last: ReturnType<typeof parsePc> = null, stopped = false, wait = 2000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const subs: (() => void)[] = [];
  const run = () => {
    const started = Date.now();
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(pkg, 'helper', 'pc-controls.ps1')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child.on('error', () => { /* exit or the next try says so */ });
    child.stdin!.on('error', () => { /* it is closing */ });
    createInterface({ input: child.stdout! }).on('line', (l) => { const p = parsePc(l); if (p) { last = p; subs.forEach(cb => cb()); } });
    child.on('close', () => {
      child = null; last = null; subs.forEach(cb => cb());
      if (stopped) return;
      if (Date.now() - started > 60_000) wait = 2000;
      if (wait === 2000) log('PC controls stopped; starting them again.');
      timer = setTimeout(run, wait);
      wait = Math.min(wait * 2, 120_000);
    });
  };
  run();
  const write = (l: string) => { if (!child?.stdin?.writable) return false; child.stdin.write(`${l}\n`); return true; };
  return {
    state: () => last?.pc ?? null, idle: () => last?.idle ?? 0,
    send: c => write(pcLine(c)),
    press(a) {
      if (a.kind === 'url') { openUrl(a.value); return true; }
      if (a.kind === 'keys') { const k = parseKeys(a.value); return !!k && write(pcLine({ cmd: 'keys', text: k.join(',') })); }
      if (a.kind === 'text') return write(pcLine({ cmd: 'text', text: a.value }));
      if (a.value === 'mic') return write(pcLine({ cmd: 'mic', on: !last?.pc.mic }));
      if (a.value === 'mute') return write(pcLine({ cmd: 'mute', on: !last?.pc.muted }));
      return write(pcLine({ cmd: a.value as 'lock' | 'displayOff' }));
    },
    onChange(cb) { subs.push(cb); },
    stop() { stopped = true; clearTimeout(timer); child?.stdin?.end(); child?.kill(); },
  };
}

/** The demo's PC: the numbers move and the sliders work, but nothing real is touched. */
export function createDemoPc(): Pc {
  const t0 = Date.now(), subs: (() => void)[] = [];
  const wave = (mid: number, amp: number, sec: number) => Math.max(0, mid + amp * Math.sin((Date.now() - t0) / 1000 / sec) + amp * 0.4 * Math.sin((Date.now() - t0) / 1000 / (sec * 0.37)));
  const own = { volume: 42, muted: false, mic: false, brightness: 70, apps: [{ name: 'Spotify', volume: 80, muted: false }, { name: 'Chrome', volume: 55, muted: false }, { name: 'Discord', volume: 100, muted: false }] };
  const fronts = ['VS Code', 'Chrome', 'Spotify'];
  const timer = setInterval(() => subs.forEach(cb => cb()), 1500);
  const done = () => { subs.forEach(cb => cb()); return true; };
  return {
    state: () => ({
      ...own, gpu: wave(34, 18, 9), readBps: wave(8e6, 7e6, 6), writeBps: wave(3e6, 2.6e6, 8), downBps: wave(3.1e6, 2.2e6, 5), upBps: wave(2.4e5, 1.1e5, 6), ping: Math.round(wave(12, 4, 13)), uptime: 187_000 + (Date.now() - t0) / 1000,
      front: fronts[Math.floor((Date.now() - t0) / 40_000) % 3]!,
      procs: ([['Chrome', 6.2, 2140], ['VS Code', 4.1, 1320], ['Spotify', 1.3, 412], ['Discord', 0.9, 388], ['node', 2.7, 296], ['explorer', 0.4, 210], ['Terminal', 0.2, 120], ['Notion', 0.3, 350]] as const).map(([name, cpu, mb], i) => ({ name, cpu: wave(cpu, cpu / 3, 5 + i), mb })),
    }),
    idle: () => 0,
    send(c) {
      if (c.cmd === 'volume') { own.volume = c.value; own.muted = false; } else if (c.cmd === 'brightness') own.brightness = c.value;
      else if (c.cmd === 'mute') own.muted = c.on; else if (c.cmd === 'mic') own.mic = c.on;
      else if (c.cmd === 'appVolume') own.apps = own.apps.map(a => (a.name === c.name ? { ...a, volume: c.value } : a));
      else if (c.cmd === 'appMute') own.apps = own.apps.map(a => (a.name === c.name ? { ...a, muted: c.on } : a));
      return done();
    },
    press(a) { if (a.kind === 'sys' && a.value === 'mic') own.mic = !own.mic; if (a.kind === 'sys' && a.value === 'mute') own.muted = !own.muted; return done(); },
    onChange(cb) { subs.push(cb); }, stop() { clearInterval(timer); },
  };
}
