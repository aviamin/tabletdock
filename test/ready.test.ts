import { afterEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { needsBuild } from '../bin/ready.mjs';

let dir = '';
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

it('builds the first time and after an update, and not otherwise', () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-ready-'));
  for (const d of ['web/src', 'server', 'dist']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const at = (f: string, s: number) => { fs.writeFileSync(path.join(dir, f), 'x'); fs.utimesSync(path.join(dir, f), s, s); };
  at('web/src/a.ts', 1000); at('package.json', 1000);
  expect(needsBuild(dir)).toBe(true);
  at('dist/server.mjs', 2000);
  expect(needsBuild(dir)).toBe(true); // packages were never installed
  fs.mkdirSync(path.join(dir, 'node_modules'));
  expect(needsBuild(dir)).toBe(false);
  at('web/src/a.ts', 3000);
  expect(needsBuild(dir)).toBe(true);
});
