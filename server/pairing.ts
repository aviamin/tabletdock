import { randomBytes, randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PairedDTO } from '../shared';
import { readJson, safeEqual, sha256, writeSetting } from './store';

/**
 * Which screens may use TabletDock. A tablet trades a short one-time code (shown on the PC) for a long random token
 * kept in an HttpOnly cookie; only the token's hash is saved here.
 */
export const PAIR_TTL_MS = 10 * 60_000;
const MAX_DEVICES = 20;
const MAX_TRIES = 10;
const TRY_WINDOW_MS = 60_000;
/** No 0, O, 1, I or L, so a code can be read aloud and typed. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const KEY = 'paired';

interface Saved { id: string; name: string; hash: string; pairedAt: string }

export interface Pairing {
  /** The current code; a new one when the last was used or ran out. */
  code(): { code: string; expiresAt: string };
  /** Trades a code for a token. 'busy' after too many wrong tries. */
  redeem(code: string, name: string): string | null | 'busy';
  /** The paired device behind a token, or null. */
  who(token: string | undefined): string | null;
  list(current: string | null): PairedDTO[];
  remove(id: string): boolean;
}

export function createPairing(db: DatabaseSync, now: () => number = Date.now): Pairing {
  let live: { code: string; until: number } | null = null;
  let tries: number[] = [];

  const load = (): Saved[] => {
    const v = readJson(db, KEY);
    return Array.isArray(v) ? v.filter((d): d is Saved => !!d && typeof d === 'object' && ['id', 'name', 'hash', 'pairedAt'].every(k => typeof (d as Record<string, unknown>)[k] === 'string')) : [];
  };
  const save = (list: Saved[]) => writeSetting(db, KEY, JSON.stringify(list));

  return {
    code() {
      if (!live || live.until <= now()) {
        live = { code: Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''), until: now() + PAIR_TTL_MS };
      }
      return { code: live.code, expiresAt: new Date(live.until).toISOString() };
    },
    redeem(raw, name) {
      const t = now();
      tries = tries.filter(x => t - x < TRY_WINDOW_MS);
      if (tries.length >= MAX_TRIES) return 'busy';
      const code = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
      if (!live || live.until <= t || !safeEqual(code, live.code)) { tries.push(t); return null; }
      live = null;
      const token = randomBytes(32).toString('hex');
      const d: Saved = { id: randomBytes(6).toString('hex'), name: name.trim().slice(0, 40) || 'Tablet', hash: sha256(token), pairedAt: new Date(t).toISOString() };
      save([...load(), d].slice(-MAX_DEVICES));
      return token;
    },
    who(token) {
      if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
      const hash = sha256(token);
      return load().find(d => d.hash === hash)?.id ?? null;
    },
    list: current => load().map(({ id, name, pairedAt }) => ({ id, name, pairedAt, current: id === current })),
    remove(id) {
      const all = load();
      const next = all.filter(d => d.id !== id);
      if (next.length === all.length) return false;
      save(next);
      return true;
    },
  };
}
