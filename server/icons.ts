import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DESK_APP_ID, DESK_ICON_MAX_BYTES } from '../shared';

/**
 * The app logos the helper sent: data/desk-icons/<id>.png, written atomically, with their hashes kept in
 * memory. The folder is read once, on first use, so a restart does not make the helper send everything again.
 * Every path is built from an id that has passed DESK_APP_ID, never from anything else.
 */
export interface DeskIconStore {
  /** The held logo's hash for this id, or null. */
  hash(id: string): string | null;
  /** The held hashes for these ids (ids without a logo are left out). */
  hashes(ids: Iterable<string>): Record<string, string>;
  /** Store a checked PNG for a valid id; returns its hash, or null when it was refused or could not be written. */
  put(id: string, png: Uint8Array): string | null;
  /** Remove the logos whose ids are not in keep. The caller never passes an empty catalog. */
  prune(keep: ReadonlySet<string>): void;
  /** The PNG bytes for a valid id, or null. */
  read(id: string): Buffer | null;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** SHA-1 of the bytes, first 12 hex characters (the helper computes the same). */
export function deskIconHash(bytes: Uint8Array): string {
  return createHash('sha1').update(bytes).digest('hex').slice(0, 12);
}

const isPng = (b: Uint8Array): boolean =>
  b.length >= PNG_SIGNATURE.length && b.length <= DESK_ICON_MAX_BYTES && PNG_SIGNATURE.every((x, i) => b[i] === x);

/**
 * dir null keeps nothing (a test app with no data folder). Write failures are logged through log, with the id only.
 */
export function createDeskIconStore(dir: string | null, log?: (msg: string) => void): DeskIconStore {
  let held: Map<string, string> | null = null;
  const file = (id: string) => path.join(dir!, `${id}.png`);

  const load = (): Map<string, string> => {
    if (held) return held;
    held = new Map();
    if (!dir) return held;
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return held; }
    for (const name of names) {
      // A temp file left by a write that was cut off.
      if (name.endsWith('.tmp')) { try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* next start */ } continue; }
      const m = /^(.+)\.png$/.exec(name);
      if (!m || !DESK_APP_ID.test(m[1])) continue;
      try {
        const bytes = fs.readFileSync(file(m[1]));
        if (isPng(bytes)) held.set(m[1], deskIconHash(bytes));
      } catch { /* unreadable: not held */ }
    }
    return held;
  };

  return {
    hash(id) {
      return DESK_APP_ID.test(id) ? load().get(id) ?? null : null;
    },
    hashes(ids) {
      const map = load();
      const out: Record<string, string> = {};
      for (const id of ids) {
        const h = map.get(id);
        if (h) out[id] = h;
      }
      return out;
    },
    put(id, png) {
      if (!dir || !DESK_APP_ID.test(id) || !isPng(png)) return null;
      const map = load();
      const hash = deskIconHash(png);
      if (map.get(id) === hash) return hash;
      const tmp = path.join(dir, `${id}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(tmp, png);
        fs.renameSync(tmp, file(id));
      } catch {
        try { fs.rmSync(tmp, { force: true }); } catch { /* removed on the next start */ }
        log?.(`could not save the Desk icon for ${id}`);
        return null;
      }
      map.set(id, hash);
      return hash;
    },
    prune(keep) {
      if (!dir) return;
      const map = load();
      for (const id of [...map.keys()]) {
        if (keep.has(id)) continue;
        try { fs.rmSync(file(id), { force: true }); map.delete(id); } catch { /* tried again on the next catalog */ }
      }
    },
    read(id) {
      if (!dir || !DESK_APP_ID.test(id) || !load().has(id)) return null;
      try { return fs.readFileSync(file(id)); } catch { return null; }
    },
  };
}
