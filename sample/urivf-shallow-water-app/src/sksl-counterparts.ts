// SPDX-License-Identifier: BSD-3-Clause
// The WGSL counterparts of the SkSL paints, which renderers without SkSL run instead. The build
// writes their modules from assets/shaders/{sand,float,seabed}.wgsl.

/** float.sksl: radius, kind, rotation, lamp power. */
export { default as floatCounterpart } from './effects/float.effect.ts';
/** sand.sksl, which takes no uniforms. */
export { default as sandCounterpart } from './effects/sand.effect.ts';
/** seabed.sksl: diameter, valve flag, open flag. */
export { default as seabedCounterpart } from './effects/seabed.effect.ts';
