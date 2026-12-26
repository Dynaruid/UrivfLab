// SPDX-License-Identifier: BSD-3-Clause
/**
 * What the femtovg renderer draws beside a clear and shapes of one color. The browser tests run
 * the parts that need more once it is `true` here, print which they left out, and until then
 * check that such a frame is refused before the GPU. `rust/draws.rs` refuses them.
 */
export const femtovgDraws = Object.freeze({
  /** Gradients, images, blend modes, every clip, layers and shadows. */
  brushes: false,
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
