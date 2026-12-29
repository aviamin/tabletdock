import type { DeskStatsDTO } from '@shared';

/** What is worth a banner. Each has an id, so it shows once until it clears. */
export function alertsFor(s: DeskStatsDTO | null): { id: string; text: string }[] {
  if (!s) return [];
  const out: { id: string; text: string }[] = [];
  if (s.batteryPct !== null && s.charging === false && s.batteryPct <= 15) out.push({ id: 'battery', text: `Your PC's battery is at ${Math.round(s.batteryPct)}%` });
  if (s.cpuTempC !== null && s.cpuTempC >= 92) out.push({ id: 'temp', text: `Your PC is running hot: ${Math.round(s.cpuTempC)}°C` });
  if (s.diskFreeGb !== null && s.diskTotalGb && s.diskFreeGb / s.diskTotalGb < 0.04) out.push({ id: 'disk', text: `Your PC's disk is almost full: ${Math.round(s.diskFreeGb)} GB left` });
  if (s.memUsedGb !== null && s.memTotalGb && s.memUsedGb / s.memTotalGb > 0.95) out.push({ id: 'memory', text: 'Your PC is almost out of memory' });
  return out;
}

/** The page for the app in front: the first whose list (names split by commas) names it, or null. */
export function pageForApp(front: string | null, apps: readonly string[], pages: number): number | null {
  const f = front?.toLowerCase();
  if (!f) return null;
  const i = apps.slice(0, pages).findIndex(l => l.split(',').some((a) => { const n = a.trim().toLowerCase(); return n !== '' && f.includes(n); }));
  return i < 0 ? null : i;
}
