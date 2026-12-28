/**
 * Desk mode's ping: a short two-tone sound, made with WebAudio (no sound files), when a Claude Code
 * session goes to needs approval or finished. Browsers allow sound only after a gesture, so nothing plays until
 * `unlockPing` has run inside a tap on the tablet (Desk listens only while the deskPing pref is on). Never throws: a page without WebAudio stays quiet.
 */
import { useEffect, useRef } from 'react';
import type { DeskSessionDTO } from '@shared';

/** The two tones (Hz), each this long (s), at a quiet level. */
const TONES = [880, 1320] as const;
const TONE_S = 0.12;
const LEVEL = 0.08;

let ctx: AudioContext | null = null;

type AudioCtor = new () => AudioContext;
const audioCtor = (): AudioCtor | null => {
  const w = globalThis as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
};

/** Call from inside a tap: makes (or wakes) the audio context, so later pings can play. */
export function unlockPing(): void {
  try {
    if (!ctx) {
      const C = audioCtor();
      if (!C) return;
      ctx = new C();
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  } catch { ctx = null; }
}

/** Plays the two tones, if a tap has unlocked sound. A context the browser suspended (a backgrounded tab) is resumed first. */
export function playPing(): void {
  const c = ctx;
  if (!c) return;
  if (c.state === 'suspended') {
    try { void c.resume().then(() => tones(c), () => {}); } catch { /* stay quiet */ }
    return;
  }
  tones(c);
}

function tones(c: AudioContext): void {
  try {
    const t0 = c.currentTime;
    TONES.forEach((hz, i) => {
      const start = t0 + i * TONE_S;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(hz, start);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(LEVEL, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + TONE_S);
      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(start);
      osc.stop(start + TONE_S);
    });
  } catch { /* a closed or broken context: stay quiet */ }
}

/** Tests: forget the unlocked context. */
export function resetPing(): void {
  ctx = null;
}

const PINGS: ReadonlySet<DeskSessionDTO['state']> = new Set(['approve', 'done']);

/**
 * Pings once per update in which a session goes to approve or done: a change from its last state (a new session
 * counts), never the first render. Only while `on` (the deskPing pref); the state is still tracked while off.
 */
export function useSessionPing(sessions: readonly DeskSessionDTO[] | undefined, on: boolean): void {
  const last = useRef<Map<string, DeskSessionDTO['state']> | null>(null);
  useEffect(() => {
    if (!sessions) return;
    const prev = last.current;
    const next = new Map(sessions.map(s => [s.id, s.state] as const));
    last.current = next;
    if (!prev || !on) return;
    if (sessions.some(s => PINGS.has(s.state) && prev.get(s.id) !== s.state)) playPing();
  }, [sessions, on]);
}
