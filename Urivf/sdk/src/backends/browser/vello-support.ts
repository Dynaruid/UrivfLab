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
 * How the Vello profiles draw a command or a paint effect.
 *
 * - `direct`: Vello draws every case.
 * - `raster`: Vello draws pixels CanvasKit drew on the CPU, as for paragraphs.
 * - `partial`: Vello draws the cases its scene builder accepts and refuses the others by name.
 * - `refused`: a frame that needs it fails before reaching the GPU, naming it.
 *
 * Nothing is dropped silently: a refused case fails the frame with the command, the effect,
 * the picture path and the profile. Each table names every member of its union, so a new
 * command or effect does not type-check until it is classified here, and the Rust scene
 * builder's tests hold its own table to this one.
 */
export type VelloSupport = 'direct' | 'raster' | 'partial' | 'refused';

export const velloCommandSupport: { readonly [Op in PaintCommand['op']]: VelloSupport } =
  Object.freeze({
    drawPicture: 'direct',
    // A translucent clear after a draw would need a destructive blend mode.
    clear: 'partial',
    save: 'direct',
    restore: 'direct',
    // A perspective matrix is refused.
    transform: 'partial',
    clip: 'direct',
    rect: 'direct',
    rrect: 'direct',
    image: 'partial',
    drawImageRect: 'partial',
    drawImageNine: 'partial',
    paragraph: 'raster',
    drawRect: 'partial',
    drawPaint: 'partial',
    drawOval: 'partial',
    drawRRect: 'partial',
    drawLine: 'partial',
    // Layers with a color filter, shader or mask are refused, and those with an image filter
    // `velloImageFilterSupport` refuses.
    saveLayer: 'partial',
    // Translucent unbounded blur, color matrix and their compositions include children in
    // the layer. Nested reads use an isolated target. Destructive restore blends are refused.
    // Bounded effects mix only the filter. See velloImageFilterSupport for filter limits.
    saveBackdropFilter: 'partial',
    // Difference clips of a path are refused.
    clipRect: 'partial',
    clipRRect: 'partial',
    drawPath: 'partial',
    // Rounded rectangles and circles are blurred analytically, other paths in a blur layer;
    // under a perspective matrix it is refused.
    drawShadow: 'partial',
    clipPath: 'partial',
  });

export const velloShaderSupport: { readonly [Kind in ShaderSnapshot['kind']]: VelloSupport } =
  Object.freeze({
    // Gradients with the decal tile mode or a perspective matrix are refused.
    linear: 'partial',
    radial: 'partial',
    sweep: 'partial',
    // Image shaders with a color filter or a perspective matrix are refused.
    image: 'partial',
    // SkSL with a WGSL counterpart runs it in a pass of its own, which the draw fills with;
    // SkSL alone, a color filter or a rotated transform is refused.
    runtime: 'partial',
  });

/** Color filters fold into solid colors and gradient stops; on images they are refused. */
export const velloColorFilterSupport: {
  readonly [Kind in ColorFilterSnapshot['kind']]: VelloSupport;
} = Object.freeze({
  colorMode: 'partial',
  colorMatrix: 'partial',
  linearToSrgb: 'partial',
  srgbToLinear: 'partial',
});

export const velloImageFilterSupport: {
  readonly [Kind in ImageFilterSnapshot['kind']]: VelloSupport;
} = Object.freeze({
  // Vello blurs a layer itself; a backdrop blur, a bounded blur and a blur a backdrop inside
  // the layer reads run as effect passes. A bounded blur inside `compose` is refused.
  blur: 'partial',
  dilate: 'refused',
  erode: 'refused',
  // A backdrop is drawn again through an affine matrix, as a magnifier does. A matrix with
  // perspective, one on a layer's own content and one inside `compose` are refused.
  matrix: 'partial',
  // Chains of blurs and color matrices.
  compose: 'partial',
  colorMode: 'refused',
  colorMatrix: 'partial',
  linearToSrgb: 'refused',
  srgbToLinear: 'refused',
  // Effects with a WGSL program (or a WebGL2 one on WebGL2); SkSL alone is refused.
  runtimeFilter: 'partial',
  // Gaussian passes along and across the ramp. `full` blurs the captured pixels and `quarter`
  // a quarter-size copy; the other qualities add both where the device sigma passes from 4 to
  // 8, so `dualKawase` draws Gaussian levels in place of its pyramid. A layer's own filter
  // has one level. Inside `compose` it is refused.
  variableBlur: 'partial',
});

/**
 * Blurs draw for solid paints: analytically for rectangles, rounded rectangles and circles,
 * in a blur layer for other shapes and strokes. `solid`, `outer` and `inner` keep the shape
 * with its blur, the blur outside it or the blur inside it. Shader paints are refused, and so
 * is a blend mode other than srcOver on every blur but an analytic normal one.
 */
export const velloMaskFilterSupport: { readonly [Style in BlurStyle]: VelloSupport } =
  Object.freeze({
    normal: 'partial',
    solid: 'partial',
    outer: 'partial',
    inner: 'partial',
  });

/** Vello cannot draw the modes that clear what lies outside the drawn shape. */
export const velloBlendSupport: { readonly [Mode in BlendMode]: VelloSupport } = Object.freeze({
  clear: 'refused',
  src: 'refused',
  dst: 'direct',
  srcOver: 'direct',
  dstOver: 'direct',
  srcIn: 'refused',
  dstIn: 'refused',
  srcOut: 'refused',
  dstOut: 'direct',
  srcATop: 'direct',
  dstATop: 'refused',
  xor: 'direct',
  plus: 'direct',
  modulate: 'refused',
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
