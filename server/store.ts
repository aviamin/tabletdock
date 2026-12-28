import fs from 'node:fs';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Context } from 'hono';

export class InputError extends Error {}
export class BodyTooLargeError extends Error {}

/** Everything TabletDock saves lives in one small key-value table. */
export function openStore(file: string): DatabaseSync {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return db;
}

export function readSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function writeSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** A saved JSON value, or null when missing or unreadable. */
export function readJson(db: DatabaseSync, key: string): unknown {
  try { return JSON.parse(readSetting(db, key) ?? 'null'); } catch { return null; }
}

/** The JSON object body, measured before it is parsed. */
export async function objectBody(c: Context, maxBytes: number): Promise<Record<string, unknown>> {
  if (Number(c.req.header('content-length') ?? 0) > maxBytes) throw new BodyTooLargeError();
  const text = await c.req.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new BodyTooLargeError();
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new InputError('body must be JSON'); }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new InputError('body must be an object');
  return body as Record<string, unknown>;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A client-made UUID v4, lowercased so one device never gets two layouts. */
export function deviceId(raw: unknown): string {
  if (typeof raw !== 'string' || !UUID_V4.test(raw)) throw new InputError('device id must be a UUID v4');
  return raw.toLowerCase();
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Constant-time compare (both sides are hashed first, so length never leaks). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a), 'hex'), Buffer.from(sha256(b), 'hex'));
}
