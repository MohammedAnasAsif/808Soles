import { useLibrary, type UserPlaylist } from './library';
import { safeImage } from '../lib/nav';
import { languageCode } from '../yt/language';
import type { ArtistRef, Card, Track } from '../yt/types';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid library backup.');
  return value as Record<string, unknown>;
}

function list<T>(value: unknown, parse: (entry: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error('Invalid library backup.');
  return value.map(parse);
}

function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid library backup.');
  return value;
}

function optional(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function ref(value: unknown): ArtistRef {
  const entry = record(value);
  return { name: string(entry.name), id: optional(entry.id) };
}

function track(value: unknown): Track {
  const entry = record(value);
  const id = string(entry.id);
  if (!/^[a-zA-Z0-9_-]{11}$/.test(id)) throw new Error('Invalid track ID.');
  return {
    id,
    title: string(entry.title),
    artists: list(entry.artists, ref),
    album: entry.album ? ref(entry.album) : undefined,
    duration: typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration > 0 ? entry.duration : undefined,
    thumb: safeImage(optional(entry.thumb)),
    language: languageCode(entry.language),
    explicit: entry.explicit === true,
    isVideo: entry.isVideo === true,
  };
}

function card(kind: Card['kind'], value: unknown): Card {
  const entry = record(value);
  if (entry.kind !== kind) throw new Error('Invalid saved collection.');
  return { kind, id: string(entry.id), title: string(entry.title), subtitle: optional(entry.subtitle), thumb: safeImage(optional(entry.thumb)) };
}

function playlist(value: unknown): UserPlaylist {
  const entry = record(value);
  return {
    id: string(entry.id),
    name: string(entry.name),
    tracks: list(entry.tracks, track),
    createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
    updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
  };
}

function merge<T extends { id: string }>(local: T[], incoming: T[]): T[] {
  const entries = new Map(local.map((item) => [item.id, item]));
  for (const item of incoming) if (!entries.has(item.id)) entries.set(item.id, item);
  return [...entries.values()];
}

export function exportLibrary(): string {
  const { liked, albums, playlists, artists, mine } = useLibrary.getState();
  return JSON.stringify({ format: '808soles-library', version: 1, liked, albums, playlists, artists, mine }, null, 2);
}

export function importLibrary(text: string) {
  if (text.length > 10 * 1024 * 1024) throw new Error('Library backup is too large.');
  const backup = record(JSON.parse(text));
  if (backup.format !== '808soles-library' || backup.version !== 1) throw new Error('Unsupported library backup.');
  const liked = list(backup.liked, track);
  const albums = list(backup.albums, (value) => card('album', value));
  const playlists = list(backup.playlists, (value) => card('playlist', value));
  const artists = list(backup.artists, (value) => card('artist', value));
  const mine = list(backup.mine, playlist);
  useLibrary.setState((state) => ({
    liked: merge(state.liked, liked),
    albums: merge(state.albums, albums),
    playlists: merge(state.playlists, playlists),
    artists: merge(state.artists, artists),
    mine: merge(state.mine, mine),
  }));
}
