// SPDX-License-Identifier: BSD-3-Clause
import type { BlendMode } from '@urivf/core/ui/paint';
import type {
  BlurStyle,
  ColorFilterSnapshot,
  ImageFilterSnapshot,
  ShaderSnapshot,
} from '@urivf/core/ui/paint-effects-data';
import type { PaintCommand } from '@urivf/core/ui/types';

/**
 * How the scene builder of the Graphite profile takes a command or a paint effect.
 *
 * - `direct`: it accepts every case.
 * - `partial`: it accepts some cases and refuses the others by name.
 * - `refused`: a frame that needs it fails before reaching the GPU, naming it.
 *
 * Nothing is dropped silently: a refused case fails the frame with the command, the effect,
 * the picture path and the profile. Each table names every member of its union, so a new
 * command or effect does not type-check until it is classified here.
 */
export type GraphiteSupport = 'direct' | 'partial' | 'refused';

export const graphiteCommandSupport: { readonly [Op in PaintCommand['op']]: GraphiteSupport } =
  Object.freeze({
    drawPicture: 'direct',
    clear: 'direct',
    save: 'direct',
    restore: 'direct',
    transform: 'direct',
    clip: 'direct',
    rect: 'direct',
    rrect: 'direct',
    image: 'direct',
    // A paint on a command that saves no layer takes no filter that reads the scene: a bounded
    // blur, a variable blur or a runtime filter. See graphiteImageFilterSupport.
    drawImageRect: 'partial',
    drawImageNine: 'partial',
    drawRect: 'partial',
    drawPaint: 'partial',
    drawOval: 'partial',
    drawRRect: 'partial',
    drawLine: 'partial',
    drawPath: 'partial',
    // Glyphs drawn with a shader that has only WGSL, or with such a filter, are refused.
    paragraph: 'partial',
    // A layer whose own paint has a shader with only WGSL is refused.
    saveLayer: 'partial',
    // An effect with only a WebGL2 artifact is refused.
    saveBackdropFilter: 'partial',
    clipRect: 'direct',
    clipRRect: 'direct',
    clipPath: 'direct',
    drawShadow: 'direct',
  });

export const graphiteShaderSupport: { readonly [Kind in ShaderSnapshot['kind']]: GraphiteSupport } =
  Object.freeze({
    linear: 'direct',
    radial: 'direct',
    sweep: 'direct',
    image: 'direct',
    // SkSL runs in Skia. A shader with only WGSL runs in a pass of its own, which the shape
    // then samples; one that reads an input texture is refused.
    runtime: 'partial',
  });

export const graphiteColorFilterSupport: {
  readonly [Kind in ColorFilterSnapshot['kind']]: GraphiteSupport;
} = Object.freeze({
  colorMode: 'direct',
  colorMatrix: 'direct',
  linearToSrgb: 'direct',
  srgbToLinear: 'direct',
});

export const graphiteImageFilterSupport: {
  readonly [Kind in ImageFilterSnapshot['kind']]: GraphiteSupport;
} = Object.freeze({
  // A bounded blur is a scene effect of a layer or a backdrop, and is refused inside `compose`.
  blur: 'partial',
  dilate: 'direct',
  erode: 'direct',
  matrix: 'direct',
  // Refused around a bounded blur, a runtime filter or a variable blur, and when it nests too
  // deep.
  compose: 'partial',
  colorMode: 'direct',
  colorMatrix: 'direct',
  linearToSrgb: 'direct',
  srgbToLinear: 'direct',
  // SkSL of float uniforms, or WGSL of either payload, on a layer or a backdrop. An effect with
  // a WebGL2 artifact and no WGSL is refused.
  runtimeFilter: 'partial',
  // On a layer or a backdrop.
  variableBlur: 'partial',
});

export const graphiteMaskFilterSupport: { readonly [Style in BlurStyle]: GraphiteSupport } =
  Object.freeze({
    normal: 'direct',
    solid: 'direct',
    outer: 'direct',
    inner: 'direct',
  });

export const graphiteBlendSupport: { readonly [Mode in BlendMode]: GraphiteSupport } =
  Object.freeze({
    clear: 'direct',
    src: 'direct',
    dst: 'direct',
    srcOver: 'direct',
    dstOver: 'direct',
    srcIn: 'direct',
    dstIn: 'direct',
    srcOut: 'direct',
    dstOut: 'direct',
    srcATop: 'direct',
    dstATop: 'direct',
    xor: 'direct',
    plus: 'direct',
    modulate: 'direct',
    screen: 'direct',
    overlay: 'direct',
    darken: 'direct',
    lighten: 'direct',
    colorDodge: 'direct',
    colorBurn: 'direct',
    hardLight: 'direct',
    softLight: 'direct',
    difference: 'direct',
    exclusion: 'direct',
    multiply: 'direct',
    hue: 'direct',
    saturation: 'direct',
    color: 'direct',
    luminosity: 'direct',
  });
