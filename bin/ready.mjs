// Used by "Start TabletDock": exits 1 when TabletDock needs to be built, the first time or after an update.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCES = ['web', 'server', 'shared', 'package.json', 'package-lock.json', 'vite.config.ts'];
const newest = (f) => {
  const s = fs.statSync(f, { throwIfNoEntry: false });
  if (!s) return 0;
  return s.isDirectory() ? Math.max(0, ...fs.readdirSync(f).map(n => newest(path.join(f, n)))) : s.mtimeMs;
};

/** True when there is no build, or any source file is newer than it. */
export function needsBuild(pkg) {
  const built = fs.statSync(path.join(pkg, 'dist', 'server.mjs'), { throwIfNoEntry: false });
  return !built || !fs.existsSync(path.join(pkg, 'node_modules')) || SOURCES.some(s => newest(path.join(pkg, s)) > built.mtimeMs);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(needsBuild(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) ? 1 : 0);
