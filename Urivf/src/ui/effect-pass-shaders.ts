// SPDX-License-Identifier: BSD-3-Clause
// What a renderer draws around the passes of its effects, and is no effect itself. The palettev
// crate includes the same WGSL files.
import capture from './effects/effect-capture.effect.ts';
import vertex from './effects/effect-vertex.effect.ts';

/** `vertex`: a fullscreen triangle with `uv` bottom-up. */
export const effectVertex = vertex.wgsl;
/** `vertex` and `fragment`: a region of a top-down texture, bottom-up. */
export const effectCapture = capture.wgsl;
