import { create } from 'zustand';
import { createEngine, normalizationGain, type Engine, type Source } from '../audio/engine';
import { getAudioLanguage, getRadio, getStream, reportRefused, StreamError } from '../yt/api';
import { matchingRadio } from '../yt/language';
import type { StreamInfo, Track } from '../yt/types';
import { useSettings } from './settings';
import { useLibrary } from './library';
import { toast } from './toast';
import { diag } from '../lib/diag';
import { safeImage } from '../lib/nav';
import { forgetLocal, localCopy, useDownloads } from './downloads';

export type Repeat = 'off' | 'all' | 'one';

export interface QueueSource {
  label: string;
  /** Keep the queue topped up with similar songs. */
  radio: boolean;
}

interface QueueTrack extends Track {
  automatic?: true;
}

interface PlayerState {
  queue: QueueTrack[];
  index: number;
  /** Order before shuffling, to restore. */
  unshuffled: QueueTrack[] | null;
  shuffle: boolean;
  repeat: Repeat;
  source: QueueSource | null;
  radioSeed: Track | null;
  radioStatus: 'idle' | 'loading' | 'empty';
  autoplaySuppressed: boolean;

  playing: boolean;
  buffering: boolean;
  loading: boolean;
  position: number;
  duration: number;
  volume: number;

  nowPlayingOpen: boolean;
  panel: 'none' | 'lyrics' | 'queue';

  current(): Track | undefined;
  playTracks(tracks: Track[], start?: number, source?: Partial<QueueSource>): void;
  /** One song, followed by its radio. */
  playRadio(track: Track, explicit?: boolean): void;
  playNext(tracks: Track[]): void;
  addToQueue(tracks: Track[]): void;
  jumpTo(i: number): void;
  removeAt(i: number): void;
  move(from: number, to: number): void;
  clearUpcoming(): void;
  clearAutoplay(): void;
  resumeAutoplay(): void;
  next(): void;
  previous(): void;
  toggle(): void;
  play(): void;
  pause(): void;
  seek(sec: number): void;
  setVolume(v: number): void;
  toggleShuffle(): void;
  cycleRepeat(): void;
  openNowPlaying(open: boolean): void;
  setPanel(p: PlayerState['panel']): void;
}

/* --------------------------- stream resolution --------------------------- */

const streamCache = new Map<string, StreamInfo>();

async function resolve(track: Track, fresh = false): Promise<StreamInfo> {
  // A downloaded copy plays first, with or without internet.
  const local = localCopy(track.id);
  if (local && !fresh && !local.index) {
    // Downloaded before seek indexes were saved: look it up once (when online)
    // so this file can be seeked on Android from next time.
    getStream(track.id, 'high')
      .then((s) => {
        // Only if it's the same file (same size); another format's ranges would be wrong.
        if (!s.index || !s.size || s.size !== local.size) return;
        useDownloads.setState((st) => (st.done[track.id] ? { done: { ...st.done, [track.id]: { ...st.done[track.id], index: s.index } } } : st));
      })
      .catch(() => {});
  }
  if (local && !fresh) {
    return {
      url: local.url,
      headers: {},
      mimeType: '',
      bitrate: 0,
      duration: track.duration,
      client: 'local',
      loudnessDb: local.loudnessDb,
      expiresAt: Number.MAX_SAFE_INTEGER,
      index: local.index,
    };
  }
  const quality = useSettings.getState().quality;
  const key = `${track.id}:${quality}`;
  const hit = streamCache.get(key);
  if (!fresh && hit && hit.expiresAt - Date.now() > 10 * 60 * 1000) return hit;
  const s = await getStream(track.id, quality);
  streamCache.set(key, s);
  if (streamCache.size > 50) streamCache.delete(streamCache.keys().next().value!);
  return s;
}

function toSource(track: Track, s: StreamInfo): Source {
  return {
    url: s.url,
    headers: s.headers,
    index: s.index,
    gain: useSettings.getState().normalize ? normalizationGain(s.loudnessDb) : 1,
    meta: {
      title: track.title,
      artist: track.artists.map((a) => a.name).join(', '),
      album: track.album?.name,
      artworkUrl: safeImage(track.thumb),
    },
  };
}

function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* -------------------------------- store --------------------------------- */

let engine: Engine | null = null;
/** Increments on every load so late async results from an older load are ignored. */
let generation = 0;
/** Index of the track the engine has preloaded as "next", or -1. */
let preparedIndex = -1;
let retries = 0;
let queueSession = 0;
let prepareRevision = 0;
let pendingRadio: Promise<void> | undefined;
let triedRadio: string | undefined;
let activeStream: StreamInfo | undefined;
let resumePending = false;
let pausedDuringLoad = false;
/** How many songs past the prepared one the native player gets (Android, iOS). */
const UPCOMING = 15;

type PlaybackSnapshot = Pick<PlayerState, 'queue' | 'index' | 'position' | 'source' | 'radioSeed' | 'repeat' | 'shuffle' | 'volume' | 'autoplaySuppressed'> & {
  originalOrder?: number[];
};

const SESSION_KEY = '808soles.playback.v1';

function restorePlayback(): Partial<PlaybackSnapshot> {
  try {
    const raw = globalThis.localStorage?.getItem(SESSION_KEY);
    if (!raw) return {};
    const state = JSON.parse(raw) as PlaybackSnapshot;
    if (!Array.isArray(state.queue) || !Number.isInteger(state.index) || state.index < 0 || !state.queue[state.index]) return {};
    if (!state.queue.every((track) => typeof track?.id === 'string' && typeof track.title === 'string' && Array.isArray(track.artists))) return {};
    return state;
  } catch {
    return {};
  }
}

const restored = restorePlayback();
resumePending = !!restored.queue;

export const usePlayer = create<PlayerState>((set, get) => {
  function eng(): Engine {
    if (engine) return engine;
    engine = createEngine();
    engine.setCrossfade(useSettings.getState().crossfade);
    engine.setVolume(get().volume);
    engine.setEvents({
      state: (s) => set(get().loading ? { playing: s.playing, buffering: s.buffering } :
        { playing: s.playing, buffering: s.buffering, position: s.position, duration: s.duration || get().duration }),
      advanced: () => onAdvanced(),
      ended: () => onEnded(),
      error: (msg, refused) => void onError(msg, refused),
      remote: (a, pos) => {
        if (a === 'next') get().next();
        else if (a === 'previous') get().previous();
        else if (a === 'play') get().play();
        else if (a === 'pause') get().pause();
        else if (a === 'seek' && pos != null) get().seek(pos);
      },
    });
    return engine;
  }

  function nextIndex(from = get().index): number {
    const { queue, repeat } = get();
    if (from + 1 < queue.length) return from + 1;
    if (repeat === 'all' && queue.length) return 0;
    return -1;
  }

  async function load(i: number, startAt = 0, autoplay = true) {
    const { queue } = get();
    const track = queue[i];
    if (!track) return;
    const gen = ++generation;
    ++prepareRevision;
    resumePending = false;
    activeStream = undefined;
    pausedDuringLoad = !autoplay;
    preparedIndex = -1;
    engine?.prepareNext(null);
    set({ index: i, loading: true, position: startAt, duration: track.duration ?? 0 });
    try {
      const s = await resolve(track, retries > 0);
      if (gen !== generation) return;
      if (!track.duration && s.duration) set({ duration: s.duration });
      activeStream = s;
      await eng().load(toSource(track, s), startAt, !pausedDuringLoad);
      if (gen !== generation) return;
      set({ loading: false });
      if (pausedDuringLoad) eng().pause();
      if (autoplay && !pausedDuringLoad) useLibrary.getState().addRecent(track);
      retries = 0;
      schedulePrepare(gen);
      void topUp();
    } catch (e) {
      if (gen !== generation) return;
      set({ loading: false });
      const msg = e instanceof StreamError ? e.message : 'Couldn’t play this song.';
      diag(`${track.id} "${track.title}": could not start: ${e instanceof Error ? e.message : String(e)}`);
      toast(`${track.title}: ${msg}`);
      // Skip what can't be played, unless it's the only thing left.
      const n = i + 1;
      if (queue[n]) setTimeout(() => gen === generation && load(n), 600);
    }
  }

  /** Preload the following track a few seconds after this one starts. */
  function schedulePrepare(gen: number, delay = 3000) {
    const revision = ++prepareRevision;
    setTimeout(async () => {
      if (gen !== generation || revision !== prepareRevision || resumePending) return;
      const { repeat, queue, index } = get();
      if (repeat === 'one') {
        eng().prepareNext(null);
        preparedIndex = -1;
        return;
      }
      const n = nextIndex(index);
      if (n < 0) {
        eng().prepareNext(null);
        preparedIndex = -1;
        return;
      }
      const t = queue[n];
      try {
        const s = await resolve(t);
        if (gen !== generation || revision !== prepareRevision || get().queue[n] !== t) return;
        eng().prepareNext(toSource(t, s));
        preparedIndex = n;
        void refreshUpcoming(gen, revision, n);
      } catch {
        if (gen === generation && revision === prepareRevision) preparedIndex = -1;
      }
    }, delay);
  }

  /**
   * iOS pauses the web view in the background, and Android freezes it once
   * the screen has been off a while, so this code can't prepare each next song
   * there. While the app is open, resolve a few songs past the
   * prepared one and hand them to the native player, which plays on through
   * them by itself. Songs are resolved one at a time, a little apart, and each
   * only once (they are cached), so this adds no burst of requests.
   */
  async function refreshUpcoming(gen: number, revision: number, after: number) {
    const e = eng();
    if (!e.setUpcoming) return;
    const sources: Source[] = [];
    let i = after;
    for (let k = 0; k < UPCOMING; k++) {
      if (get().repeat === 'one') break;
      i = nextIndex(i);
      if (i < 0 || i === after) break;
      const t = get().queue[i];
      const cached = streamCache.has(`${t.id}:${useSettings.getState().quality}`) || !!localCopy(t.id);
      try {
        const s = await resolve(t);
        if (gen !== generation || revision !== prepareRevision) return;
        sources.push(toSource(t, s));
      } catch {
        break; // the web app skips it when it's back in front
      }
      e.setUpcoming([...sources]);
      if (!cached) await new Promise((r) => setTimeout(r, 1500));
      if (gen !== generation || revision !== prepareRevision) return;
    }
  }

  function invalidateRadio() {
    ++queueSession;
    pendingRadio = undefined;
    triedRadio = undefined;
    set({ radioStatus: 'idle' });
  }

  function updatePrepared() {
    ++prepareRevision;
    preparedIndex = -1;
    if (engine) {
      engine.prepareNext(null);
      schedulePrepare(generation, 0);
    }
  }

  function topUp(explicit = false): Promise<void> {
    const state = get();
    const settings = useSettings.getState();
    if (state.autoplaySuppressed || (!explicit && (!settings.autoplay || state.repeat !== 'off'))) return Promise.resolve();
    if (pendingRadio) return pendingRadio;
    if (state.queue.length - state.index > 3) return Promise.resolve();
    const seed = state.queue.at(-1);
    if (!seed || triedRadio === seed.id) return Promise.resolve();
    // Wait until a recommendation starts playing before refilling from its tail.
    if (seed.automatic && !state.queue[state.index]?.automatic) return Promise.resolve();
    const anchor = state.radioSeed ?? seed;
    if (!state.radioSeed) set({ radioSeed: anchor });
    const session = queueSession;
    const languageMode = settings.autoplayLanguage;
    set({ radioStatus: 'loading' });
    pendingRadio = (async () => {
      try {
        let list = await getRadio(seed.id);
        if (session !== queueSession) return;
        if (languageMode === 'match') {
          list = await matchingRadio(anchor, list, getAudioLanguage);
        }
        if (session !== queueSession) return;
        triedRadio = seed.id;
        const current = get();
        const seen = new Set(current.queue.map((track) => track.id));
        const added: QueueTrack[] = [];
        for (const item of list) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          added.push({ ...item, automatic: true });
          if (added.length === 25) break;
        }
        set({
          queue: [...current.queue, ...added],
          unshuffled: current.unshuffled && [...current.unshuffled, ...added],
          radioStatus: added.length ? 'idle' : 'empty',
        });
        if (added.length && engine) schedulePrepare(generation, 0);
      } catch {
        if (session === queueSession) set({ radioStatus: 'idle' });
      } finally {
        if (session === queueSession) pendingRadio = undefined;
      }
    })();
    return pendingRadio;
  }

  useSettings.subscribe((settings, previous) => {
    if (settings.crossfade !== previous.crossfade) engine?.setCrossfade(settings.crossfade);
    if (settings.quality !== previous.quality || settings.normalize !== previous.normalize) updatePrepared();
    if (settings.autoplay === previous.autoplay && settings.autoplayLanguage === previous.autoplayLanguage) return;
    if (!settings.autoplay || settings.autoplayLanguage !== previous.autoplayLanguage) get().clearAutoplay();
    if (settings.autoplay) {
      set({ autoplaySuppressed: false });
      if (!resumePending) void topUp();
    }
  });

  function onAdvanced() {
    const n = preparedIndex >= 0 ? preparedIndex : nextIndex();
    preparedIndex = -1;
    if (n < 0) return;
    const track = get().queue[n];
    const gen = ++generation;
    set({ index: n, position: 0, duration: track?.duration ?? 0, loading: false });
    if (track) {
      activeStream = streamCache.get(`${track.id}:${useSettings.getState().quality}`);
      useLibrary.getState().addRecent(track);
    }
    schedulePrepare(gen);
    void topUp();
  }

  function onEnded() {
    const { repeat, index } = get();
    if (repeat === 'one') {
      eng().seek(0);
      eng().play();
      return;
    }
    const n = nextIndex(index);
    if (n >= 0) void load(n);
    else {
      const gen = generation;
      set({ playing: false, position: 0 });
      void topUp().then(() => {
        if (gen !== generation) return;
        const next = nextIndex();
        if (next >= 0) void load(next);
      });
    }
  }

  async function onError(msg: string, refused: boolean) {
    const t = get().current();
    if (!t) return;
    const s = activeStream;
    if (localCopy(t.id) && retries === 0) {
      // The downloaded file is gone or unreadable: stream it instead.
      diag(`${t.id}: downloaded file failed to play (${msg}); streaming instead`);
      forgetLocal(t.id);
    } else if (s) reportRefused(t.id, s.client);
    for (const key of streamCache.keys()) if (key.startsWith(`${t.id}:`)) streamCache.delete(key);
    if (retries < 2) {
      retries++;
      void load(get().index, get().position, true);
    } else {
      retries = 0;
      toast(`${t.title}: ${refused ? 'YouTube refused the stream.' : msg}`);
      const n = get().index + 1;
      if (get().queue[n]) void load(n);
    }
  }

  return {
    queue: restored.queue ?? [],
    index: restored.index ?? -1,
    unshuffled: restored.originalOrder && restored.queue && restored.originalOrder.length === restored.queue.length
      ? restored.originalOrder.map((index) => restored.queue![index]).filter(Boolean) : null,
    shuffle: restored.shuffle ?? false,
    repeat: restored.repeat ?? 'off',
    source: restored.source ?? null,
    radioSeed: restored.radioSeed ?? null,
    radioStatus: 'idle',
    autoplaySuppressed: restored.autoplaySuppressed ?? false,
    playing: false,
    buffering: false,
    loading: false,
    position: restored.position ?? 0,
    duration: restored.queue?.[restored.index ?? -1]?.duration ?? 0,
    volume: restored.volume ?? 1,
    nowPlayingOpen: false,
    panel: 'none',

    current: () => get().queue[get().index],

    playTracks: (tracks, start = 0, source) => {
      if (!tracks[start]) return;
      invalidateRadio();
      retries = 0;
      const base: QueueTrack[] = tracks.map((track) => ({ ...track, automatic: undefined }));
      let queue = base;
      let index = start;
      if (get().shuffle) {
        const first = base[start];
        queue = [first, ...shuffled(base.filter((_, i) => i !== start))];
        index = 0;
      }
      set({
        queue,
        index,
        unshuffled: get().shuffle ? base : null,
        autoplaySuppressed: false,
        radioSeed: null,
        source: { label: source?.label ?? '', radio: source?.radio ?? false },
      });
      void load(index);
    },

    playRadio: (track, explicit = false) => {
      get().playTracks([track], 0, { label: explicit ? `${track.title} Radio` : '', radio: explicit });
      set({ radioSeed: track });
      void topUp(explicit);
    },

    playNext: (tracks) => {
      if (get().index < 0) return get().playTracks(tracks);
      const entries = tracks.map((track) => ({ ...track, automatic: undefined }));
      set((s) => {
        const queue = [...s.queue];
        queue.splice(s.index + 1, 0, ...entries);
        const unshuffled = s.unshuffled && [...s.unshuffled];
        if (unshuffled) unshuffled.splice(unshuffled.indexOf(s.queue[s.index]) + 1, 0, ...entries);
        return { queue, unshuffled };
      });
      updatePrepared();
      toast(tracks.length === 1 ? `“${tracks[0].title}” will play next` : `${tracks.length} songs will play next`);
    },

    addToQueue: (tracks) => {
      if (get().index < 0) return get().playTracks(tracks);
      const entries = tracks.map((track) => ({ ...track, automatic: undefined }));
      set((s) => {
        const queue = [...s.queue];
        const automatic = queue.findIndex((track, index) => index > s.index && track.automatic);
        queue.splice(automatic < 0 ? queue.length : automatic, 0, ...entries);
        const unshuffled = s.unshuffled && [...s.unshuffled];
        if (unshuffled) {
          const firstAutomatic = unshuffled.findIndex((track) => track.automatic && s.queue.indexOf(track) > s.index);
          unshuffled.splice(firstAutomatic < 0 ? unshuffled.length : firstAutomatic, 0, ...entries);
        }
        return { queue, unshuffled };
      });
      updatePrepared();
      toast(tracks.length === 1 ? `Added “${tracks[0].title}” to the queue` : `Added ${tracks.length} songs to the queue`);
    },

    jumpTo: (i) => void load(i),

    removeAt: (i) => {
      const { index, queue } = get();
      if (i <= index || !queue[i]) return;
      set((s) => ({
        queue: s.queue.filter((_, j) => j !== i),
        unshuffled: s.unshuffled?.filter((track) => track !== queue[i]) ?? null,
      }));
      updatePrepared();
    },

    move: (from, to) => {
      const { index, queue } = get();
      if (from <= index || to <= index || from === to || !queue[from] || !queue[to] || queue[from].automatic || queue[to].automatic) return;
      const next = [...queue];
      const [track] = next.splice(from, 1);
      next.splice(to, 0, track);
      const unshuffled = get().unshuffled?.filter((item) => item !== track) ?? null;
      if (unshuffled) unshuffled.splice(unshuffled.indexOf(queue[to]) + (from < to ? 1 : 0), 0, track);
      set({ queue: next, unshuffled });
      updatePrepared();
    },

    clearUpcoming: () => {
      invalidateRadio();
      set((s) => {
        const queue = s.queue.slice(0, s.index + 1);
        return { queue, unshuffled: s.unshuffled && [...queue], autoplaySuppressed: true };
      });
      updatePrepared();
    },

    clearAutoplay: () => {
      invalidateRadio();
      set((s) => {
        const queue = s.queue.filter((track, i) => i <= s.index || !track.automatic);
        const remaining = new Set(queue);
        return { queue, unshuffled: s.unshuffled?.filter((track) => remaining.has(track)) ?? null, autoplaySuppressed: true };
      });
      updatePrepared();
    },

    resumeAutoplay: () => {
      invalidateRadio();
      set({ autoplaySuppressed: false });
      if (!resumePending) void topUp();
    },

    next: () => {
      const n = nextIndex();
      if (n >= 0) void load(n);
      else {
        const gen = generation;
        void topUp().then(() => {
          if (generation !== gen) return;
          const next = nextIndex();
          if (next >= 0) void load(next);
        });
      }
    },

    previous: () => {
      const { position, index, queue, repeat } = get();
      if (position > 3 || (index === 0 && repeat !== 'all')) {
        get().seek(0);
        return;
      }
      void load(index > 0 ? index - 1 : queue.length - 1);
    },

    toggle: () => (get().playing ? get().pause() : get().play()),
    play: () => {
      if (get().index < 0) return;
      if (get().loading) {
        pausedDuringLoad = false;
        return;
      }
      if (!engine || resumePending) return void load(get().index, get().position);
      eng().play();
    },
    pause: () => {
      pausedDuringLoad = true;
      engine?.pause();
    },
    seek: (sec) => {
      set({ position: sec });
      engine?.seek(sec);
    },
    setVolume: (v) => {
      set({ volume: v });
      engine?.setVolume(v);
    },

    toggleShuffle: () => {
      const { shuffle, queue, index, unshuffled } = get();
      if (!shuffle) {
        const upcoming = queue.slice(index + 1);
        set({
          shuffle: true,
          unshuffled: upcoming.length ? queue : null,
          queue: [...queue.slice(0, index + 1), ...shuffled(upcoming.filter((track) => !track.automatic)), ...upcoming.filter((track) => track.automatic)],
        });
      } else {
        const played = queue.slice(0, index + 1);
        const upcoming = new Set(queue.slice(index + 1));
        const base = unshuffled ?? queue;
        set({ shuffle: false, unshuffled: null, queue: [...played, ...base.filter((track) => upcoming.has(track))] });
      }
      updatePrepared();
    },

    cycleRepeat: () => {
      const r = get().repeat;
      set({ repeat: r === 'off' ? 'all' : r === 'all' ? 'one' : 'off' });
      updatePrepared();
    },

    openNowPlaying: (open) => set({ nowPlayingOpen: open, panel: open ? get().panel : 'none' }),
    setPanel: (p) => set({ panel: get().panel === p ? 'none' : p }),
  };
});

let lastSaved = 0;
function savePlayback() {
  const { queue, index, position, source, radioSeed, repeat, shuffle, volume, autoplaySuppressed, unshuffled, loading } = usePlayer.getState();
  if (index < 0 || loading) return;
  try {
    const indexes = new Map(queue.map((track, i) => [track, i]));
    const snapshot: PlaybackSnapshot = {
      queue, index, position, source, radioSeed, repeat, shuffle, volume, autoplaySuppressed,
      originalOrder: unshuffled?.map((track) => indexes.get(track) ?? -1),
    };
    globalThis.localStorage?.setItem(SESSION_KEY, JSON.stringify(snapshot));
    lastSaved = Date.now();
  } catch {
    // Storage may be unavailable or full.
  }
}

usePlayer.subscribe((state, previous) => {
  if (state.queue !== previous.queue || state.index !== previous.index || state.playing !== previous.playing ||
      state.loading !== previous.loading || state.repeat !== previous.repeat || state.shuffle !== previous.shuffle ||
      state.volume !== previous.volume || state.autoplaySuppressed !== previous.autoplaySuppressed ||
      (state.position !== previous.position && Date.now() - lastSaved >= 5000)) savePlayback();
});
globalThis.addEventListener?.('pagehide', savePlayback);
globalThis.document?.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') savePlayback();
});
