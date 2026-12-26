// SPDX-License-Identifier: BSD-3-Clause
/**
 * What the femtovg renderer draws beside shapes, images, clips, layers and shadows. The browser
 * tests run the parts that need more once it is `true` here, and print which they left out.
 * Until then they check that a frame with text is refused before the GPU: `rust/draws.rs`
 * refuses it.
 */
export const femtovgDraws = Object.freeze({
  text: false,
  /** Backdrops, filtered layers, app effects and captures. */
  effects: false,
});

/** Says on the console what a test leaves out. */
export function leftOut(name, parts) {
  const missing = Object.entries(parts).filter(([, need]) => !femtovgDraws[need]);
  for (const [part, need] of missing)
    console.log(`left out of ${name}: ${part} (femtovg does not draw ${need} yet)`);
}
