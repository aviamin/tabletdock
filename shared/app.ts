import type { DeskDTO } from './desk';
import type { ExtrasDTO, PcDTO, SampleDTO } from './extras';

/** HH:MM, 24-hour. */
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface WeatherDTO { city: string; updatedAt: string; now: { tempC: number; condition: string; highC: number; lowC: number };
  /** The next 24 hours and 6 days, and today's sun (ms). Missing when the forecast didn't come. */
  hours?: { t: number; tempC: number; rain: number; condition: string }[];
  days?: { t: number; highC: number; lowC: number; rain: number; condition: string }[];
  sunrise?: number; sunset?: number;
}
export interface TodoDTO { id: string; text: string; done: boolean }
export const TODO_MAX = 50;
export const TODO_TEXT_MAX = 200;

/** Settings shared by every screen. `city` is '' until one is chosen. */
export interface AppSettingsDTO { city: string }
/** Who is asking: `local` is the PC itself, which may pair new tablets. */
export interface MeDTO { ok: boolean; local: boolean; demo: boolean }
export interface PairDTO { url: string; code: string; qr: string; others: string[]; expiresAt: string }
export interface PairedDTO { id: string; name: string; pairedAt: string; current: boolean }

export type ServerEvent =
  | { type: 'desk'; desk: DeskDTO }
  | { type: 'todos'; todos: TodoDTO[] }
  | { type: 'weather'; weather: WeatherDTO | null }
  | { type: 'settings'; settings: AppSettingsDTO }
  | { type: 'pc'; pc: PcDTO | null }
  | { type: 'sample'; sample: SampleDTO }
  | { type: 'extras'; extras: ExtrasDTO }
  /** A line to show now, from `tabletdock say`, a finished job or the focus timer. */
  | { type: 'notice'; text: string; good: boolean | null };

/** To-dos from anything: bad rows dropped, text trimmed and capped, ids unique. Null when it isn't a list. */
export function parseTodos(v: unknown): TodoDTO[] | null {
  if (!Array.isArray(v)) return null;
  const out: TodoDTO[] = [];
  const seen = new Set<string>();
  for (const r of v) {
    if (out.length >= TODO_MAX) break;
    if (!r || typeof r !== 'object') continue;
    const { id, text, done } = r as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/i.test(id) || seen.has(id) || typeof text !== 'string') continue;
    const t = text.trim().slice(0, TODO_TEXT_MAX);
    if (!t) continue;
    seen.add(id);
    out.push({ id, text: t, done: done === true });
  }
  return out;
}
