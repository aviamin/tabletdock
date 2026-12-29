import type { WeatherDTO } from '../shared';

/** Weather from Open-Meteo (free, no key). It gets the city name, then only that city's coordinates. */
const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Obj : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const first = (v: unknown): number | null => (Array.isArray(v) ? num(v[0]) : null);

/** WMO weather codes in words. */
export function condition(code: number | null): string {
  if (code === null) return 'Unknown';
  if (code === 0) return 'Clear';
  if (code === 1) return 'Mostly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Cloudy';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Snow';
  if (code >= 80 && code <= 82) return 'Showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Unknown';
}

/** The hours and days ahead. Any that came incomplete are left out. */
function forecast(h: Obj, d: Obj): Pick<WeatherDTO, 'hours' | 'days' | 'sunrise' | 'sunset'> {
  const col = (o: Obj, k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]).map(num) : []);
  const [ht, hv, hr, hc] = ['time', 'temperature_2m', 'precipitation_probability', 'weather_code'].map(k => col(h, k)) as [(number | null)[], (number | null)[], (number | null)[], (number | null)[]];
  const [dt, hi, lo, dc, dr, up, down] = ['time', 'temperature_2m_max', 'temperature_2m_min', 'weather_code', 'precipitation_probability_max', 'sunrise', 'sunset'].map(k => col(d, k)) as [(number | null)[], (number | null)[], (number | null)[], (number | null)[], (number | null)[], (number | null)[], (number | null)[]];
  const hours = ht.flatMap((t, i) => (t !== null && hv[i] != null ? [{ t: t * 1000, tempC: hv[i]!, rain: hr[i] ?? 0, condition: condition(hc[i] ?? null) }] : []));
  const days = dt.flatMap((t, i) => (t !== null && hi[i] != null && lo[i] != null ? [{ t: t * 1000, highC: hi[i]!, lowC: lo[i]!, rain: dr[i] ?? 0, condition: condition(dc[i] ?? null) }] : []));
  return { ...(hours.length ? { hours } : {}), ...(days.length ? { days } : {}), ...(up[0] && down[0] ? { sunrise: up[0] * 1000, sunset: down[0] * 1000 } : {}) };
}

export function demoForecast(now: number): Pick<WeatherDTO, 'hours' | 'days' | 'sunrise' | 'sunset'> {
  const hour = Math.floor(now / 3_600_000) * 3_600_000, sky = ['Partly cloudy', 'Clear', 'Rain', 'Cloudy', 'Clear', 'Showers'];
  const at = (h: number, m: number) => new Date(now).setHours(h, m, 0, 0);
  return {
    hours: Array.from({ length: 24 }, (_, i) => { const t = hour + i * 3_600_000; return { t, tempC: 16.5 + 4.5 * Math.sin(((new Date(t).getHours() - 9) / 24) * 2 * Math.PI), rain: Math.max(0, Math.round(60 * Math.sin((i - 5) / 3.4))), condition: 'Partly cloudy' }; }),
    days: sky.map((condition, i) => ({ t: now + i * 86_400_000, highC: [21, 23, 17, 18, 22, 19][i]!, lowC: [12, 13, 11, 9, 11, 12][i]!, rain: [10, 0, 80, 20, 0, 60][i]!, condition })), sunrise: at(6, 41), sunset: at(18, 52),
  };
}

async function json(url: string, fetchFn: typeof fetch): Promise<Obj | null> {
  try {
    const r = await fetchFn(url, { headers: { 'user-agent': 'TabletDock', accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    return r.ok ? obj(await r.json()) : null;
  } catch { return null; }
}

/** The city's name and place ("Paris, France"), or null when there is no such city or no network. */
export async function findCity(city: string, fetchFn: typeof fetch = fetch): Promise<{ label: string; lat: number; lon: number } | null> {
  // "Boston, MA" finds nothing, so only the part before a comma is searched; the rest picks among the matches.
  const [name = '', ...rest] = city.split(',').map(s => s.trim());
  const hint = rest.join(' ').toLowerCase();
  const data = await json(`${GEOCODE}?${new URLSearchParams({ name, count: '10', language: 'en', format: 'json' })}`, fetchFn);
  const rows = (Array.isArray(data?.results) ? data.results : []).map(obj).filter(r => num(r.latitude) !== null && num(r.longitude) !== null);
  const says = (r: Obj) => [r.admin1, r.country, r.country_code].some(x => typeof x === 'string' && x.toLowerCase() === hint);
  const hit = (hint && rows.find(says)) || rows[0];
  if (!hit) return null;
  const label = [hit.name, hit.admin1 ?? hit.country].filter(x => typeof x === 'string' && x).join(', ');
  return { label: label || name, lat: hit.latitude as number, lon: hit.longitude as number };
}

export async function fetchWeather(city: string, fetchFn: typeof fetch = fetch, now = new Date()): Promise<WeatherDTO | null> {
  const place = await findCity(city, fetchFn);
  if (!place) return null;
  const f = await json(`${FORECAST}?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,weather_code`
    + '&hourly=temperature_2m,precipitation_probability,weather_code&forecast_hours=24'
    + '&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,sunrise,sunset&timezone=auto&timeformat=unixtime&forecast_days=6', fetchFn);
  if (!f) return null;
  const cur = obj(f.current), day = obj(f.daily);
  const tempC = num(cur.temperature_2m), highC = first(day.temperature_2m_max), lowC = first(day.temperature_2m_min);
  if (tempC === null || highC === null || lowC === null) return null;
  return { city: place.label, updatedAt: now.toISOString(), now: { tempC, highC, lowC, condition: condition(num(cur.weather_code)) }, ...forecast(obj(f.hourly), day) };
}
