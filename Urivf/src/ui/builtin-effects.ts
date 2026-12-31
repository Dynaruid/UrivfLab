// SPDX-License-Identifier: BSD-3-Clause
import blurResampleEffect from './effects/blur-resample.effect.ts';
import boundedBlurEffect from './effects/bounded-blur.effect.ts';
import colorFilterEffect from './effects/color-filter.effect.ts';
import colorMatrixEffect from './effects/color-matrix.effect.ts';
import gaussianBlurEffect from './effects/gaussian-blur.effect.ts';
import morphologyEffect from './effects/morphology.effect.ts';
import variableBlurEffect from './effects/variable-blur.effect.ts';
import { encodeGpuEffect } from './webgl2-effect.ts';

/**
 * The SDK's own effects as renderers without SkSL run them: identity and encoded
 * `GpuEffectProgram`. The palettev scene builder runs bounded blurs, Gaussian blur passes, color
 * matrices, variable blur, morphology and color filters by these identities. Float counts are the
 * values it passes each.
 */
export const builtinEffectPrograms: readonly (readonly [id: number, program: string])[] =
  Object.freeze([
    Object.freeze([1, encodeGpuEffect(boundedBlurEffect, 9)] as const),
    Object.freeze([2, encodeGpuEffect(gaussianBlurEffect, 2)] as const),
    Object.freeze([3, encodeGpuEffect(colorMatrixEffect, 20)] as const),
    Object.freeze([4, encodeGpuEffect(variableBlurEffect, 15)] as const),
    Object.freeze([5, encodeGpuEffect(blurResampleEffect, 11)] as const),
    Object.freeze([6, encodeGpuEffect(morphologyEffect, 3)] as const),
    Object.freeze([7, encodeGpuEffect(colorFilterEffect, 5)] as const),
  ]);

/** App effect programs take identities from here up. */
export const firstAppEffectProgram = 16;
