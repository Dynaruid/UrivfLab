// SPDX-License-Identifier: BSD-3-Clause
// Compiled by `urivf-wgsl compile` from tools/Urivf.Wgsl/examples/tint.wgsl and
// assets/shaders/tint-counterpart.wgsl: WGSL for WebGPU renderers with its WebGL2 translation.
import type { EffectAsset } from '@urivf/core/ui/image-filter';
import counterpart from '../assets/shaders/tint-counterpart/effect.json';
import tint from '../assets/shaders/tint/effect.json';

/** The WGSL tint the backdrop runs, with three parameter rows. */
export const tintEffect = tint as EffectAsset;
/** The WGSL counterpart of tint.sksl, which renderers without SkSL run instead. */
export const tintCounterpart = counterpart as EffectAsset;
