import type {
  AppSettingsDTO, DeskAppsDTO, DeskDTO, DeskLayoutDTO, DeskLayoutReplyDTO, LyricsDTO, MeDTO, MusicCommand, MusicListsDTO, PairDTO, PairedDTO, TodoDTO, WeatherDTO,
} from '@shared';

/** A refused request. `body` is the parsed reply (a layout 409 carries the newer layout there). */
export class ApiError extends Error {
  constructor(public status: number, message: string, public body: unknown = null) { super(message); this.name = 'ApiError'; }
}

const unpaired = new Set<() => void>();
/** Called when the PC no longer knows this screen. Returns an unsubscribe. */
export function onUnpaired(cb: () => void): () => void { unpaired.add(cb); return () => { unpaired.delete(cb); }; }

async function call<T>(path: string, method = 'GET', body?: unknown, keepalive = false): Promise<T> {
  const res = await fetch(path, {
    method, credentials: 'same-origin', keepalive,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  let data: unknown = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.ok) return data as T;
  if (res.status === 401) for (const cb of [...unpaired]) cb();
  const msg = (data as { error?: unknown } | null)?.error;
  throw new ApiError(res.status, typeof msg === 'string' ? msg : `Request failed (${res.status})`, data);
}

const id = encodeURIComponent;

export const api = {
  me: () => call<MeDTO>('/api/me'),
  pair: (code: string, name: string) => call<{ ok: true }>('/api/pair', 'POST', { code, name }),
  pairCode: () => call<PairDTO>('/api/screens/code'),
  screens: () => call<PairedDTO[]>('/api/screens/list'),
  removeScreen: (screen: string) => call<PairedDTO[]>(`/api/screens/${id(screen)}`, 'DELETE'),
  settings: () => call<AppSettingsDTO>('/api/settings'),
  setSettings: (s: AppSettingsDTO) => call<AppSettingsDTO>('/api/settings', 'PUT', s),
  weather: () => call<{ weather: WeatherDTO | null }>('/api/weather'),
  todos: () => call<TodoDTO[]>('/api/todos'),
  putTodos: (todos: TodoDTO[]) => call<TodoDTO[]>('/api/todos', 'PUT', { todos }),
  desk: () => call<DeskDTO>('/api/desk'),
  deskLaunch: (app: string) => call<{ ok: true }>('/api/desk/launch', 'POST', { app }),
  deskApps: () => call<DeskAppsDTO>('/api/desk/apps'),
  putDeskApps: (chosen: string[] | null) => call<DeskAppsDTO>('/api/desk/apps', 'PUT', { chosen }),
  deskLayout: (device: string) => call<DeskLayoutReplyDTO>(`/api/desk/layout/${id(device)}`),
  putDeskLayout: (device: string, layout: DeskLayoutDTO, version: number, o: { keepalive?: boolean } = {}) =>
    call<{ version: number }>(`/api/desk/layout/${id(device)}`, 'PUT', { layout, version }, o.keepalive),
  sendMusic: (c: MusicCommand) => call<{ ok: boolean }>('/api/desk/music', 'POST', c),
  fixMusicAddon: () => call<{ ok: boolean }>('/api/desk/music/fix', 'POST', {}),
  getMusicLists: () => call<MusicListsDTO>('/api/desk/music/lists'),
  getLyrics: () => call<LyricsDTO>('/api/desk/lyrics'),
};
