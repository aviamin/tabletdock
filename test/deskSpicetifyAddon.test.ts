import { test, expect } from 'vitest';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// The add-on runs inside Spotify; here its list functions are loaded through node:vm with fake Spicetify shapes.
const SOURCE = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'helper', 'tabletdock-spotify.js'), 'utf8');

const TRACK_A = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC';
const TRACK_B = 'spotify:track:7ouMYWpwJ422jRcDASZB7P';
const PLAYLIST = 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M';

interface AddonApi {
  queueRows(): Promise<any[] | null>;
  playlistRows(): Promise<any[] | null>;
  buildDiag(): any;
  keysOf(o: unknown): string[] | null;
  setStepTimeout(ms: number): void;
  diag(): any;
  playPlaylist(uri: string): Promise<boolean>;
  runCommand(c: unknown): Promise<boolean>;
  onMessage(e: { data: string }): Promise<void>;
  seenList(): string[];
  sendDiag(): void;
  setListed(uris: string[], counts: [string, number | null][]): void;
  setSocket(ws: unknown): void;
  setPlayTiming(check: number, poll: number): void;
  buildState(): any;
  artUrls(): string[];
  artQueue(): string[];
}

function load(spicetify: unknown): AddonApi {
  const hook: { api?: AddonApi } = {};
  const window = { Spicetify: spicetify, __TABLETDOCK_TEST__: hook };
  vm.runInNewContext(SOURCE, { window, setTimeout, clearTimeout, setInterval, TextEncoder, WebSocket: class {} });
  return hook.api!;
}

const delimiter = { uri: 'spotify:delimiter', metadata: {} };

test('a queue source with only delimiter rows falls through to PlayerAPI.getQueue', async () => {
  const api = load({
    Queue: { nextTracks: [delimiter, delimiter, { uri: 'spotify:local:x', metadata: {} }] },
    Platform: {
      PlayerAPI: {
        getQueue: async () => ({
          queued: [{ contextTrack: { uri: TRACK_A, metadata: { title: 'Queued', artist_name: 'A', duration: '1000' } } }],
          nextUp: [delimiter, { contextTrack: { uri: TRACK_B, metadata: { title: 'Next' } } }],
        }),
      },
    },
  });
  const rows = await api.queueRows();
  expect(rows!.map(r => [r.uri, r.title])).toEqual([[TRACK_A, 'Queued'], [TRACK_B, 'Next']]);
  expect(rows![0]).toMatchObject({ artist: 'A', durationMs: 1000, kind: 'track', art: null });
  expect(api.diag().queue).toEqual({ step: 'PlayerAPI.getQueue', errors: { 'Queue.nextTracks': 'unusable' } });
  expect(api.diag().queueKeys.item).toEqual(['contextTrack']);
});

test('every queue source empty or unusable gives an empty (working) queue; none at all gives null', async () => {
  const api = load({ Queue: { nextTracks: [delimiter] }, Platform: { PlayerAPI: { getQueue: async () => ({ nextUp: [] }) } } });
  expect(await api.queueRows()).toEqual([]);
  expect(api.diag().queue.step).toBe('Queue.nextTracks');
  const none = load({ Platform: {} });
  expect(await none.queueRows()).toBeNull();
});

test('a hung RootlistAPI.getContents times out and LibraryAPI answers', async () => {
  const api = load({
    Platform: {
      RootlistAPI: { getContents: () => new Promise(() => {}) },
      LibraryAPI: {
        getContents: async () => ({
          items: [{ type: 'folder', items: [{ type: 'playlist', uri: PLAYLIST, name: 'Mix', images: [{ url: 'spotify:image:ab67' }], totalLength: 12 }] }],
        }),
      },
    },
  });
  api.setStepTimeout(30);
  const rows = await api.playlistRows();
  expect(rows).toEqual([{ uri: PLAYLIST, name: 'Mix', count: 12, art: null }]);
  expect(api.diag().playlists).toEqual({ step: 'LibraryAPI.getContents', errors: { 'RootlistAPI.getContents': 'timeout' } });
});

test('playlist rows of the wrong type fall through to the next source', async () => {
  const api = load({
    Platform: { RootlistAPI: { getContents: async () => ({ items: [{ type: 'album', uri: 'spotify:album:x' }] }) } },
    CosmosAsync: { get: async () => ({ rows: [{ type: 'playlist', uri: PLAYLIST, name: 'Old' }] }) },
  });
  expect(await api.playlistRows()).toEqual([{ uri: PLAYLIST, name: 'Old', count: null, art: null }]);
  expect(api.diag().playlists.step).toBe('CosmosAsync rootlist');
});

test('diag key names never carry ids, uris or digit runs, and skip the PlayerAPI and ConnectAPI state keys', () => {
  const api = load({ Platform: {} });
  const keys = api.keysOf({
    getContents: 1, _queueState: 1, nextUp: 1, '4uLU6hMCjMI75M1A2tKUQC': 1, 'spotify:track:x': 1,
    deadbeefdeadbeefdead: 1, user12345: 1,
  });
  expect(keys).toEqual(['getContents', '_queueState', 'nextUp']);
  class Player { getQueue() {} }
  const player = Object.assign(new Player(), { secretUserKey: 1 });
  const diag = load({
    Platform: { PlayerAPI: player, ConnectAPI: { state: { activeDevice: { name: 'Phone' }, someone: 1 } } },
  }).buildDiag();
  const text = JSON.stringify(diag);
  expect(text).not.toContain('secretUserKey');
  expect(text).not.toContain('someone');
  expect(text).not.toContain('Phone');
  expect(diag.apis.PlayerAPI.methods).toEqual(['getQueue']);
  expect(diag.apis.ConnectAPI).toMatchObject({ state: 'object', activeDevice: 'object' });
});

// ---------------------------------------------------------------- playing a playlist (live check 2 fix)

const TRACK_C = 'spotify:track:0BxE4FqsDD1Ot4YuBXwAPp';

/** A fake Spotify player: play calls run `onPlay`, which may set what the player shows. */
function fakePlayer(start: { uri: string; context: string } | null) {
  const calls: string[] = [];
  const player: any = {
    data: start ? { item: { uri: start.uri, metadata: {} }, context: { uri: start.context } } : undefined,
    playing: true, progress: 61_000,
    isPlaying: () => player.playing, getProgress: () => player.progress,
    playUri: async (uri: string) => { calls.push(`playUri ${uri}`); player.onPlayUri(uri); },
    seek: async (ms: number) => { calls.push(`seek ${ms}`); player.progress = ms; },
    pause: async () => { calls.push('pause'); player.playing = false; },
    onPlayUri: (uri: string) => { player.data = { item: { uri, metadata: {} }, context: { uri } }; },
  };
  return { player, calls };
}

function loadPlay(spicetify: any) {
  const api = load(spicetify);
  const frames: any[] = [];
  api.setSocket({ send: (s: string) => frames.push(JSON.parse(s)) });
  api.setPlayTiming(40, 5);
  api.setListed([PLAYLIST], [[PLAYLIST, 12]]);
  return { api, frames };
}

test('a playlist starts through PlayerAPI.play with its context url, and the result goes out as a diag', async () => {
  const { player, calls } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  const plays: any[] = [];
  const { api, frames } = loadPlay({
    Player: player,
    Platform: { PlayerAPI: { play: async (...a: any[]) => { plays.push(a); player.data = { item: { uri: TRACK_B }, context: { uri: PLAYLIST } }; } } },
  });
  expect(await api.runCommand({ cmd: 'playUri', uri: PLAYLIST })).toBe(true);
  expect(plays).toEqual([[{ uri: PLAYLIST, url: `context://${PLAYLIST}` }, {}, {}]]);
  expect(calls).toEqual([]);
  expect(frames).toEqual([{ type: 'diag', play: [{ contextUrl: 'playing' }] }]);
});

test('a step that empties the player falls through to the skipTo step with the first track', async () => {
  const { player } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  const plays: any[] = [];
  const { api, frames } = loadPlay({
    Player: player,
    Platform: {
      PlaylistAPI: { getContents: async () => ({ items: [{ uri: 'spotify:local:x' }, { uri: TRACK_C }] }) },
      PlayerAPI: {
        play: async (...a: any[]) => {
          plays.push(a);
          player.data = a[2].skipTo ? { item: { uri: TRACK_C }, context: { uri: PLAYLIST } } : { item: null };
        },
      },
    },
  });
  expect(await api.playPlaylist(PLAYLIST)).toBe(true);
  expect(plays[1][2]).toEqual({ skipTo: { uri: TRACK_C, index: 0 } });
  expect(frames[0].play).toEqual([{ contextUrl: 'empty', contextSkipTo: 'playing' }]);
});

test('when every step fails, the song from before comes back at its place, paused if it was, and the answer is false', async () => {
  const { player, calls } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  player.playing = false;
  player.onPlayUri = (uri: string) => { player.data = uri === TRACK_A ? { item: { uri }, context: { uri: 'spotify:album:x' } } : { item: null }; };
  const { api, frames } = loadPlay({
    Player: player,
    Platform: {
      PlaylistAPI: { getContents: async () => ({ items: [{ uri: TRACK_C }] }) },
      PlayerAPI: { play: async () => { player.data = { item: null }; } },
    },
  });
  expect(await api.playPlaylist(PLAYLIST)).toBe(false);
  expect(frames[0].play).toEqual([{ contextUrl: 'empty', contextSkipTo: 'empty', firstTrack: 'empty', restore: 'restored' }]);
  expect(calls).toEqual([`playUri ${TRACK_C}`, `playUri ${TRACK_A}`, 'pause', 'seek 61000']);
  expect(player.data.item.uri).toBe(TRACK_A);
});

test('a hung play call and an unreadable first track end with the old song untouched', async () => {
  const { player } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  const { api, frames } = loadPlay({ Player: player, Platform: { PlayerAPI: { play: () => new Promise(() => {}) } } });
  api.setStepTimeout(20);
  // PLAY_CALL_MS is 2 s: the hung call times out once, then the steps needing a first track have none.
  expect(await api.playPlaylist(PLAYLIST)).toBe(false);
  expect(frames[0].play).toEqual([{ contextUrl: 'threw:timeout', contextSkipTo: 'noTrack', firstTrack: 'noTrack', restore: 'untouched' }]);
}, 10_000);

test('an empty playlist never touches the player', async () => {
  const { player, calls } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  let played = false;
  const { api, frames } = loadPlay({ Player: player, Platform: { PlayerAPI: { play: async () => { played = true; } } } });
  api.setListed([PLAYLIST], [[PLAYLIST, 0]]);
  expect(await api.runCommand({ cmd: 'playUri', uri: PLAYLIST })).toBe(false);
  expect(played).toBe(false);
  expect(calls).toEqual([]);
  expect(frames).toEqual([]);
});

test('a track uri still goes straight to Player.playUri', async () => {
  const { player, calls } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  const { api } = loadPlay({ Player: player, Platform: { PlayerAPI: { play: async () => { throw new Error('not here'); } } } });
  api.setListed([TRACK_B], []);
  expect(await api.runCommand({ cmd: 'playUri', uri: TRACK_B })).toBe(true);
  expect(calls).toEqual([`playUri ${TRACK_B}`]);
});

test('the diag waits until Spicetify.Platform is filled in', () => {
  const spicetify: any = { Platform: {} };
  const api = load(spicetify);
  const frames: any[] = [];
  api.setSocket({ send: (s: string) => frames.push(JSON.parse(s)) });
  api.sendDiag();
  expect(frames).toEqual([]);
  spicetify.Platform = { PlayerAPI: {} };
  api.sendDiag();
  expect(frames[0].type).toBe('diag');
});

test('when Spotify ignores every step, the old song is left alone in its own context', async () => {
  const { player, calls } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  player.onPlayUri = () => {}; // the first-track step is ignored too
  const { api, frames } = loadPlay({
    Player: player,
    Platform: { PlaylistAPI: { getContents: async () => ({ items: [{ uri: TRACK_C }] }) }, PlayerAPI: { play: async () => {} } },
  });
  expect(await api.playPlaylist(PLAYLIST)).toBe(false);
  expect(frames[0].play).toEqual([{ contextUrl: 'other', contextSkipTo: 'other', firstTrack: 'other', restore: 'untouched' }]);
  expect(calls).toEqual([`playUri ${TRACK_C}`]);
});

test('with nothing playing before, a failed play says so and restores nothing', async () => {
  const { player } = fakePlayer(null);
  const { api, frames } = loadPlay({ Player: player, Platform: {} });
  expect(await api.playPlaylist(PLAYLIST)).toBe(false);
  expect(frames[0].play).toEqual([{ contextUrl: 'noApi', contextSkipTo: 'noApi', firstTrack: 'noTrack', restore: 'nothingBefore' }]);
});

test('a second playUri during a playlist play is refused, and Liked Songs goes through the checked chain', async () => {
  const LIKED = 'spotify:user:sam:collection';
  const { player } = fakePlayer({ uri: TRACK_A, context: 'spotify:album:x' });
  const plays: any[] = [];
  let release: () => void = () => {};
  const { api } = loadPlay({
    Player: player,
    Platform: {
      PlayerAPI: {
        play: (...a: any[]) => {
          plays.push(a[0].uri);
          return new Promise<void>((r) => { release = () => { player.data = { item: { uri: TRACK_B }, context: { uri: a[0].uri } }; r(); }; });
        },
      },
    },
  });
  api.setListed([PLAYLIST, LIKED, TRACK_B], [[PLAYLIST, 12], [LIKED, 40]]);
  const first = api.runCommand({ cmd: 'playUri', uri: LIKED });
  await new Promise(r => setTimeout(r, 5));
  expect(await api.runCommand({ cmd: 'playUri', uri: PLAYLIST })).toBe(false);
  expect(await api.runCommand({ cmd: 'playUri', uri: TRACK_B })).toBe(false);
  release();
  expect(await first).toBe(true);
  expect(plays).toEqual([LIKED]);
});

test('a seen frame from the helper lets Recently played rows play after a restart; bad uris are dropped', async () => {
  const played: string[] = [];
  const api = load({ Player: { playUri: async (u: string) => { played.push(u); } } });
  expect(await api.runCommand({ cmd: 'playUri', uri: TRACK_A })).toBe(false);
  const EPISODE = 'spotify:episode:7ouMYWpwJ422jRcDASZB7P';
  await api.onMessage({ data: JSON.stringify({ type: 'seen', uris: [TRACK_A, EPISODE, PLAYLIST, 'spotify:track:short', 7, null, 'x'.repeat(5000)] }) });
  expect(api.seenList()).toEqual([TRACK_A, EPISODE]);
  expect(await api.runCommand({ cmd: 'playUri', uri: TRACK_A })).toBe(true);
  expect(played).toEqual([TRACK_A]);
  // A playlist uri is still not playable through seen, and a bad frame shape changes nothing.
  expect(await api.runCommand({ cmd: 'playUri', uri: PLAYLIST })).toBe(false);
  await api.onMessage({ data: JSON.stringify({ type: 'seen', uris: 'nope' }) });
  await api.onMessage({ data: 'not json' });
  expect(api.seenList()).toEqual([TRACK_A, EPISODE]);
});

test('the playing song asks for the same cover url as its Up next row, so the cover made for the queue is reused', async () => {
  const md = { title: 'Next', artist_name: 'A', image_url: 'spotify:image:ab67616d00001e02aaaa', image_large_url: 'spotify:image:ab67616d0000b273bbbb' };
  const api = load({
    Queue: { nextTracks: [{ uri: TRACK_A, metadata: md }] },
    Player: {
      data: { item: { uri: TRACK_A, metadata: md } },
      getDuration: () => 1000, isPlaying: () => true, getProgress: () => 0, getShuffle: () => false, getRepeat: () => 0,
    },
  });
  api.setSocket({}); // an open socket (the fake WebSocket has no OPEN, and nor does this): covers get queued
  await api.queueRows();
  api.buildState();
  expect(api.artUrls()).toEqual(['https://i.scdn.co/image/ab67616d00001e02aaaa']);
});

test('the playing song\'s cover goes to the front of the line, ahead of queue covers still waiting', async () => {
  const row = (uri: string, id: string) => ({ uri, metadata: { title: id, image_url: `spotify:image:${id}` } });
  const playing = { uri: TRACK_B, metadata: { title: 'Now', image_url: 'spotify:image:now' } };
  const api = load({
    Queue: { nextTracks: [row(TRACK_A, 'q1'), row('spotify:track:0VjIjW4GlUZAMYd2vXMi3b', 'q2'), playing] },
    Player: {
      data: { item: playing },
      getDuration: () => 1000, isPlaying: () => true, getProgress: () => 0, getShuffle: () => false, getRepeat: () => 0,
    },
  });
  api.setSocket({});
  await api.queueRows();
  expect(api.artQueue()).toEqual(['q1', 'q2', 'now'].map(id => `https://i.scdn.co/image/${id}`));
  api.buildState();
  expect(api.artQueue()).toEqual(['now', 'q1', 'q2'].map(id => `https://i.scdn.co/image/${id}`));
});
