import type { Track } from './types';

export function languageCode(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value)) return;
  try {
    const code = new Intl.Locale(value).language;
    return ['und', 'mul', 'zxx', 'mis'].includes(code) ? undefined : code;
  } catch {
    return undefined;
  }
}

// Match only scripts with a strong association. Shared scripts, including
// Latin, Devanagari, Arabic, Han and Cyrillic, are deliberately inconclusive.
const titleScripts: [RegExp, string][] = [
  [/\p{Script=Tamil}/u, 'ta'],
  [/\p{Script=Telugu}/u, 'te'],
  [/\p{Script=Kannada}/u, 'kn'],
  [/\p{Script=Malayalam}/u, 'ml'],
  [/\p{Script=Gujarati}/u, 'gu'],
  [/\p{Script=Gurmukhi}/u, 'pa'],
  [/\p{Script=Oriya}/u, 'or'],
  [/\p{Script=Sinhala}/u, 'si'],
  [/\p{Script=Hangul}/u, 'ko'],
  [/\p{Script=Hiragana}|\p{Script=Katakana}/u, 'ja'],
  [/\p{Script=Thai}/u, 'th'],
  [/\p{Script=Lao}/u, 'lo'],
  [/\p{Script=Khmer}/u, 'km'],
  [/\p{Script=Georgian}/u, 'ka'],
  [/\p{Script=Armenian}/u, 'hy'],
  [/\p{Script=Greek}/u, 'el'],
];

export function titleLanguage(title: string): string | undefined {
  const matches = titleScripts.filter(([script]) => script.test(title));
  return matches.length === 1 ? matches[0][1] : undefined;
}

export async function matchingRadio(
  seed: Track,
  tracks: Track[],
  audioLanguage: (id: string) => Promise<string | undefined>,
): Promise<Track[]> {
  const language = languageCode(seed.language) ?? await audioLanguage(seed.id) ?? titleLanguage(seed.title);
  if (!language) return [];
  const selected = new Set<string>();
  const byId = new Map(tracks.map((track) => [track.id, track]));
  let lookups = 0;
  const candidates = [...byId.values()].filter((track) => track.id !== seed.id);
  for (let offset = 0; offset < candidates.length; offset += 3) {
    await Promise.all(candidates.slice(offset, offset + 3).map(async (track) => {
      const listed = languageCode(track.language);
      const hinted = titleLanguage(track.title);
      const check = !listed && !hinted && lookups < 9;
      if (check) lookups++;
      const actual = listed ?? (check ? await audioLanguage(track.id) : undefined) ?? hinted;
      if (actual === language) selected.add(track.id);
    }));
  }
  return candidates.filter((track) => selected.has(track.id));
}
