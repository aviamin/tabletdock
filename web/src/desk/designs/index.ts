/**
 * The desk's themes: a look per screen. Studio is the base look in desk.css. Every other theme is a module (fonts plus a
 * stylesheet scoped to `.desk[data-design="..."]`), loaded the first time it is shown. DESIGN_INFO holds what CSS can't
 * say on its own: the group in Settings, the card padding (the parts size themselves inside it), the clock face, how
 * meters and graphs are drawn, and the backdrop.
 */
export const DESK_DESIGNS = [
  'studio', 'ambient', 'nightfall', 'editorial', 'ember', 'zen', 'chrono',
  'bento', 'control', 'timeline', 'transit', 'turntable',
  'swiss', 'broadsheet', 'brutalist', 'hifi', 'eink',
  'instrument', 'console', 'terminal', 'devops', 'ide', 'market', 'mission', 'scope', 'pcb', 'modular',
  'synthwave', 'cyberpunk', 'hud', 'radar', 'rain', 'rpg',
  'nightsky', 'orbital',
  'catppuccin', 'dracula', 'nord', 'gruvbox', 'tokyo', 'rosepine', 'solarized', 'latte',
] as const;
export type DeskDesign = typeof DESK_DESIGNS[number];

export type ClockFace = 'digits' | 'analog' | 'flip' | 'ring' | 'words' | 'binary';
export type GraphStyle = 'area' | 'line' | 'bars' | 'candles';
export type MeterStyle = 'bar' | 'blocks' | 'ring' | 'knob';
export type BackdropName = 'none' | 'glow' | 'stars' | 'synth' | 'rain' | 'radar' | 'orbit';
export type DesignGroup = 'Calm' | 'Cards' | 'Light' | 'Technical' | 'Neon and retro' | 'Space' | 'Editor colors';
export const DESIGN_GROUPS: readonly DesignGroup[] = ['Calm', 'Cards', 'Light', 'Technical', 'Neon and retro', 'Space', 'Editor colors'];

export interface DesignInfo {
  label: string; group: DesignGroup;
  /** Panels are cards with this padding (x, y) inside a border `line` px wide. Absent: no cards. */
  pad?: readonly [number, number]; line?: number;
  face?: ClockFace; graph?: GraphStyle; meters?: MeterStyle; back?: BackdropName;
  /** The clock's width in ems, for a font wider than most (default 2.9). */
  em?: number;
}

const CARD = [16, 11] as const;
const TIGHT = [13, 9] as const;
export const DESIGN_INFO: Readonly<Record<DeskDesign, DesignInfo>> = {
  studio: { label: 'Studio', group: 'Calm' },
  ambient: { label: 'Ambient', group: 'Calm', pad: [18, 11], back: 'glow' },
  nightfall: { label: 'Nightfall', group: 'Calm', pad: [18, 11] },
  editorial: { label: 'Editorial', group: 'Calm' },
  ember: { label: 'Ember', group: 'Calm' },
  zen: { label: 'Zen', group: 'Calm', face: 'ring', graph: 'line' },
  chrono: { label: 'Chrono', group: 'Calm', face: 'analog', graph: 'line' },

  bento: { label: 'Bento', group: 'Cards', pad: CARD, line: 0, meters: 'ring', graph: 'bars' },
  control: { label: 'Control', group: 'Cards', pad: [18, 11], line: 0 },
  timeline: { label: 'Timeline', group: 'Cards', pad: CARD, line: 0, graph: 'bars' },
  transit: { label: 'Transit', group: 'Cards', pad: CARD, line: 0, face: 'flip', graph: 'bars' },
  turntable: { label: 'Turntable', group: 'Cards', pad: CARD },

  swiss: { label: 'Swiss', group: 'Light', graph: 'bars' },
  broadsheet: { label: 'Broadsheet', group: 'Light', graph: 'line' },
  brutalist: { label: 'Brutalist', group: 'Light', pad: TIGHT, line: 3, meters: 'bar', graph: 'bars', em: 3.7 },
  hifi: { label: 'Hi-Fi', group: 'Light', pad: CARD, meters: 'knob', graph: 'bars' },
  eink: { label: 'E-ink', group: 'Light', graph: 'line' },

  instrument: { label: 'Instrument', group: 'Technical', graph: 'line' },
  console: { label: 'Console', group: 'Technical', pad: CARD, graph: 'line' },
  terminal: { label: 'Terminal', group: 'Technical', pad: TIGHT, meters: 'blocks', em: 3.3 },
  devops: { label: 'DevOps', group: 'Technical', pad: CARD, em: 3.4 },
  ide: { label: 'IDE', group: 'Technical', pad: TIGHT, em: 3.4 },
  market: { label: 'Market', group: 'Technical', pad: [12, 8], graph: 'candles', em: 3.4 },
  mission: { label: 'Mission', group: 'Technical', pad: TIGHT, graph: 'line', em: 3.4 },
  scope: { label: 'Scope', group: 'Technical', pad: TIGHT, graph: 'line', meters: 'blocks', em: 3.4 },
  pcb: { label: 'Circuit board', group: 'Technical', pad: TIGHT, meters: 'blocks', graph: 'bars' },
  modular: { label: 'Modular', group: 'Technical', pad: TIGHT, line: 0, meters: 'knob', graph: 'line', em: 3.4 },

  synthwave: { label: 'Synthwave', group: 'Neon and retro', pad: TIGHT, line: 2, back: 'synth', em: 4 },
  cyberpunk: { label: 'Cyberpunk', group: 'Neon and retro', pad: TIGHT, meters: 'blocks', graph: 'bars', em: 3.4 },
  hud: { label: 'HUD', group: 'Neon and retro', pad: TIGHT, meters: 'ring', graph: 'line' },
  radar: { label: 'Radar', group: 'Neon and retro', pad: TIGHT, back: 'radar', graph: 'line' },
  rain: { label: 'Code rain', group: 'Neon and retro', pad: TIGHT, back: 'rain', meters: 'blocks', graph: 'bars' },
  rpg: { label: 'RPG', group: 'Neon and retro', pad: [13, 8], line: 3, meters: 'blocks', graph: 'bars', em: 5.3 },

  nightsky: { label: 'Night sky', group: 'Space', pad: CARD, back: 'stars' },
  orbital: { label: 'Orbital', group: 'Space', pad: CARD, back: 'orbit', graph: 'line', em: 3.2 },

  catppuccin: { label: 'Catppuccin', group: 'Editor colors', pad: CARD },
  dracula: { label: 'Dracula', group: 'Editor colors', pad: CARD },
  nord: { label: 'Nord', group: 'Editor colors', pad: CARD },
  gruvbox: { label: 'Gruvbox', group: 'Editor colors', pad: CARD },
  tokyo: { label: 'Tokyo Night', group: 'Editor colors', pad: CARD },
  rosepine: { label: 'Rosé Pine', group: 'Editor colors', pad: CARD },
  solarized: { label: 'Solarized', group: 'Editor colors', pad: CARD },
  latte: { label: 'Latte', group: 'Editor colors', pad: CARD },
};
export const DESK_DESIGN_LABELS = Object.fromEntries(DESK_DESIGNS.map(d => [d, DESIGN_INFO[d].label])) as Record<DeskDesign, string>;

/** Without cards, a panel keeps this much free on its right and under it, so neighbours don't run together (shared.css). */
const OPEN_GAP = [18, 6] as const;

/** How much of a panel's box its card takes: [x, y] in pixels, border included. */
export function designInset(d: DeskDesign): readonly [number, number] {
  const i = DESIGN_INFO[d];
  if (d === 'instrument') return [26, 22]; // its own boxes, in instrument.css
  return i.pad ? [2 * (i.pad[0] + (i.line ?? 1)), 2 * (i.pad[1] + (i.line ?? 1))] : [...OPEN_GAP];
}

const palettes = () => import('./palettes');
const LOADERS: Record<Exclude<DeskDesign, 'studio'>, () => Promise<unknown>> = {
  ambient: () => import('./ambient'), nightfall: () => import('./nightfall'), editorial: () => import('./editorial'), ember: () => import('./ember'),
  zen: () => import('./zen'), chrono: () => import('./chrono'), bento: () => import('./bento'), control: () => import('./control'),
  timeline: () => import('./timeline'), transit: () => import('./transit'), turntable: () => import('./turntable'), swiss: () => import('./swiss'),
  broadsheet: () => import('./broadsheet'), brutalist: () => import('./brutalist'), hifi: () => import('./hifi'), eink: () => import('./eink'),
  instrument: () => import('./instrument'), console: () => import('./console'), terminal: () => import('./terminal'), devops: () => import('./devops'),
  ide: () => import('./ide'), market: () => import('./market'), mission: () => import('./mission'), scope: () => import('./scope'), pcb: () => import('./pcb'),
  modular: () => import('./modular'), synthwave: () => import('./synthwave'), cyberpunk: () => import('./cyberpunk'), hud: () => import('./hud'),
  radar: () => import('./radar'), rain: () => import('./rain'), rpg: () => import('./rpg'), nightsky: () => import('./nightsky'), orbital: () => import('./orbital'),
  catppuccin: palettes, dracula: palettes, nord: palettes, gruvbox: palettes, tokyo: palettes, rosepine: palettes, solarized: palettes, latte: palettes,
};

const loading = new Map<DeskDesign, Promise<void>>();

/** Loads a theme's fonts and styles, once. Studio is always there. A failed load can be asked for again. */
export function loadDesign(d: DeskDesign): Promise<void> {
  if (d === 'studio') return Promise.resolve();
  let p = loading.get(d);
  if (!p) {
    p = LOADERS[d]().then(() => undefined, (e: unknown) => { loading.delete(d); throw e; });
    loading.set(d, p);
  }
  return p;
}
