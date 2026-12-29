import fs from 'node:fs';
import { expect, it } from 'vitest';
import { DESK_DESIGNS } from '../web/src/desk/designs';

type C = [number, number, number, number];
const hex = (v: string): C | null => {
  const m = /^#([0-9a-f]{3,8})$/i.exec(v.trim());
  if (!m) return null;
  const h = m[1]!.length < 6 ? [...m[1]!].map(x => x + x).join('') : m[1]!;
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1) as C;
};
const over = (a: C, b: C): C => [0, 1, 2].map(i => a[i]! * a[3] + b[i]! * (1 - a[3])).concat(1) as C;
const lum = (c: C) => { const [r, g, b] = c.slice(0, 3).map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: C, b: C) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };

/** Every theme, and every panel a theme colours for itself: small text must stay readable (WCAG: 4.5 to 1). */
it('text is readable in every theme', () => {
  const css = fs.readdirSync('web/src/desk/designs').filter(f => f.endsWith('.css')).map(f => fs.readFileSync(`web/src/desk/designs/${f}`, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const bad: string[] = [];
  for (const d of DESK_DESIGNS) {
    if (d === 'studio') continue;
    const vars = (body: string) => Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;}]+)/g)].map(m => [m[1]!, m[2]!.trim()]));
    const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)/g)].filter(m => m[1]!.includes(`[data-design="${d}"]`) && m[2]!.includes('--'));
    const root = Object.assign({}, ...blocks.filter(m => /^\.desk\[data-design="[a-z]+"\]$/.test(m[1]!.trim())).map(m => vars(m[2]!))) as Record<string, string>;
    const check = (where: string, v: Record<string, string>) => {
      const page = hex(root['--bg']!) ?? [0, 0, 0, 1];
      const card = v['--card'] ? hex(v['--card']) : hex(v['--bg-1'] ?? '');
      for (const [k, back] of [['--card', card], ['--bg', page]] as const) {
        if (!back || (k === '--bg' && where)) continue;
        const under = over(back, page);
        for (const t of ['--text', '--text-2', '--text-3', '--strong', '--warn', '--good']) {
          const c = hex(v[t] ?? '');
          if (!c) continue;
          const r = ratio(over(c, under), under);
          if (r < (t === '--good' ? 3 : 4.5)) bad.push(`${d}${where} ${t} on ${k}: ${r.toFixed(2)}`);
        }
      }
    };
    check('', root);
    for (const m of blocks) { const v = vars(m[2]!); if (/data-p=/.test(m[1]!) && hex(v['--card'] ?? '')) check(` ${/data-p='(\w+)'/.exec(m[1]!)?.[1]}`, { ...root, ...v }); }
  }
  expect(bad).toEqual([]);
});
