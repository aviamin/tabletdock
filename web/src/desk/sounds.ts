/** Background sounds made on the tablet itself with WebAudio: no files, no streams, no account. */
export const SOUNDS = [['rain', 'Rain'], ['waves', 'Waves'], ['brown', 'Deep noise'], ['fan', 'Fan']] as const;
export type SoundId = typeof SOUNDS[number][0];

let ctx: AudioContext | null = null, out: GainNode | null = null;
const live = new Map<SoundId, { gain: GainNode; stop(): void }>();

function noise(c: AudioContext, brown: boolean): AudioBufferSourceNode {
  const len = c.sampleRate * 6, b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
  let v = 0;
  for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; if (brown) { v = (v + 0.02 * w) / 1.02; d[i] = v * 3.5; } else d[i] = w; }
  // The end fades into the start, so the loop has no click.
  const f = c.sampleRate / 4;
  for (let i = 0; i < f; i++) { const k = i / f; d[len - f + i] = d[len - f + i]! * (1 - k) + d[i]! * k; }
  const s = c.createBufferSource();
  s.buffer = b; s.loop = true; s.loopStart = 0.25;
  return s;
}

export function setSoundLevel(v: number): void { if (ctx && out) out.gain.setTargetAtTime(v, ctx.currentTime, 0.1); }
export const playing = (): SoundId[] => [...live.keys()];

/** Call from a tap. Never throws: a browser without WebAudio stays quiet. */
export function toggleSound(id: SoundId, level: number): void {
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    const c = ctx;
    if (!out) { out = c.createGain(); out.connect(c.destination); }
    out.gain.value = level;
    const on = live.get(id);
    if (on) { on.gain.gain.setTargetAtTime(0, c.currentTime, 0.25); setTimeout(() => on.stop(), 1200); live.delete(id); return; }
    const src = noise(c, id === 'brown' || id === 'waves'), gain = c.createGain(), f = c.createBiquadFilter(), extra: OscillatorNode[] = [];
    f.type = id === 'rain' ? 'highpass' : 'lowpass';
    f.frequency.value = { rain: 1100, waves: 900, brown: 500, fan: 420 }[id];
    if (id === 'waves') { const lfo = c.createOscillator(), amt = c.createGain(); lfo.frequency.value = 0.11; amt.gain.value = 0.45; lfo.connect(amt).connect(gain.gain); lfo.start(); extra.push(lfo); }
    gain.gain.value = 0;
    gain.gain.setTargetAtTime({ rain: 0.16, waves: 0.6, brown: 0.8, fan: 0.35 }[id], c.currentTime, 0.4);
    src.connect(f).connect(gain).connect(out);
    src.start();
    live.set(id, { gain, stop() { src.stop(); extra.forEach(o => o.stop()); gain.disconnect(); } });
  } catch { /* no sound here */ }
}
