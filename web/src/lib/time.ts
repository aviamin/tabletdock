import { getPref } from './devicePrefs';

/** How long ago, for a Last seen line: "just now", "5 min ago", "3 h ago", "2 days ago" ('' for a bad time). */
export function sinceLabel(iso: string, now: Date): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const min = Math.floor((now.getTime() - t) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

/** A time of day the way this screen shows it: `5:30` or `17:30`. */
export const shortTime = (d: Date): string =>
  `${getPref('clock24') ? d.getHours() : d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;

/** The same with AM or PM, for a time that isn't obviously now. */
export const fullTime = (d: Date): string => (getPref('clock24') ? shortTime(d) : `${shortTime(d)} ${d.getHours() < 12 ? 'AM' : 'PM'}`);
