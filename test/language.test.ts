import { describe, expect, it } from 'vitest';
import { languageCode, matchingRadio, titleLanguage } from '../src/yt/language';
import type { Track } from '../src/yt/types';

const track = (id: string, title: string, language?: string): Track => ({ id, title, language, artists: [] });
const unknown = async () => undefined;

describe('radio language matching', () => {
  it('uses the audio language across countries and languages that share a script', async () => {
    const seed = track('s', 'Despacito', 'es-MX');
    const latin = track('a', 'Colombia', 'es-CO');
    const english = track('b', 'Colombia', 'en');
    const portuguese = track('c', 'Colombia', 'pt-BR');
    const ambiguous = track('d', 'Colombia');
    expect(await matchingRadio(seed, [english, latin, portuguese, latin, ambiguous], unknown)).toEqual([latin]);
    expect(languageCode('und')).toBeUndefined();
  });

  it('uses an unambiguous title script when audio metadata is missing', async () => {
    const tamil = track('ta', 'மழை');
    const telugu = track('te', 'పాట');
    const tamilMatch = track('match', 'பாடல்');
    expect(await matchingRadio(tamil, [tamil, telugu, tamilMatch], unknown)).toEqual([tamilMatch]);
    expect(titleLanguage('गीत')).toBeUndefined();
    expect(titleLanguage('東京')).toBeUndefined();
  });

  it('leaves the queue empty for unknown seeds and can match transliterated titles using audio metadata', async () => {
    const seed = track('s', 'Vaseegara');
    const next = track('a', 'Munbe Vaa');
    expect(await matchingRadio(seed, [next], unknown)).toEqual([]);
    expect(await matchingRadio(seed, [next], async () => 'ta')).toEqual([next]);
  });
});
