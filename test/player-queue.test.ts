import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../src/yt/types';

const getRadio = vi.hoisted(() => vi.fn());
const getStream = vi.hoisted(() => vi.fn());
vi.mock('../src/yt/api', () => ({
  getRadio,
  getStream,
  getAudioLanguage: async () => undefined,
  reportRefused: vi.fn(),
  StreamError: Error,
}));
vi.mock('../src/audio/engine', () => ({
  createEngine: () => ({
    setCrossfade() {}, setVolume() {}, setEvents() {}, prepareNext() {},
    load: async () => {},
  }),
  normalizationGain: () => 1,
}));
vi.mock('../src/store/downloads', () => ({ localCopy: () => undefined }));
vi.mock('../src/store/library', () => ({ useLibrary: { getState: () => ({ addRecent() {} }) } }));

const song = (id: string): Track => ({ id, title: id, artists: [] });
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

async function setup() {
  const { usePlayer } = await import('../src/store/player');
  const { useSettings } = await import('../src/store/settings');
  useSettings.setState({ autoplay: true, autoplayLanguage: 'mix' });
  return { player: usePlayer.getState, settings: useSettings };
}

beforeEach(() => {
  vi.resetModules();
  getRadio.mockReset();
  getStream.mockReset().mockResolvedValue({
    url: 'https://example.com/audio', headers: {}, mimeType: '', bitrate: 0, client: 'test', expiresAt: Date.now() + 3600_000,
  });
});

describe('playing next', () => {
  it('ignores an outdated recommendation when switching songs', async () => {
    let resolveOld!: (tracks: Track[]) => void;
    getRadio.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    getRadio.mockResolvedValueOnce([song('new-tail')]);
    const { player } = await setup();
    player().playRadio(song('old'));
    player().playRadio(song('new'));
    resolveOld([song('old-tail')]);
    await flush();
    expect(player().queue.map((track) => track.id)).toEqual(['new', 'new-tail']);
  });

  it('keeps a cleared queue clear during a pending request', async () => {
    let resolveRadio!: (tracks: Track[]) => void;
    getRadio.mockImplementationOnce(() => new Promise((resolve) => { resolveRadio = resolve; }));
    const { player } = await setup();
    player().playRadio(song('seed'));
    player().clearUpcoming();
    resolveRadio([song('late')]);
    await flush();
    expect(player().queue.map((track) => track.id)).toEqual(['seed']);
  });

  it('deduplicates radio, respects Autoplay Off and preserves manual edits across shuffle', async () => {
    getRadio.mockResolvedValue([song('next'), song('next')]);
    const { player, settings } = await setup();
    player().playRadio(song('seed'));
    await flush();
    expect(player().queue.map((track) => track.id)).toEqual(['seed', 'next']);
    expect(getRadio).toHaveBeenCalledTimes(1);
    settings.setState({ autoplay: false });
    player().playTracks([song('start'), song('two'), song('three')]);
    player().toggleShuffle();
    const removed = player().queue[1].id;
    player().removeAt(1);
    player().addToQueue([song('added')]);
    player().toggleShuffle();
    expect(player().queue.map((track) => track.id)).not.toContain(removed);
    expect(player().queue.at(-1)?.id).toBe('added');
    player().playRadio(song('alone'));
    await flush();
    expect(player().queue.map((track) => track.id)).toEqual(['alone']);
    expect(getRadio).toHaveBeenCalledTimes(1);
  });
});
