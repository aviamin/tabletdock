/**
 * This device's identity for its saved layout: a random UUID v4 made once and kept in localStorage, apart
 * from the session, so a new login on the same device gets its layout back. When storage is unavailable an
 * in-memory id is used and the layout lasts only for this visit.
 */
const KEY = 'tabletdock.deviceId';
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let memory: string | null = null;

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // No randomUUID (an insecure context): build a v4 by hand.
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The stored id (lowercased, as the server keys it), creating it on first use. */
export function deviceId(): string {
  try {
    const stored = localStorage.getItem(KEY)?.toLowerCase();
    if (stored && V4.test(stored)) return (memory = stored);
  } catch { /* storage blocked: fall through to the in-memory id */ }
  memory ??= newId();
  try { localStorage.setItem(KEY, memory); } catch { /* private mode or quota: the id lasts this visit */ }
  return memory;
}
