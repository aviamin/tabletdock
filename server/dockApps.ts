import type { DatabaseSync } from 'node:sqlite';
import { DESK_APP_ID, DESK_DOCK_MAX } from '../shared';
import { readSetting, writeSetting } from './store';

/** The dock choice: account-wide, a JSON array of app ids in dock order. No key means the catalog's defaults. */
export const DESK_APPS_KEY = 'desk.apps';

/** One device's Desk layout: {layout, version} as JSON. Removing the device deletes it. */
export const deskLayoutKey = (deviceId: string): string => `desk.layout.${deviceId}`;

export class DeskAppsInputError extends Error {
  constructor(message: string) { super(message); this.name = 'DeskAppsInputError'; }
}

/** Unique DESK_APP_ID strings, at most 12; else the reason it isn't. */
function invalid(v: unknown): string | null {
  if (!Array.isArray(v)) return 'The dock is a list of apps, or none to reset it.';
  if (v.length > DESK_DOCK_MAX) return `The dock holds at most ${DESK_DOCK_MAX} apps.`;
  const seen = new Set<string>();
  for (const id of v) {
    if (typeof id !== 'string' || !DESK_APP_ID.test(id)) return 'The dock holds only apps from the list.';
    if (seen.has(id)) return 'The dock holds each app once.';
    seen.add(id);
  }
  return null;
}

/** The saved dock choice, or null when none is saved (or the saved value is garbage), so the defaults apply. */
export function getDeskApps(db: DatabaseSync): string[] | null {
  const raw = readSetting(db, DESK_APPS_KEY);
  if (raw === null) return null;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  return invalid(v) === null ? [...(v as string[])] : null;
}

/**
 * Saves the dock choice (validated first: unique ids of the id shape, at most 12; throws DeskAppsInputError), or
 * deletes the key for null so the dock goes back to the defaults. Ids need not be in the catalog: the dock filters
 * at display time, so a choice survives a catalog that is empty or partial.
 */
export function setDeskApps(db: DatabaseSync, chosen: unknown): string[] | null {
  if (chosen === null) {
    db.prepare('DELETE FROM settings WHERE key = ?').run(DESK_APPS_KEY);
    return null;
  }
  const why = invalid(chosen);
  if (why !== null) throw new DeskAppsInputError(why);
  writeSetting(db, DESK_APPS_KEY, JSON.stringify(chosen));
  return getDeskApps(db);
}
