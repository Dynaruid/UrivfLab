// SPDX-License-Identifier: BSD-3-Clause
// Compiled by `urivf-wgsl compile` from assets/shaders/{sand,float,seabed}.wgsl: the WGSL
// counterparts of the SkSL paints, which renderers without SkSL run instead.
import type { EffectAsset } from '@urivf/core/ui/image-filter';
import float from '../assets/shaders/float/effect.json';
import sand from '../assets/shaders/sand/effect.json';
import seabed from '../assets/shaders/seabed/effect.json';

/** sand.sksl, which takes no uniforms. */
export const sandCounterpart = sand as EffectAsset;
/** float.sksl: radius, kind, rotation, lamp power. */
export const floatCounterpart = float as EffectAsset;
/** seabed.sksl: diameter, valve flag, open flag. */
export const seabedCounterpart = seabed as EffectAsset;
