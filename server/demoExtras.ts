import { daysAgo, dayKey, HISTORY_MAX, type AgendaDTO, type CountdownDTO, type GithubDTO, type HabitDTO, type JobDTO, type NewsDTO, type SampleDTO, type ScreenTimeDTO } from '../shared';

/** Made-up content for the demo. The same every time, so screenshots match. */
const rand = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
const at = (now: number, day: number, h: number, m = 0) => { const d = daysAgo(new Date(now), -day); d.setHours(h, m); return d.getTime(); };

export const demoExtras = {
  history: (now: number): SampleDTO[] => Array.from({ length: HISTORY_MAX }, (_, i) => {
    const w = (mid: number, amp: number, p: number) => Math.max(0, mid + amp * (Math.sin(i / p) + 0.5 * Math.sin(i / (p * 0.31)) + 0.5 * (rand(i) - 0.5)));
    return { t: now - (HISTORY_MAX - i) * 5000, cpu: w(27, 14, 17), mem: w(36, 2, 60), gpu: w(34, 20, 23), down: w(3.1e6, 2.4e6, 9), up: w(2.4e5, 1.4e5, 11), disk: w(9e6, 8e6, 7), temp: w(54, 5, 40), ping: w(12, 4, 13) };
  }),
  agenda: (now: number): AgendaDTO => {
    const ev = (title: string, start: number, min: number, where = '') => ({ title, start, end: start + min * 60_000, allDay: false, where });
    const soon = Math.ceil(now / 900_000) * 900_000;
    return { set: true, error: false, events: [ev('Physics study group', soon + 45 * 60_000, 60, 'Library, room 2'), ev('Robotics build night', soon + 3 * 3600_000, 120, 'Workshop'), ev('Dentist', at(now, 1, 9, 30), 45, 'Main Street'), ev('Lunch with Sam', at(now, 1, 12, 30), 60), ev('Lab report due', at(now, 2, 17), 0), ev('Piano', at(now, 4, 16), 45), ev('Hackathon', at(now, 9, 9), 540, 'City Hall')] };
  },
  github: (now: number): GithubDTO => {
    const days = Array.from({ length: 365 }, (_, i) => ({ date: dayKey(daysAgo(new Date(now), 364 - i)), level: Math.min(4, Math.floor(rand(i) * (i % 7 > 4 ? 3 : 6.2) * (0.5 + 0.5 * Math.sin(i / 29)))) }));
    return { user: 'demo', error: false, total: 1284, days };
  },
  news: (now: number): NewsDTO => ({ feed: 'bbc', name: 'Demo News', error: false, items: ['Old tablets find a second life on desks', 'City opens a repair cafe in every library', 'Students build a weather balloon for under $100', 'A quiet week for the northern lights, then a loud one', 'Why the best to-do list is still the short one', 'New bridge opens two months early', 'The night train is coming back'].map((title, i) => ({ title, at: now - (i * 47 + 12) * 60_000 })) }),
  jobs: (now: number): JobDTO[] => [{ id: 'd1', label: 'npm test', state: 'running', startedAt: now - 48_000, endedAt: null }, { id: 'd2', label: 'render intro.mp4', state: 'ok', startedAt: now - 900_000, endedAt: now - 420_000 }, { id: 'd3', label: 'deploy site', state: 'failed', startedAt: now - 3_800_000, endedAt: now - 3_700_000 }],
  countdowns: (now: number): CountdownDTO[] => [{ id: 'a', label: 'Winter break', date: dayKey(daysAgo(new Date(now), -16)) }, { id: 'b', label: 'Hackathon', date: dayKey(daysAgo(new Date(now), -9)) }, { id: 'c', label: 'Graduation', date: dayKey(daysAgo(new Date(now), -164)) }],
  habits: (now: number): HabitDTO[] => ['Read 20 minutes', 'Practice piano', 'Workout'].map((label, k) => ({ id: `h${k}`, label, days: Array.from({ length: 60 }, (_, i) => i).filter(i => (i > 0 || k === 0) && rand(i * 3 + k * 71) > 0.28 + k * 0.12).map(i => dayKey(daysAgo(new Date(now), i))).sort() })),
  screenTime: { on: true, apps: [['VS Code', 142], ['Chrome', 96], ['Discord', 38], ['Spotify', 21], ['Notion', 17], ['Terminal', 12]].map(([name, min]) => ({ name: name as string, min: min as number })), hours: [0, 0, 0, 0, 0, 0, 0, 8, 22, 41, 52, 37, 14, 28, 49, 44, 31, 0, 0, 0, 0, 0, 0, 0], week: [210, 340, 295, 180, 402, 120, 326] } satisfies ScreenTimeDTO,
};
