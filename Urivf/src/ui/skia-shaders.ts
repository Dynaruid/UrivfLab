// SPDX-License-Identifier: BSD-3-Clause
// Ganesh and Graphite compile the same SkSL, which the build writes from Core's WGSL.
import backdrop from './effects/backdrop-mix.effect.ts';
import blurResample from './effects/skia-blur-resample.effect.ts';
import gaussianPass from './effects/skia-variable-blur.effect.ts';
import mixLevelsPass from './effects/variable-blur-mix.effect.ts';

export { boundedBlurSource, passthrough } from './image-filter-shaders.ts';
export const backdropMix = backdrop.skia.source;
export const resample = blurResample.skia.source;
export const gaussian = gaussianPass.skia.source;
export const mixLevels = mixLevelsPass.skia.source;

/** Reconstruction ends at half resolution for depth 2 and quarter resolution thereafter. */
export const kawaseSigmas = [0, 2, 3.5824, 7.1995, 15.2698, 30.9597, 62.1276, 124.3597] as const;
