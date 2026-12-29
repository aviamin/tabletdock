import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import QRCode from 'qrcode';
import { createApp } from './app';
import { lanAddresses } from './net';
import { createDemoPc, createWindowsPc } from './pc';
import { openStore } from './store';
import type { Lyrics } from './lyrics';

export interface StartOptions { pkg: string; home: string; port: number; demo: boolean; open: boolean }

/** Starts the web server and the PC helper, then prints how to connect a tablet. */
export async function start({ pkg, home, port, demo, open }: StartOptions): Promise<void> {
  const helperToken = randomBytes(32).toString('hex');
  const db = openStore(demo ? ':memory:' : path.join(home, 'data', 'tabletdock.db'));
  const demoKit = demo ? await import(pathToFileURL(path.join(pkg, 'helper', 'demo.mjs')).href) as {
    startDemo(o: { url: string; token: string }): { stop(): void }; demoLyrics: Lyrics;
  } : null;

  const pc = demo ? createDemoPc() : process.platform === 'win32' ? createWindowsPc(pkg, line => console.log(line)) : null;
  const st = await import(pathToFileURL(path.join(pkg, 'helper', 'startup.mjs')).href) as { startupOn(): boolean; setStartup(on: boolean, o: { bin: string; port: number }): Promise<boolean> };
  const { app, injectWebSocket, pairing, close } = createApp({
    pc, photoDir: demo ? path.join(pkg, 'helper', 'demo-photos') : path.join(home, 'photos'),
    startup: demo || process.platform !== 'win32' ? undefined : { on: st.startupOn, set: on => st.setStartup(on, { bin: path.join(pkg, 'bin', 'tabletdock.mjs'), port }) },
    db, helperToken, port, demo, webDir: path.join(pkg, 'dist', 'web'), dataDir: demo ? '' : path.join(home, 'data'),
    lyrics: demoKit?.demoLyrics, log: line => console.log(line),
  });

  const server = serve({ fetch: app.fetch, port, hostname: '0.0.0.0' });
  injectWebSocket(server);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  }).catch(async (err: NodeJS.ErrnoException) => {
    pc?.stop();
    // Started twice: show the one that is already running.
    const mine = err.code === 'EADDRINUSE' && await fetch(`http://127.0.0.1:${port}/api/me`, { signal: AbortSignal.timeout(2000) }).then(r => r.json()).then(m => (m as { ok?: unknown })?.ok === true, () => false);
    if (mine) { console.log(`TabletDock is already running at http://localhost:${port}`); if (open) openBrowser(`http://localhost:${port}/#connect`); setTimeout(() => process.exit(0), 300); return new Promise<void>(() => {}); }
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is TabletDock already running? If not, try: npm start -- --port ${port + 1}` : `Could not start: ${err.message}`);
    process.exit(1);
  });

  const url = `ws://127.0.0.1:${port}/helper/ws`;
  let stopping = false;
  let stopHelper = () => {};
  if (demoKit) {
    const d = demoKit.startDemo({ url, token: helperToken });
    stopHelper = () => d.stop();
  } else {
    fs.mkdirSync(path.join(home, 'data'), { recursive: true });
    let child: ChildProcess | null = null;
    let wait = 1000;
    const run = () => {
      const at = Date.now();
      const out = fs.openSync(path.join(home, 'data', 'helper.log'), 'w');
      child = spawn(process.execPath, [path.join(pkg, 'helper', 'desk-helper.mjs')], {
        cwd: home, windowsHide: true, stdio: ['ignore', out, out],
        env: { ...process.env, TABLETDOCK_HOME: home, TABLETDOCK_TOKEN: helperToken, TABLETDOCK_SERVER_URL: url, TABLETDOCK_PARENT_PID: String(process.pid) },
      });
      fs.closeSync(out);
      child.on('error', () => { /* exit follows, or the next try reports it */ });
      child.on('exit', (code) => {
        if (stopping) return;
        if (Date.now() - at > 60_000) wait = 1000;
        console.log(`The PC helper stopped (code ${code}); trying again in ${wait / 1000} s. Details: ${path.join(home, 'data', 'helper.log')}`);
        setTimeout(run, wait);
        wait = Math.min(wait * 2, 60_000);
      });
    };
    run();
    stopHelper = () => { child?.kill(); };
  }

  const ips = lanAddresses();
  const local = `http://localhost:${port}`;
  console.log(`\nTabletDock is running${demo ? ' (demo: made-up data)' : ''}.\n\n  On this PC:   ${local}`);
  if (ips[0]) {
    const { code } = pairing.code();
    const link = `http://${ips[0]}:${port}/#pair=${code}`;
    console.log(`  On a tablet:  scan this (same Wi-Fi), or open http://${ips[0]}:${port} and type ${code}\n`);
    console.log(await QRCode.toString(link, { type: 'terminal', small: true }));
  } else console.log('  No home network found, so a tablet can\'t connect yet. Join Wi-Fi, then start TabletDock again.\n');
  console.log('Keep this window open. Press Ctrl+C to stop.');
  if (process.platform !== 'win32' && !demo) console.log('Note: opening apps, Spotify, battery and network stats only work on Windows for now.');
  if (open) openBrowser(`${local}/#connect`);

  const stop = () => {
    if (stopping) return;
    stopping = true;
    stopHelper();
    pc?.stop();
    close();
    server.close();
    setTimeout(() => process.exit(0), 300).unref();
  };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, stop);
}

/** Best effort, and never through a shell. */
function openBrowser(url: string): void {
  const [cmd, args] = process.platform === 'win32' ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* the address is on screen */ }
}

