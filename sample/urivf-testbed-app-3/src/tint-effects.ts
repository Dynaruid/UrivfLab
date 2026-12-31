// SPDX-License-Identifier: BSD-3-Clause
import type { EffectAsset } from '@urivf/core/ui/image-filter';
import tint from '../assets/shaders/tint/effect.json';

/**
 * The WGSL tint the backdrop runs, with three parameter rows. `urivf-wgsl compile` writes it from
 * tools/Urivf.Wgsl/examples/tint.wgsl.
 */
export const tintEffect = tint as EffectAsset;
/**
 * The WGSL counterpart of tint.sksl, which renderers without SkSL run instead. The build writes
 * its module from assets/shaders/tint-counterpart.wgsl.
 */
export { default as tintCounterpart } from './effects/tint-counterpart.effect.ts';
