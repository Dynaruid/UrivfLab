// SPDX-License-Identifier: BSD-3-Clause

// The full Korean face in Flutter Web's Google Fonts fallback catalog.
const url =
  'https://fonts.gstatic.com/s/notosanskr/v39/PbyxFmXiEBPT4ITbgNA5Cgms3VYcOA-vvnIzzuoyeLHq8H4hfeE.woff2';
const integrity = 'sha256-sCGQpHllw/DhFBk/0kaPteh8aBoLfhGU+IRkKPW75J0=';

export const koreanWebFallbackFont = {
  unicodeRanges: [
    [0x1100, 0x11ff], // Hangul Jamo
    [0x3130, 0x318f], // Hangul Compatibility Jamo
    [0xa960, 0xa97f], // Hangul Jamo Extended-A
    [0xac00, 0xd7ff], // Hangul Syllables and Jamo Extended-B
    [0xffa0, 0xffdc], // Halfwidth Hangul
  ],
  async load(signal: AbortSignal) {
    const response = await fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      integrity,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    if (!response.ok) throw new Error('Korean Web fallback font HTTP ' + response.status);
    return { family: 'Noto Sans KR', bytes: new Uint8Array(await response.arrayBuffer()) };
  },
} as const;
