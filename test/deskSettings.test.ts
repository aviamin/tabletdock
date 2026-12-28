import { test, expect } from 'vitest';
import { openStore as openDb } from '../server/store';
import { writeSetting, readSetting } from '../server/store';
import { DESK_APPS_KEY, DeskAppsInputError, getDeskApps, setDeskApps } from '../server/dockApps';

test('desk.apps: no key is null, a saved list comes back in order, null deletes the key', () => {
  const db = openDb(':memory:');
  expect(getDeskApps(db)).toBeNull();
  expect(setDeskApps(db, ['spotify', 'vscode'])).toEqual(['spotify', 'vscode']);
  expect(getDeskApps(db)).toEqual(['spotify', 'vscode']);
  expect(setDeskApps(db, [])).toEqual([]);
  expect(setDeskApps(db, null)).toBeNull();
  expect(readSetting(db, DESK_APPS_KEY)).toBeNull();
});

test('desk.apps: bad input throws and saves nothing; a garbage saved value reads as null', () => {
  const db = openDb(':memory:');
  setDeskApps(db, ['vscode']);
  for (const bad of [undefined, 'vscode', {}, [1], ['UP'], ['a b'], ['x'.repeat(33)], ['a', 'a'], Array.from({ length: 13 }, (_, i) => `a${i}`)]) {
    expect(() => setDeskApps(db, bad), JSON.stringify(bad)).toThrow(DeskAppsInputError);
  }
  expect(getDeskApps(db)).toEqual(['vscode']);
  for (const raw of ['not json', '"vscode"', '[1]', '["a","a"]', '{}']) {
    writeSetting(db, DESK_APPS_KEY, raw);
    expect(getDeskApps(db), raw).toBeNull();
  }
});
