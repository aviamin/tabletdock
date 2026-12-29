import { useEffect, useRef } from 'react';

export type Sky = 'rain' | 'snow' | 'stars' | 'sun' | 'cloud';
export function skyOf(condition: string | undefined, night: boolean): Sky {
  if (/snow/i.test(condition ?? '')) return 'snow';
  if (/rain|drizzle|shower|thunder/i.test(condition ?? '')) return 'rain';
  if (/^cloudy|fog/i.test(condition ?? '')) return 'cloud';
  return night ? 'stars' : 'sun';
}

/** The real weather outside, drawn quietly behind the panels: 24 frames a second, and nothing at all while hidden or still. */
export function WeatherBack({ sky, storm, still }: { sky: Sky; storm: boolean; still: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const falls = sky === 'rain' || sky === 'snow';
  useEffect(() => {
    const c = ref.current, g = c?.getContext('2d');
    if (!c || !g || !falls) return undefined;
    const size = () => { c.width = c.clientWidth; c.height = c.clientHeight; };
    size();
    window.addEventListener('resize', size);
    const bits = Array.from({ length: sky === 'rain' ? 130 : 90 }, () => ({ x: Math.random(), y: Math.random(), z: 0.4 + Math.random() * 0.6, p: Math.random() * 6 }));
    let raf = 0, last = 0;
    const draw = (t: number) => {
      raf = still ? 0 : requestAnimationFrame(draw);
      if (t - last < 40 && last) return;
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 0.04;
      last = t || 1;
      g.clearRect(0, 0, c.width, c.height);
      g.strokeStyle = g.fillStyle = getComputedStyle(c).color;
      for (const b of bits) {
        b.y += dt * b.z * (sky === 'rain' ? 1.5 : 0.09);
        if (sky === 'rain') b.x -= dt * 0.06;
        if (b.y > 1.05) { b.y = -0.05; b.x = Math.random() * 1.1; }
        const x = b.x * c.width + (sky === 'snow' ? Math.sin(t / 1500 + b.p) * 14 : 0), y = b.y * c.height;
        g.globalAlpha = b.z * (sky === 'rain' ? 0.28 : 0.55);
        g.beginPath();
        if (sky === 'rain') { g.lineWidth = b.z * 1.5; g.moveTo(x, y); g.lineTo(x - 1.6, y + 22 * b.z); g.stroke(); } else { g.arc(x, y, b.z * 2.6, 0, 7); g.fill(); }
      }
    };
    draw(0);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', size); };
  }, [sky, falls, still]);
  return (
    <div className={`desk-back wx-back ${sky === 'stars' ? 'bk-stars' : `wx-${sky}`}`} data-storm={storm ? '' : undefined} aria-hidden="true">
      {falls ? <canvas ref={ref} /> : <><i /><i /><i /></>}
    </div>
  );
}
