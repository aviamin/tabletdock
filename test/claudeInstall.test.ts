import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript
import { main, withHooks, withoutHooks } from '../helper/claude-install.mjs';

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'td-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const mine = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own' }] }] }, statusLine: { type: 'command', command: 'mine' } };

it('adds its hooks beside yours, once, and takes only its own out', () => {
  const one = withHooks(mine, '/td').settings;
  expect(one.hooks.Stop).toHaveLength(2);
  expect(one.statusLine).toEqual(mine.statusLine);
  expect(withHooks(one, '/td').settings).toEqual(one);
  expect(withoutHooks(one)).toEqual(mine);
  expect(withoutHooks(withHooks({}, '/td').settings)).toEqual({});
});

it('backs up the file, and leaves broken JSON alone', () => {
  const home = tmp(), root = tmp();
  const file = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(mine));
  expect(main(root, { home, log() {} })).toBe(true);
  expect(JSON.parse(fs.readFileSync(`${file}.tabletdock-backup`, 'utf8'))).toEqual(mine);
  expect(fs.existsSync(path.join(root, 'claude', 'tabletdock-hook.mjs'))).toBe(true);
  expect(main(root, { home, remove: true, log() {} })).toBe(true);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(mine);
  fs.writeFileSync(file, '{ broken');
  expect(main(root, { home, log() {} })).toBe(false);
  expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
});
