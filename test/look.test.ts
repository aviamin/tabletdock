import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deskPreset, type DeskStatsDTO, type SampleDTO } from '@shared';
import { alertsFor, pageForApp } from '../web/src/desk/alerts';
import { binaryRows, timeInWords } from '../web/src/desk/ClockFace';
import { DESIGN_GROUPS, DESIGN_INFO, DESK_DESIGNS } from '../web/src/desk/designs';
import { buckets, ceiling, series } from '../web/src/desk/Graph';
import { deskScale } from '../web/src/desk/DeskGrid';
import { statsGrid } from '../web/src/desk/parts';
import { isNight, lookCode, palette, readable, readLook, type Look } from '../web/src/desk/look';
import { duration, moonPhase } from '../web/src/desk/panels';

const at = (h: number, m = 0) => new Date(2026, 5, 1, h, m);

describe('themes', () => {
  it('every one has its own files, scoped to itself, and a place in the picker', () => {
    const css = fs.readdirSync('web/src/desk/designs').filter(f => f.endsWith('.css')).map(f => [f, fs.readFileSync(`web/src/desk/designs/${f}`, 'utf8')] as const);
    for (const d of DESK_DESIGNS) {
      expect(DESIGN_GROUPS).toContain(DESIGN_INFO[d].group);
      if (d !== 'studio') expect(css.some(([, s]) => s.includes(`[data-design="${d}"]`)), d).toBe(true);
    }
    for (const [f, s] of css) {
      if (f === 'shared.css' || f === 'palettes.css') continue;
      const rules = s.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? [];
      for (const r of rules) expect(r.trim(), f).toMatch(/^\.desk\[data-design="/);
      expect(s, f).not.toMatch(/https?:\/\/(?!www\.w3\.org)/); // nothing loads from the internet
    }
    expect(new Set(DESK_DESIGNS).size).toBe(43);
  });
});

describe('share codes', () => {
  const look: Look = { design: 'synthwave', night: 'ember', back: 'weather', face: 'flip', remix: { accent: '#12ab9f', radius: 12 }, layout: deskPreset('monitor') };
  it('come back the same', () => {
    expect(readLook(`look at this: ${lookCode(look)}`)).toEqual(look);
    expect(readLook(lookCode({ ...look, layout: null, night: null }))).toEqual({ ...look, layout: null, night: null });
  });
  it('from someone else are checked', () => {
    const code = (o: object) => `TD1.${btoa(JSON.stringify(o)).replace(/=+$/, '')}`;
    for (const s of ['', 'TD1.', 'TD1.!!!!!!!!!!!!', code({ d: 'nope' }), code([1, 2, 3, 4, 5])]) expect(readLook(s), s).toBeNull();
    expect(readLook(code({ d: 'nord', a: 'red;}*{', r: 9999, b: 'x', f: 'x', n: 'x', l: [['bogus', 1, 1, 1, 1], ['apps', 'a', null, 99, 99], 7] }))).toMatchObject({ design: 'nord', night: null, back: 'theme', face: 'theme', remix: { accent: null, radius: null }, layout: { panels: ['clock', 'apps'] } });
  });
});

describe('colours and light', () => {
  it('finds a cover\'s colours and ignores greys', () => {
    const px = (r: number, g: number, b: number, n: number) => Array.from({ length: n }, () => [r, g, b, 255]).flat();
    const p = palette([...px(200, 30, 30, 20), ...px(30, 60, 200, 9), ...px(128, 128, 128, 90)]);
    expect(p).toHaveLength(2);
    expect(Math.round(p[0]![0])).toBe(0);
    expect(palette(px(90, 90, 90, 50))).toEqual([]);
    expect(readable([10, 0.9, 0.1], false)).toBe('hsl(10 90% 66%)');
    expect(readable([10, 0.9, 0.9], true)).toBe('hsl(10 90% 40%)');
  });
  it('knows night by the sun, or by the clock', () => {
    const w = { city: '', updatedAt: '', now: { tempC: 1, condition: '', highC: 1, lowC: 1 }, sunrise: at(5, 30).getTime(), sunset: at(21).getTime() };
    expect([isNight(at(5), w), isNight(at(6), w), isNight(at(20), w), isNight(at(22), w)]).toEqual([true, false, false, true]);
    expect([isNight(at(20), null), isNight(at(12), null)]).toEqual([true, false]);
  });
});

describe('clock faces', () => {
  it('says the time in words', () => {
    expect([at(8), at(8, 14), at(8, 33), at(11, 46), at(23, 58), at(0, 31)].map(timeInWords)).toEqual(["eight o'clock", 'quarter past eight', 'twenty-five to nine', 'quarter to twelve', "twelve o'clock", 'half past twelve']);
  });
  it('shows it in binary', () => {
    const read = (d: Date, h24: boolean) => [0, 1, 2, 3].map(i => binaryRows(d, h24).reduce((n, r, k) => n + (r[i] ? [8, 4, 2, 1][k]! : 0), 0)).join('');
    expect([read(at(19, 58), true), read(at(19, 58), false), read(at(0, 7), false)]).toEqual(['1958', '0758', '1207']);
  });
});

describe('graphs', () => {
  const s: SampleDTO[] = [10, null, 30, 50].map((cpu, i) => ({ t: i, cpu, mem: 1, gpu: null, down: 2e6, up: 1e5, disk: 0, temp: null, ping: null }));
  it('keep gaps, round their tops and read the latest', () => {
    expect(buckets([1, 3, null, null, 5, 7], 3)).toEqual([{ open: 1, close: 3, hi: 3, lo: 1, mean: 2 }, null, { open: 5, close: 7, hi: 7, lo: 5, mean: 6 }]);
    expect(buckets([], 5)).toEqual([]);
    expect(ceiling([2e6], 1e5)).toBe(3e6);
    expect([series('cpu', s).now, series('gpu', s).now, series('net', s).now]).toEqual(['50%', '—', '2.0 MB/s']);
  });
});

describe('pages, warnings and words', () => {
  it('finds the page for the app in front', () => {
    expect(pageForApp('Adobe Photoshop 2026', ['', 'blender, photoshop'], 3)).toBe(1);
    expect(pageForApp('Adobe Photoshop 2026', ['', 'photoshop'], 1)).toBeNull();
    expect([pageForApp(null, ['x'], 3), pageForApp('Code', [' , '], 3)]).toEqual([null, null]);
  });
  it('warns only about what is known and wrong', () => {
    const ok: DeskStatsDTO = { cpuPct: 5, memUsedGb: 8, memTotalGb: 16, diskFreeGb: 200, diskTotalGb: 500, netDownBps: 0, netUpBps: 0, batteryPct: 9, charging: true, cpuTempC: null };
    expect(alertsFor(ok)).toEqual([]);
    expect(alertsFor({ ...ok, charging: false, diskFreeGb: 5, cpuTempC: 97, memUsedGb: 15.8 }).map(a => a.id)).toEqual(['battery', 'temp', 'disk', 'memory']);
    expect(alertsFor(null)).toEqual([]);
  });
  it('writes lengths and moons', () => {
    expect([30_000, 45 * 60_000, 60 * 60_000, 135 * 60_000, 3 * 86_400_000].map(duration)).toEqual(['1 min', '45 min', '1 h', '2 h 15 min', '3 days']);
    expect(moonPhase(new Date('2026-08-12T17:37Z'))).toBe('New moon');
    expect(moonPhase(new Date('2026-08-28T04:18Z'))).toBe('Full moon');
  });
});

describe('fitting the screen', () => {
  it('spreads the stats in even rows, and never more rows than fit', () => {
    const box = (w: number, h: number) => ({ l: 0, t: 0, w, h });
    expect(statsGrid(7, null)).toEqual({ cols: 0, short: false });
    expect(statsGrid(7, box(1200, 78))).toMatchObject({ cols: 7 });
    expect(statsGrid(7, box(700, 165))).toEqual({ cols: 4, short: true });
    expect(statsGrid(7, box(400, 60))).toMatchObject({ cols: 7 }); // one row is all there is
  });
  it('draws the desk smaller on a short screen, within reason', () => {
    expect([deskScale(800), deskScale(740), deskScale(600), deskScale(300), deskScale(1280, 800)]).toEqual([1, 1, 0.811, 0.7, 0.851]);
  });
});
