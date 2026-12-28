import {
  DESK_DOCK_MAX, DESK_MAX_SESSIONS, DESK_SESSION_DONE_MS, DESK_SESSION_IDLE_MS, DESK_STALE_MS,
  type DeskAppDTO, type DeskDTO, type DeskSessionDTO, type DeskStatsDTO, type DeskUsageDTO, type HelperCatalog, type HelperReport,
  type MusicAddon, type MusicDTO, type MusicFixState, type MusicListsDTO,
} from '../shared';

export interface DeskState {
  /** A parsed report from the helper (pass it through parseHelperReport first). */
  report(r: HelperReport): void;
  /** A parsed catalog frame (pass it through parseHelperCatalog first). It never touches the saved dock choice. */
  catalog(c: HelperCatalog): void;
  /** The catalog held from the current helper (each app with its logo hash), or null when none is. */
  heldCatalog(): HelperCatalog | null;
  /** The helper socket opened (true) or closed (false). Closed means offline at once; an opened one waits for its first report. */
  connected(on: boolean): void;
  /**
   * `still` skips the music position run-on (below), for comparing two reads to see whether a frame changed anything.
   */
  dto(opts?: { still?: boolean }): DeskDTO;
  /** Whether the laptop is online and this app id is on the resolved dock. */
  hasApp(id: string): boolean;
  /** A parsed music frame (parseMusic first), or null when nothing is playing. */
  music(m: MusicDTO | null): void;
  /** A parsed lists frame (parseMusicLists first), or null when the source has no lists (Windows). */
  musicLists(l: MusicListsDTO | null): void;
  /** The Spicetify add-on's state, carried in the helper's music frame. 'connected' puts musicFix back to idle. */
  musicAddon(a: MusicAddon): void;
  /**
   * Where the Fix button's run stands; the desk routes drive it. While the add-on is connected anything but
   * 'running' reads idle: there is nothing left to fix.
   */
  musicFix(f: MusicFixState): void;
  /** The music held from the current helper, cover ids as sent (not checked against the art cache), or null when offline. */
  heldMusic(): MusicDTO | null;
  /** The lists held from the current helper, cover ids as sent, or null when offline or the source has none. */
  heldLists(): MusicListsDTO | null;
}

/**
 * The laptop's last report, in memory only. Pure: no timers; freshness and session expiry are worked out from
 * `now` on every read. Online means the socket is open, it has reported, and the last report is at most DESK_STALE_MS old.
 */
export function createDeskState(opts: {
  now: () => Date;
  /** The saved dock choice (the desk.apps setting), or null for the catalog's defaults; read on every dto(). */
  chosen?: () => string[] | null;
  /** The hash of the logo held for an app id, or null (the icon store); read on every dto(). */
  img?: (id: string) => string | null;
  /** Whether the server holds this cover (the music art cache); a cover it doesn't hold is shown as null. */
  artHeld?: (hash: string) => boolean;
}): DeskState {
  const artHeld = opts.artHeld ?? (() => false);
  const art = (h: string | null) => (h && artHeld(h) ? h : null);
  const chosen = opts.chosen ?? (() => null);
  const img = opts.img ?? (() => null);
  const withImg = (a: DeskAppDTO): DeskAppDTO => ({ ...a, img: img(a.id) });
  let isConnected = false;
  /** A report arrived on the current connection; a new connection must report before it counts as online. */
  let reportedHere = false;
  let lastSeen: number | null = null;
  let stats: DeskStatsDTO | null = null;
  let sessions: DeskSessionDTO[] = [];
  let usage: DeskUsageDTO | null = null;
  /** In memory only, cleared when the helper socket closes or a new one opens (that one sends its own). */
  let catalog: HelperCatalog | null = null;
  /** Music, in memory only and cleared with the catalog: dto() shows it only while online. */
  let music: MusicDTO | null = null;
  /** When the held music frame reached the server (our clock, so a skewed laptop clock can't shift the position). */
  let musicAt = 0;
  let lists: MusicListsDTO | null = null;
  let addon: MusicAddon = 'off';
  /** Reset with the rest when the helper socket closes or a new one opens (a run on it can't answer any more). */
  let fix: MusicFixState = 'idle';

  const online = (): boolean =>
    isConnected && reportedHere && lastSeen !== null && opts.now().getTime() - lastSeen <= DESK_STALE_MS;

  const liveSessions = (): DeskSessionDTO[] => {
    const now = opts.now().getTime();
    return sessions
      .map(s => ({ s, t: Date.parse(s.updatedAt) }))
      .filter(({ s, t }) => now - t <= (s.state === 'done' ? DESK_SESSION_DONE_MS : DESK_SESSION_IDLE_MS))
      .sort((a, b) => b.t - a.t)
      .slice(0, DESK_MAX_SESSIONS)
      .map(({ s }) => ({ ...s }));
  };

  /**
   * The chosen ids (or the catalog's defaults) matched against the catalog, in that order, at most 12. An id that
   * is chosen but not in the catalog is hidden, never removed from the choice. No catalog means no dock.
   */
  const dock = (): DeskAppDTO[] => {
    if (!catalog) return [];
    const byId = new Map(catalog.apps.map(a => [a.id, a]));
    const out: DeskAppDTO[] = [];
    const seen = new Set<string>();
    for (const id of chosen() ?? catalog.defaults) {
      if (out.length >= DESK_DOCK_MAX) break;
      const a = byId.get(id);
      if (a && !seen.has(id)) { seen.add(id); out.push(withImg(a)); }
    }
    return out;
  };

  /**
   * The held music as it stands now. The helper sends music only on a meaningful change, so while playing the
   * position runs on from when the frame arrived (never past the length; an unknown length isn't capped) and `at`
   * becomes now: every delivery (mount, reconnect, push) then carries the right position.
   */
  const musicNow = (m: MusicDTO, run: boolean): MusicDTO => {
    const out: MusicDTO = { ...m, track: { ...m.track }, can: { ...m.can } };
    if (run && m.playing) {
      const now = opts.now().getTime();
      const p = m.positionMs + Math.max(0, now - musicAt);
      out.positionMs = m.track.durationMs > 0 ? Math.min(m.track.durationMs, p) : p;
      out.at = new Date(now).toISOString();
    }
    return out;
  };

  const copyUsage = (u: DeskUsageDTO | null): DeskUsageDTO | null => u && {
    fiveHour: u.fiveHour && { ...u.fiveHour }, sevenDay: u.sevenDay && { ...u.sevenDay }, at: u.at,
  };

  return {
    report(r) {
      isConnected = true;
      reportedHere = true;
      const now = opts.now().getTime();
      lastSeen = now;
      stats = { ...r.stats };
      // A laptop clock ahead of ours must not keep a session alive longer: future times count as now.
      sessions = r.sessions.map(s => (Date.parse(s.updatedAt) > now ? { ...s, updatedAt: new Date(now).toISOString() } : { ...s }));
      // A restarted helper reports null until the next Claude Code reply: keep the last usage, so "as of" still shows.
      if (r.usage !== null) {
        usage = copyUsage(r.usage)!;
        // A laptop clock ahead of ours must not make old usage look fresh: a future `at` counts as now.
        if (Date.parse(usage.at) > now) usage.at = new Date(now).toISOString();
      }
    },
    catalog(c) {
      catalog = { apps: c.apps.map(a => ({ ...a })), defaults: [...c.defaults] };
    },
    heldCatalog() {
      return catalog && { apps: catalog.apps.map(withImg), defaults: [...catalog.defaults] };
    },
    connected(on) {
      isConnected = on;
      reportedHere = false;
      catalog = null;
      music = null;
      lists = null;
      addon = 'off';
      fix = 'idle';
    },
    dto(o) {
      return {
        laptop: { online: online(), lastSeenAt: lastSeen === null ? null : new Date(lastSeen).toISOString() },
        stats: stats && { ...stats },
        sessions: liveSessions(),
        apps: dock(),
        usage: copyUsage(usage),
        music: online() && music ? (m => ({ ...m, track: { ...m.track, art: art(m.track.art) } }))(musicNow(music, !o?.still)) : null,
        musicAddon: online() ? addon : 'off',
        musicFix: online() ? fix : 'idle',
      };
    },
    hasApp(id) {
      return online() && dock().some(a => a.id === id);
    },
    music(m) {
      music = m && { ...m, track: { ...m.track }, can: { ...m.can } };
      musicAt = opts.now().getTime();
    },
    musicLists(l) {
      lists = l && { queue: l.queue.map(t => ({ ...t })), playlists: l.playlists.map(p => ({ ...p })), recent: [] };
    },
    musicAddon(a) {
      addon = a;
      if (a === 'connected') fix = 'idle';
    },
    musicFix(f) {
      fix = addon === 'connected' && f !== 'running' ? 'idle' : f;
    },
    heldMusic() {
      return online() && music ? musicNow(music, true) : null;
    },
    heldLists() {
      return online() && lists ? { queue: lists.queue.map(t => ({ ...t })), playlists: lists.playlists.map(p => ({ ...p })), recent: [] } : null;
    },
  };
}
