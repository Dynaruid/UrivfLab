// SPDX-License-Identifier: BSD-3-Clause
// Recording an ImageFilter only needs these two sources, independently of the renderer.
import boundedBlur from './effects/bounded-blur.effect.ts';
import identity from './effects/passthrough.effect.ts';

export const boundedBlurSource = boundedBlur.skia.source;
export const passthrough = identity.skia.source;
