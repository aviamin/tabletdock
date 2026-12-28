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
const has = f => args.includes(f);
const load = f => import(pathToFileURL(path.join(pkg, f)).href);

const HELP = `TabletDock: turn an old tablet into a smart desk display for your PC.

  tabletdock                  start it, and show a QR code for your tablet
  tabletdock --demo           try it with made-up data
  tabletdock --port 9000      use another port (default 8916)
  tabletdock --no-open        don't open the browser on this PC
  tabletdock claude           show Claude Code sessions and usage (--remove to undo)
  tabletdock spotify          add the Spotify queue and playlists (needs Spicetify)

Settings are kept in ${home}`;

if (has('--help') || has('-h')) console.log(HELP);
else if (args[0] === 'claude') { if (!(await load('helper/claude-install.mjs')).main(home, { remove: has('--remove') })) process.exitCode = 1; }
else if (args[0] === 'spotify') await (await load('helper/spicetify-install.mjs')).main(home);
else if (args[0] && !args[0].startsWith('-')) { console.error(`Unknown command: ${args[0]}\n\n${HELP}`); process.exitCode = 1; }
else {
  const server = path.join(pkg, 'dist', 'server.mjs');
  if (!fs.existsSync(server)) { console.error('TabletDock is not built yet. Run "npm install" (or "npm run build") first.'); process.exit(1); }
  const i = args.indexOf('--port');
  const port = Number(i >= 0 ? args[i + 1] : process.env.TABLETDOCK_PORT || 8916);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('--port must be a number from 1 to 65535'); process.exit(1); }
  await (await import(pathToFileURL(server).href)).start({ pkg, home, port, demo: has('--demo'), open: !has('--no-open') });
}
