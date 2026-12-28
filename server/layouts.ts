import type { DatabaseSync } from 'node:sqlite';
import { sanitizeDeskLayout, type DeskLayoutReplyDTO } from '../shared';
import { readSetting, writeSetting } from './store';
import { deskLayoutKey } from './dockApps';

const NONE: DeskLayoutReplyDTO = { layout: null, version: 0 };

/**
 * The stored layout, re-sanitized on the way out so an old or hand-edited value can't break Desk. A value that
 * isn't {layout, version} with a positive whole version reads as none, so a PUT from version 0 replaces it.
 */
function stored(db: DatabaseSync, deviceId: string): DeskLayoutReplyDTO {
  const raw = readSetting(db, deskLayoutKey(deviceId));
  if (raw === null) return { ...NONE };
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return { ...NONE }; }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { ...NONE };
  const { layout, version } = v as Record<string, unknown>;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return { ...NONE };
  return { layout: sanitizeDeskLayout(layout), version };
}

/** The device's saved Desk layout, or none (the default shows). */
export function getDeskLayout(db: DatabaseSync, deviceId: string): DeskLayoutReplyDTO {
  return stored(db, deviceId);
}

/** Saves a sanitized layout when baseVersion matches the stored version (0 when none); otherwise returns the current one. */
export function putDeskLayout(
  db: DatabaseSync, deviceId: string, raw: unknown, baseVersion: number,
): { version: number } | { conflict: DeskLayoutReplyDTO } {
  const current = stored(db, deviceId);
  if (baseVersion !== current.version) return { conflict: current };
  const version = current.version + 1;
  writeSetting(db, deskLayoutKey(deviceId), JSON.stringify({ layout: sanitizeDeskLayout(raw), version }));
  return { version };
}
