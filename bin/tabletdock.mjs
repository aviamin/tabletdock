#!/usr/bin/env node
// The `tabletdock` command: starts TabletDock, or connects Claude Code or Spotify to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`TabletDock needs Node.js 22.13 or newer (you have ${process.versions.node}). Get it at https://nodejs.org`);
  process.exit(1);
}

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = process.env.TABLETDOCK_HOME || path.join(os.homedir(), '.tabletdock');
const args = process.argv.slice(2);
// Everything after say or run belongs to the person, even a --help.
const own = args[0] === 'say' || args[0] === 'run';
const has = f => !own && args.includes(f);
const load = f => import(pathToFileURL(path.join(pkg, f)).href);

// The port it last started on, so `say` and `run` find it after --port.
const portFile = path.join(home, 'port');
const lastPort = () => { try { return Number(fs.readFileSync(portFile, 'utf8')) || 8916; } catch { return 8916; } };

const HELP = `TabletDock: turn an old tablet into a smart desk display for your PC.

  tabletdock                  start it, and show a QR code for your tablet
  tabletdock --demo           try it with made-up data
  tabletdock --port 9000      use another port (default 8916)
  tabletdock --no-open        don't open the browser on this PC
  tabletdock startup          start it with Windows (--remove to undo)
  tabletdock say "Hello"      show a line on the tablet
  tabletdock run npm test     run a command and show on the tablet when it's done
  tabletdock claude           show Claude Code sessions and usage (--remove to undo)
  tabletdock spotify          add the Spotify queue and playlists (needs Spicetify)

From the TabletDock folder, type .\\tabletdock in place of tabletdock.
Settings are kept in ${home}`;

if (has('--help') || has('-h')) console.log(HELP);
else if (args[0] === 'claude') { if (!(await load('helper/claude-install.mjs')).main(home, { remove: has('--remove') })) process.exitCode = 1; }
else if (own) process.exitCode = await (await load('helper/tell.mjs'))[args[0]](Number(process.env.TABLETDOCK_PORT) || lastPort(), args.slice(1));
else if (args[0] === 'startup') {
  const on = !has('--remove');
  const ok = await (await load('helper/startup.mjs')).setStartup(on, { bin: fileURLToPath(import.meta.url) });
  console.log(ok ? (on ? 'TabletDock will start when you sign in to Windows. Undo it with: tabletdock startup --remove' : 'TabletDock no longer starts with Windows.') : "Couldn't change that. It only works on Windows.");
  if (!ok) process.exitCode = 1;
} else if (args[0] === 'spotify') await (await load('helper/spicetify-install.mjs')).main(home);
else if (args[0] && !args[0].startsWith('-')) { console.error(`Unknown command: ${args[0]}\n\n${HELP}`); process.exitCode = 1; }
else {
  const server = path.join(pkg, 'dist', 'server.mjs');
  if (!fs.existsSync(server)) { console.error('TabletDock is not built yet. Run "npm install" (or "npm run build") first.'); process.exit(1); }
  const i = args.indexOf('--port');
  const port = Number(i >= 0 ? args[i + 1] : process.env.TABLETDOCK_PORT || 8916);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('--port must be a number from 1 to 65535'); process.exit(1); }
  if (!has('--demo')) try { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(portFile, String(port)); } catch { /* say and run then use the default port */ }
  await (await import(pathToFileURL(server).href)).start({ pkg, home, port, demo: has('--demo'), open: !has('--no-open') });
}
