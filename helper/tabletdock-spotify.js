// TabletDock add-on for Spicetify. Plain JavaScript, no build: Spicetify loads it inside the
// Spotify app. It talks only to the Desk helper on this PC, at ws://127.0.0.1:8918/spicetify, and sends:
//   { type: 'hello', token }            first, always
//   { type: 'state', state }            what is playing (every second, and on each change); state null when nothing is
//   { type: 'lists', queue, playlists } the next 30 in the queue and up to 100 playlists, when they change
//   { type: 'art', hash, b64 }          a cover as a 300 px JPEG of at most 46 KB; hash is its SHA-1, first 12 hex
//   { type: 'done', requestId, ok }     the answer to each { type: 'cmd', requestId, command } from the helper
//   { type: 'diag', apis, ... }         once per connection: which list APIs exist (names and types only, no user data)
// It reconnects every 5 s while the helper is away. Install it with `npm run desk:spicetify` (that fills the token in).
//
// Spicetify names used: Player.play/pause/next/back/seek/setShuffle/setRepeat/playUri/isPlaying/getProgress/
// getDuration/getShuffle/getRepeat/data/addEventListener, Queue.nextTracks and CosmosAsync.get on the rootlist are
// documented. Live (Spotify 1.2.x) neither list came back, so each list now tries a chain of sources:
// queue: Queue.nextTracks, Platform.PlayerAPI.getQueue(), PlayerAPI._queue; playlists: Platform.RootlistAPI
// .getContents(), Platform.LibraryAPI.getContents(), the CosmosAsync rootlist. All but the documented ones, and
// Platform.ConnectAPI's active device, are read defensively. can.lists and can.playUri are true when either list works.

(function tabletDock() {
  const TOKEN = '__TABLETDOCK_TOKEN__';
  const HELPER_URL = 'ws://127.0.0.1:8918/spicetify';
  const RETRY_MS = 5000;
  const STATE_EVERY_MS = 1000;
  const LISTS_EVERY_MS = 30000;
  const READY_POLL_MS = 300;
  const QUEUE_MAX = 30;
  const PLAYLISTS_MAX = 100;
  const TEXT_MAX = 200;
  const ART_PX = 300;
  const ART_MAX_BYTES = 46 * 1024;
  const ART_GAP_MS = 250;
  /** State and lists frames stay well under the helper's 64 KB cap; a lists frame is trimmed to fit. */
  const FRAME_MAX = 60 * 1024;
  /** The helper's own cap. An art frame (a cover of at most 46 KB is about 63 KB of base64) is checked against it. */
  const HELPER_FRAME_MAX = 64 * 1024;
  const ITEM_URI = /^spotify:(?:track|episode):[A-Za-z0-9]{22}$/;
  const PLAYLIST_URI = /^spotify:(?:(?:playlist|album|artist|show):[A-Za-z0-9]{22}|user:[A-Za-z0-9._-]{1,64}:collection)$/;
  const REPEAT_NAMES = ['off', 'all', 'one'];
  const REPEAT_CODES = { off: 0, all: 1, one: 2 };

  let socket = null;
  let retryTimer = null;
  /** True when the queue or the playlists could be read: can.lists and can.playUri. */
  let listsOk = false;
  /** The diag frame goes once per connection, after the first lists read. */
  let diagSent = false;
  let lastListsKey = '';
  /** The uris in the last lists frame sent: playUri plays these, and the tracks below. */
  let listedUris = new Set();
  /**
   * The last SEEN_MAX track uris this add-on reported as the current track (so a Recently played row can play),
   * oldest first. Kept for as long as Spotify runs.
   */
  const SEEN_MAX = 50;
  const seenUris = new Set();
  function noteSeen(uri) {
    if (typeof uri !== 'string' || !ITEM_URI.test(uri)) return;
    seenUris.delete(uri);
    seenUris.add(uri);
    while (seenUris.size > SEEN_MAX) seenUris.delete(seenUris.values().next().value);
  }
  /** Cover image url to its hash (null while it is being made or when it failed). */
  const artHashes = new Map();
  /** Hashes sent on this connection, and the covers waiting to be sent. */
  let artSent = new Set();
  /** Covers whose frame couldn't be sent on this connection: not made again until the next connect. */
  let artFailed = new Set();
  const artQueue = [];
  let artBusy = false;
  let listsAgain = false;

  const S = () => window.Spicetify;
  const text = v => (typeof v === 'string' ? v.trim().slice(0, TEXT_MAX) : '');
  const ms = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
  };
  const kindOf = uri => (uri.startsWith('spotify:track:') ? 'track' : uri.startsWith('spotify:episode:') ? 'episode' : 'other');
  const bytesOf = s => new TextEncoder().encode(s).length;

  const isOpen = () => !!socket && socket.readyState === WebSocket.OPEN;

  function send(frame, max = FRAME_MAX) {
    if (!isOpen()) return false;
    const s = JSON.stringify(frame);
    if (bytesOf(s) > max) return false;
    try { socket.send(s); return true; } catch { return false; }
  }

  // ---------------------------------------------------------------- covers

  /** A usable https cover url from Spotify's image field ("spotify:image:<id>" or a url), or null. */
  function imageUrl(raw) {
    if (typeof raw !== 'string') return null;
    if (raw.startsWith('spotify:image:')) return `https://i.scdn.co/image/${raw.slice('spotify:image:'.length)}`;
    if (raw.startsWith('https://')) return raw;
    return null;
  }

  /**
   * The cover's hash when it has been made, else null (and it is queued to be made). Covers are made only while the
   * helper is connected, and a cover whose frame failed to send isn't made again until the next connect, so the
   * add-on never keeps downloading and encoding covers nobody receives.
   */
  function artFor(url, first = false) {
    if (!url) return null;
    if (!isOpen()) return artHashes.get(url) ?? null;
    if (artHashes.has(url)) {
      const h = artHashes.get(url);
      if (h && !artSent.has(h) && !artFailed.has(url)) queueArt(url, first);
      // Still waiting in the line: move it to the front. One that failed (null, not waiting) is left alone.
      else if (h === null && first && artQueue.includes(url)) queueArt(url, true);
      return h;
    }
    artHashes.set(url, null);
    queueArt(url, first);
    return null;
  }

  /**
   * Drops the waiting covers and forgets every url still without a hash (waiting or being made), so artFor queues
   * them again after the next connect. Called when the socket closes and when nextArt finds it closed.
   */
  function forgetUnmade() {
    artQueue.length = 0;
    for (const [url, hash] of artHashes) if (hash === null) artHashes.delete(url);
  }

  /** first: the playing song's cover, made before any queue or playlist cover still waiting. */
  function queueArt(url, first = false) {
    const at = artQueue.indexOf(url);
    if (first) {
      if (at > 0) artQueue.splice(at, 1);
      if (at !== 0) artQueue.unshift(url);
    } else if (at === -1) artQueue.push(url);
    if (!artBusy) setTimeout(nextArt, 0);
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image failed'));
      img.src = url;
    });
  }

  const toBlob = (canvas, quality) => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));

  async function makeArt(url) {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = ART_PX;
    canvas.height = ART_PX;
    canvas.getContext('2d').drawImage(img, 0, 0, ART_PX, ART_PX);
    for (const quality of [0.85, 0.7, 0.55, 0.4]) {
      const blob = await toBlob(canvas, quality);
      if (!blob || blob.size > ART_MAX_BYTES) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
      const hash = Array.from(digest.slice(0, 6), b => b.toString(16).padStart(2, '0')).join('');
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const b64 = btoa(bin);
      if (bytesOf(JSON.stringify({ type: 'art', hash, b64 })) > HELPER_FRAME_MAX) continue;
      return { hash, b64 };
    }
    return null;
  }

  /** Makes and sends one cover at a time, ART_GAP_MS apart. A new hash re-sends state and lists, so they point at it. */
  async function nextArt() {
    if (artBusy) return;
    if (!isOpen()) { forgetUnmade(); return; }
    const url = artQueue.shift();
    if (!url) return;
    artBusy = true;
    try {
      const made = await makeArt(url);
      if (made) {
        const isNew = artHashes.get(url) !== made.hash;
        artHashes.set(url, made.hash);
        if (send({ type: 'art', hash: made.hash, b64: made.b64 }, HELPER_FRAME_MAX)) artSent.add(made.hash);
        else artFailed.add(url);
        if (isNew) { sendState(); listsAgain = true; }
      } else if (!isOpen()) {
        artHashes.delete(url); // the socket closed meanwhile: try again after the next connect
      }
    } catch {
      // A cover that can't be read (a tainted canvas, no network) stays null while connected, so it isn't retried in a
      // loop; if the socket closed meanwhile, it is forgotten and tried again after the next connect.
      if (!isOpen() && artHashes.get(url) === null) artHashes.delete(url);
    }
    setTimeout(() => {
      artBusy = false;
      if (artQueue.length) nextArt();
      else if (listsAgain) { listsAgain = false; sendLists(); }
    }, ART_GAP_MS);
  }

  // ---------------------------------------------------------------- state

  /** The Connect device's name when music plays on another device (a phone), else null. Undocumented: read defensively. */
  function activeDevice() {
    try {
      const d = S().Platform.ConnectAPI.state.activeDevice;
      if (d && d.isLocal === false && typeof d.name === 'string') return text(d.name) || null;
    } catch {
      // No ConnectAPI on this Spotify version.
    }
    return null;
  }

  function buildState() {
    const P = S().Player;
    const item = P.data && P.data.item;
    if (!item || typeof item.uri !== 'string') return null;
    const md = item.metadata || {};
    return {
      title: text(md.title || item.name), artist: text(md.artist_name), album: text(md.album_title),
      durationMs: ms(P.getDuration()), uri: item.uri, kind: kindOf(item.uri),
      playing: !!P.isPlaying(), positionMs: ms(P.getProgress()), shuffle: !!P.getShuffle(),
      repeat: REPEAT_NAMES[P.getRepeat()] || 'off', device: activeDevice(),
      // image_url first, as in queueTrack: the playing song then reuses the cover made for its Up next row (and
      // image_url is the 300 px one, the size covers are scaled to anyway).
      art: artFor(imageUrl(md.image_url || md.image_large_url || md.image_small_url), true),
      can: { play: true, next: true, prev: true, seek: true, shuffle: true, repeat: true, lists: listsOk, playUri: listsOk },
    };
  }

  function sendState() {
    if (!isOpen()) return;
    let state = null;
    try { state = buildState(); } catch { state = null; }
    if (state) noteSeen(state.uri);
    send({ type: 'state', state });
  }

  // ---------------------------------------------------------------- lists
  //
  // Spotify moves these APIs between versions, so each list has a chain of sources, tried in order. Each source's rows
  // are shaped right away; a source wins only when its shaped list is non-empty. If every source that answered gave
  // nothing usable, the list is empty (it still works). A source that is missing, throws or takes over 5 s is skipped.
  // The queue and the playlists are separate: one failing never blanks the other. One lists run at a time.

  /** A source that hasn't answered by then is skipped (error name 'timeout'). */
  let stepTimeoutMs = 5000;
  const freshDiagLists = () => ({ queue: { step: null, errors: {} }, playlists: { step: null, errors: {} }, queueKeys: null, playlistKeys: null });
  /** What the last lists run learnt, for the diag frame: which step worked, and error names (never messages or data). */
  let diagLists = freshDiagLists();
  let listsBusy = false;
  let listsRerun = false;

  const errName = e => (e && typeof e.name === 'string' ? e.name.slice(0, 40) : typeof e);
  /**
   * A name that looks like code (camelCase or snake_case, at most 32 characters), never one that could be user data
   * used as a key: a 22-character Spotify id, a hex id, a run of 4 or more digits, or a ':' (uris).
   */
  const codeName = k => /^[A-Za-z_$][A-Za-z0-9_$]{0,31}$/.test(k) && !/^[A-Za-z0-9]{22}$/.test(k)
    && !/^[0-9a-f]{12,}$/i.test(k) && !/\d{4,}/.test(k);
  /** Own key names that look like code. Used only for API objects and list rows, never for state or data maps. */
  function keysOf(o) {
    try {
      if (!o || (typeof o !== 'object' && typeof o !== 'function')) return null;
      return Object.keys(o).filter(codeName).slice(0, 60);
    } catch {
      return null;
    }
  }
  function methodsOf(o) {
    try {
      const proto = o && Object.getPrototypeOf(o);
      if (!proto || proto === Object.prototype) return null;
      return Object.getOwnPropertyNames(proto).filter(k => k !== 'constructor' && codeName(k)).slice(0, 60);
    } catch {
      return null;
    }
  }

  function withTimeout(promise, limitMs = stepTimeoutMs) {
    let timer = null;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error('timeout');
        e.name = 'timeout';
        reject(e);
      }, limitMs);
    });
    return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
  }

  /**
   * Runs a chain of [name, async () => raw rows | null], shaping each answer with shape(rows). The first step whose
   * shaped list is non-empty wins. Returns { rows (shaped; [] when steps answered but none had usable rows, null when
   * none answered), raw (that step's raw rows), step, errors }.
   */
  async function firstRows(chain, shape) {
    const errors = {};
    let empty = null;
    for (const [name, get] of chain) {
      let raw = null;
      try { raw = await withTimeout(get()); } catch (e) { errors[name] = errName(e); continue; }
      if (!Array.isArray(raw)) { errors[name] = 'missing'; continue; }
      let rows;
      try { rows = shape(raw); } catch (e) { errors[name] = errName(e); continue; }
      if (rows.length) return { rows, raw, step: name, errors };
      errors[name] = raw.length ? 'unusable' : 'empty';
      if (empty === null) empty = name;
    }
    return { rows: empty === null ? null : [], raw: null, step: empty, errors };
  }

  const firstUrl = (list) => {
    if (!Array.isArray(list)) return null;
    for (const i of list) {
      if (typeof i === 'string') return i;
      if (i && typeof i.url === 'string') return i.url;
    }
    return null;
  };

  /** One queue item in any known shape (ProvidedTrack, { contextTrack }, a web API track) as a raw track, or null. */
  function queueTrack(item) {
    const t = item && (item.contextTrack || item.track || item);
    if (!t || typeof t.uri !== 'string' || !ITEM_URI.test(t.uri)) return null; // also skips delimiter rows
    const md = t.metadata || {};
    const artists = Array.isArray(t.artists) ? t.artists : [];
    const album = t.album || {};
    return {
      title: text(md.title || t.name), artist: text(md.artist_name || (artists[0] && artists[0].name)),
      album: text(md.album_title || album.name),
      durationMs: ms(md.duration || (t.duration && t.duration.milliseconds) || t.duration_ms || t.duration),
      uri: t.uri, kind: kindOf(t.uri),
      art: artFor(imageUrl(md.image_url || md.image_large_url || firstUrl(t.images) || firstUrl(album.images))),
    };
  }

  function shapeQueue(rows) {
    const out = [];
    for (const item of rows) {
      if (out.length >= QUEUE_MAX) break;
      const t = queueTrack(item);
      if (t) out.push(t);
    }
    return out;
  }

  /** The queue's raw items from an object holding them as nextTracks, or as queued (user-added) then nextUp. */
  function queueItems(q) {
    if (!q || typeof q !== 'object') return null;
    if (Array.isArray(q.nextTracks)) return q.nextTracks;
    const queued = Array.isArray(q.queued) ? q.queued : [];
    const nextUp = Array.isArray(q.nextUp) ? q.nextUp : [];
    return Array.isArray(q.queued) || Array.isArray(q.nextUp) ? queued.concat(nextUp) : null;
  }

  async function queueRows() {
    const s = S();
    const api = s.Platform && s.Platform.PlayerAPI;
    const res = await firstRows([
      ['Queue.nextTracks', () => (s.Queue && Array.isArray(s.Queue.nextTracks) ? s.Queue.nextTracks : null)],
      ['PlayerAPI.getQueue', async () => (api && typeof api.getQueue === 'function' ? queueItems(await api.getQueue()) : null)],
      ['PlayerAPI._queue', () => {
        const q = api && api._queue;
        return q ? queueItems(q._queueState || q.queueState || q._state || q) : null;
      }],
    ], shapeQueue);
    diagLists.queue = { step: res.step, errors: res.errors };
    const first = res.raw && res.raw.find(Boolean);
    if (first) {
      const inner = first.contextTrack || first.track;
      diagLists.queueKeys = { item: keysOf(first), track: keysOf(inner), metadata: keysOf((inner || first).metadata) };
    }
    return res.rows;
  }

  /** Playlists from any known row shape, folders flattened (items or rows). Anything odd is skipped. */
  function playlistsFrom(rows) {
    const out = [];
    const walk = (list) => {
      for (const r of list) {
        if (out.length >= PLAYLISTS_MAX) return;
        if (!r || typeof r !== 'object') continue;
        const children = Array.isArray(r.items) ? r.items : Array.isArray(r.rows) ? r.rows : null;
        if (r.type === 'folder' && children) { walk(children); continue; }
        const isPlaylist = r.type === 'playlist' || (r.type === undefined && typeof r.uri === 'string' && r.uri.startsWith('spotify:playlist:'));
        if (!isPlaylist || typeof r.uri !== 'string' || !PLAYLIST_URI.test(r.uri)) continue;
        const image = typeof r.picture === 'string' ? r.picture : typeof r.image === 'string' ? r.image : firstUrl(r.images);
        const count = [r.totalLength, r.tracksCount, r.totalCount, r.length].find(n => Number.isInteger(n) && n >= 0);
        out.push({ uri: r.uri, name: text(r.name), count: count === undefined ? null : count, art: artFor(imageUrl(image)) });
      }
    };
    walk(rows);
    return out;
  }

  const rowsOf = res => (res && Array.isArray(res.items) ? res.items : res && Array.isArray(res.rows) ? res.rows : null);

  async function playlistRows() {
    const s = S();
    const p = s.Platform || {};
    const res = await firstRows([
      ['RootlistAPI.getContents', async () => (p.RootlistAPI && typeof p.RootlistAPI.getContents === 'function'
        ? rowsOf(await p.RootlistAPI.getContents()) : null)],
      ['LibraryAPI.getContents', async () => (p.LibraryAPI && typeof p.LibraryAPI.getContents === 'function'
        ? rowsOf(await p.LibraryAPI.getContents({ filters: ['Playlists'], limit: PLAYLISTS_MAX })) : null)],
      ['CosmosAsync rootlist', async () => (s.CosmosAsync && typeof s.CosmosAsync.get === 'function'
        ? rowsOf(await s.CosmosAsync.get('sp://core-playlist/v1/rootlist')) : null)],
    ], playlistsFrom);
    diagLists.playlists = { step: res.step, errors: res.errors };
    const first = res.raw && res.raw.find(Boolean);
    if (first) diagLists.playlistKeys = keysOf(first);
    return res.rows;
  }

  /**
   * Names and types only: which APIs exist on this Spotify, and how the lists were read. Never titles, names, uris
   * or ids. The PlayerAPI instance and ConnectAPI.state can hold user data under their keys, so only the PlayerAPI's
   * prototype method names and a few booleans are sent for them.
   */
  function buildDiag() {
    const s = S() || {};
    const p = s.Platform || {};
    const api = o => ({ type: typeof o, keys: keysOf(o), methods: methodsOf(o) });
    const player = p.PlayerAPI;
    const connect = p.ConnectAPI;
    let connectState = 'none';
    try { connectState = typeof (connect && connect.state); } catch { connectState = 'throws'; }
    let activeDevice = 'none';
    try { activeDevice = typeof (connect && connect.state && connect.state.activeDevice); } catch { activeDevice = 'throws'; }
    return {
      type: 'diag',
      apis: {
        Queue: api(s.Queue), nextTracksIsArray: !!(s.Queue && Array.isArray(s.Queue.nextTracks)),
        PlayerAPI: { type: typeof player, methods: methodsOf(player), hasQueueField: !!(player && player._queue) },
        getQueue: typeof (player && player.getQueue),
        RootlistAPI: api(p.RootlistAPI), rootlistGetContents: typeof (p.RootlistAPI && p.RootlistAPI.getContents),
        LibraryAPI: api(p.LibraryAPI), libraryGetContents: typeof (p.LibraryAPI && p.LibraryAPI.getContents),
        ConnectAPI: { type: typeof connect, methods: methodsOf(connect), state: connectState, activeDevice },
        CosmosAsync: api(s.CosmosAsync),
        Platform: keysOf(p),
      },
      queue: diagLists.queue, playlists: diagLists.playlists,
      queueItemKeys: diagLists.queueKeys, playlistItemKeys: diagLists.playlistKeys,
    };
  }

  function sendDiag() {
    // Live check 2: a diag sent before Spotify filled Spicetify.Platform read every API as undefined. Wait for it.
    const p = S() && S().Platform;
    if (!p || typeof p !== 'object' || Object.keys(p).length === 0) return;
    let frame;
    try { frame = buildDiag(); } catch { diagSent = true; return; } // a throwing getter only costs the diag
    if (bytesOf(JSON.stringify(frame)) > FRAME_MAX) { diagSent = true; return; } // too big: never retried
    diagSent = send(frame);
  }

  /** Reads both lists (one run at a time; a call during a run asks for one more run after it) and sends them on change. */
  async function sendLists() {
    if (!isOpen()) return; // no queue, rootlist or cover work while the helper is away
    if (listsBusy) { listsRerun = true; return; }
    listsBusy = true;
    try {
      let queue = null;
      let playlists = null;
      try { queue = await queueRows(); } catch { queue = null; }
      try { playlists = await playlistRows(); } catch { playlists = null; }
      const ok = queue !== null || playlists !== null;
      if (ok !== listsOk) { listsOk = ok; sendState(); }
      if (!diagSent) sendDiag();
      const frame = { type: 'lists', queue: queue || [], playlists: playlists || [] };
      while (bytesOf(JSON.stringify(frame)) > FRAME_MAX && (frame.playlists.length || frame.queue.length)) {
        if (frame.playlists.length) frame.playlists.pop(); else frame.queue.pop();
      }
      const key = JSON.stringify(frame);
      if (key !== lastListsKey && send(frame)) {
        lastListsKey = key;
        listedUris = new Set([...frame.queue.map(t => t.uri), ...frame.playlists.map(p => p.uri)]);
        listedCounts = new Map(frame.playlists.map(p => [p.uri, p.count]));
      }
    } finally {
      listsBusy = false;
    }
    if (listsRerun) { listsRerun = false; sendLists(); }
  }

  // ---------------------------------------------------------------- playing a playlist

  // Live check 2: Player.playUri(playlistUri) answered but left Spotify's player empty. playUri is
  // PlayerAPI.play({ uri }, {}, {}) (the Spicetify docs: context and options default to {}), so the two earlier
  // variants are that same call. A playlist now goes through PLAY_STEPS in turn; after each step the
  // player must show a song from that playlist within PLAY_CHECK_MS, else the next step runs. When none works the
  // song that was playing before comes back (at its place, paused if it was paused) and the answer is false: the
  // player is never left empty. Each step's result (names only) goes out in a diag frame for the live check.
  let PLAY_CHECK_MS = 2500;
  let PLAY_POLL_MS = 250;
  /** A play call or a first-track read that hangs longer counts as failed (with the checks and the restore: about 27 s at worst). */
  const PLAY_CALL_MS = 2000;
  const FIRST_READ_MS = 1500;
  const PLAY_STEPS = ['contextUrl', 'contextSkipTo', 'firstTrack'];
  /** Playlist uri to its track count, from the last lists frame sent. */
  let listedCounts = new Map();
  /** Every playlist play's step results this connection, newest last (at most 10), for the diag frame. */
  let playLog = [];
  const sleep = msValue => new Promise(r => setTimeout(r, msValue));
  /** True while a playlist play runs: another playUri is refused rather than queued behind it. */
  let playBusy = false;

  function contextOf(data) {
    if (!data) return null;
    if (data.context && typeof data.context.uri === 'string') return data.context.uri;
    return typeof data.context_uri === 'string' ? data.context_uri : null;
  }
  function itemUri(data) {
    const item = data && data.item;
    return item && typeof item.uri === 'string' && ITEM_URI.test(item.uri) ? item.uri : null;
  }

  /** The playlist's first track uri, read defensively (undocumented APIs); null when it can't be read. */
  async function firstTrackOf(uri) {
    if (!uri.startsWith('spotify:playlist:')) return null; // the steps after contextUrl need a playlist's rows
    const s = S();
    const p = s.Platform || {};
    const pick = res => {
      const rows = rowsOf(res) || [];
      for (const r of rows) {
        const u = r && (typeof r.uri === 'string' ? r.uri : typeof r.link === 'string' ? r.link : null);
        if (u && ITEM_URI.test(u)) return u;
      }
      return null;
    };
    try {
      if (p.PlaylistAPI && typeof p.PlaylistAPI.getContents === 'function') {
        const u = pick(await withTimeout(p.PlaylistAPI.getContents(uri, { limit: 5 }), FIRST_READ_MS));
        if (u) return u;
      }
    } catch { /* next source */ }
    try {
      if (s.CosmosAsync && typeof s.CosmosAsync.get === 'function') {
        return pick(await withTimeout(s.CosmosAsync.get(`sp://core-playlist/v1/playlist/${uri}/rows`), FIRST_READ_MS));
      }
    } catch { /* none */ }
    return null;
  }

  /** Waits up to PLAY_CHECK_MS for the player to show `want` (a context uri, or a track uri when `track`). */
  async function waitFor(want, track) {
    const until = Date.now() + PLAY_CHECK_MS;
    for (;;) {
      await sleep(PLAY_POLL_MS);
      const data = S().Player.data;
      const now = itemUri(data);
      if (now && (track ? now === want : contextOf(data) === want)) return 'playing';
      if (Date.now() >= until) return now ? 'other' : 'empty';
    }
  }

  async function runStep(step, uri, first) {
    const api = S().Platform && S().Platform.PlayerAPI;
    const ctx = { uri, url: `context://${uri}` };
    if (step === 'firstTrack') {
      if (!first) return 'noTrack';
      await withTimeout(S().Player.playUri(first), PLAY_CALL_MS);
      return waitFor(first, true);
    }
    if (!api || typeof api.play !== 'function') return 'noApi';
    if (step === 'contextUrl') await withTimeout(api.play(ctx, {}, {}), PLAY_CALL_MS);
    else {
      if (!first) return 'noTrack';
      await withTimeout(api.play(ctx, {}, { skipTo: { uri: first, index: 0 } }), PLAY_CALL_MS);
    }
    return waitFor(uri, false);
  }

  /** Puts back the song that was playing before a failed playlist play. */
  async function restore(prev) {
    if (!prev) return 'nothingBefore';
    const P = S().Player;
    // Spotify ignored every step and the old song still plays in its own context: leave it alone.
    if (itemUri(P.data) === prev.uri && contextOf(P.data) === prev.context) return 'untouched';
    await withTimeout(P.playUri(prev.uri), PLAY_CALL_MS);
    if ((await waitFor(prev.uri, true)) !== 'playing') return 'notRestored';
    if (!prev.playing) await withTimeout(P.pause(), PLAY_CALL_MS);
    if (prev.positionMs > 0) await withTimeout(P.seek(prev.positionMs), PLAY_CALL_MS);
    return 'restored';
  }

  async function playPlaylist(uri) {
    if (listedCounts.get(uri) === 0) return false; // an empty playlist: the player is never touched
    playBusy = true;
    try { return await playChain(uri); } finally { playBusy = false; }
  }

  async function playChain(uri) {
    const P = S().Player;
    const before = itemUri(P.data);
    const prev = before ? { uri: before, context: contextOf(P.data), positionMs: ms(P.getProgress()), playing: !!P.isPlaying() } : null;
    const results = {};
    let first = null;
    let firstRead = false;
    let ok = false;
    for (const step of PLAY_STEPS) {
      if (step !== 'contextUrl' && !firstRead) { firstRead = true; first = await firstTrackOf(uri); }
      let r;
      try { r = await runStep(step, uri, first); } catch (e) { r = `threw:${errName(e)}`; }
      results[step] = r;
      if (r === 'playing') { ok = true; break; }
    }
    if (!ok) {
      try { results.restore = await restore(prev); } catch (e) { results.restore = `threw:${errName(e)}`; }
    }
    playLog = [...playLog, results].slice(-10);
    send({ type: 'diag', play: playLog });
    return ok;
  }

  // ---------------------------------------------------------------- commands

  async function runCommand(c) {
    const P = S().Player;
    if (!c || typeof c !== 'object') return false;
    switch (c.cmd) {
      case 'play': await P.play(); return true;
      case 'pause': await P.pause(); return true;
      case 'next': await P.next(); return true;
      case 'previous': await P.back(); return true;
      case 'seek':
        if (typeof c.ms !== 'number' || !Number.isFinite(c.ms) || c.ms < 0) return false;
        await P.seek(Math.round(c.ms));
        return true;
      case 'shuffle':
        if (typeof c.on !== 'boolean') return false;
        await P.setShuffle(c.on);
        return true;
      case 'repeat':
        if (!(c.mode in REPEAT_CODES)) return false;
        await P.setRepeat(REPEAT_CODES[c.mode]);
        return true;
      case 'playUri':
        if (typeof c.uri !== 'string' || !(listedUris.has(c.uri) || seenUris.has(c.uri))) return false;
        // Anything but a single track or episode (a playlist, Liked Songs, an album) is a context: the checked chain.
        if (playBusy) return false;
        if (!ITEM_URI.test(c.uri)) return playPlaylist(c.uri);
        await P.playUri(c.uri);
        return true;
      default:
        return false;
    }
  }

  async function onMessage(event) {
    let v;
    try { v = JSON.parse(event.data); } catch { return; }
    if (v && v.type === 'seen') {
      // Songs from the helper's own earlier reports (it forwards them after Spotify's restart, so Recently played
      // rows can play again): a good track or episode uri each, at most SEEN_MAX.
      if (Array.isArray(v.uris)) for (const u of v.uris.slice(0, SEEN_MAX)) noteSeen(u);
      return;
    }
    if (!v || v.type !== 'cmd') return;
    let ok = false;
    try { ok = await runCommand(v.command); } catch { ok = false; }
    send({ type: 'done', requestId: v.requestId, ok });
    setTimeout(sendState, 300);
    if (ok && (v.command.cmd === 'next' || v.command.cmd === 'previous' || v.command.cmd === 'playUri')) setTimeout(sendLists, 1000);
  }

  // ---------------------------------------------------------------- the connection

  function retry() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, RETRY_MS);
  }

  function connect() {
    let ws;
    try { ws = new WebSocket(HELPER_URL); } catch { retry(); return; }
    ws.onopen = () => {
      socket = ws;
      artSent = new Set();
      artFailed = new Set();
      lastListsKey = '';
      diagSent = false;
      diagLists = freshDiagLists();
      playLog = [];
      send({ type: 'hello', token: TOKEN });
      sendState();
      sendLists();
    };
    ws.onmessage = onMessage;
    ws.onerror = () => { /* the close event follows */ };
    ws.onclose = () => {
      if (socket === ws) { socket = null; forgetUnmade(); }
      retry();
    };
  }

  function start() {
    const P = S().Player;
    P.addEventListener('songchange', () => { sendState(); setTimeout(sendLists, 500); });
    P.addEventListener('onplaypause', sendState);
    setInterval(sendState, STATE_EVERY_MS);
    setInterval(sendLists, LISTS_EVERY_MS);
    connect();
  }

  // Tests only (server/test/deskSpicetifyAddon.test.ts, run through node:vm): with window.__TABLETDOCK_TEST__ set, the
  // add-on hands over its list functions and never starts. Spotify never sets it.
  const testHook = window.__TABLETDOCK_TEST__;
  if (testHook && typeof testHook === 'object') {
    testHook.api = {
      queueRows, playlistRows, buildDiag, keysOf, playPlaylist, runCommand, sendDiag, onMessage, buildState,
      artUrls() { return [...artHashes.keys()]; },
      artQueue() { return [...artQueue]; },
      seenList() { return [...seenUris]; },
      setListed(uris, counts) { listedUris = new Set(uris); listedCounts = new Map(counts); },
      setSocket(ws) { socket = ws; },
      setStepTimeout(msValue) { stepTimeoutMs = msValue; },
      setPlayTiming(check, poll) { PLAY_CHECK_MS = check; PLAY_POLL_MS = poll; },
      diag() { return diagLists; },
    };
    return;
  }

  (function waitForSpotify() {
    const s = S();
    if (s && s.Player && typeof s.Player.addEventListener === 'function' && typeof s.Player.getProgress === 'function') {
      start();
      return;
    }
    setTimeout(waitForSpotify, READY_POLL_MS);
  })();
})();
