// SPDX-License-Identifier: BSD-3-Clause
// Ganesh and Graphite compile the same SkSL from Core's embedded assets.
import backdrop from './effects/backdrop-mix.effect.ts';
import blurResample from '../../assets/shaders/blur_resample.sksl';
import gaussianPass from '../../assets/shaders/variable_blur.sksl';
import mixLevelsPass from '../../assets/shaders/variable_blur_mix.sksl';
import ramp from '../../assets/shaders/variable_blur_ramp.sksl';

export { boundedBlurSource, passthrough } from './image-filter-shaders.ts';
export const backdropMix = backdrop.skia.source;
export const resample = blurResample;
export const gaussian = ramp + '\n' + gaussianPass;
export const mixLevels = ramp + '\n' + mixLevelsPass;

/** Reconstruction ends at half resolution for depth 2 and quarter resolution thereafter. */
export const kawaseSigmas = [0, 2, 3.5824, 7.1995, 15.2698, 30.9597, 62.1276, 124.3597] as const;
