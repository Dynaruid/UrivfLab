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
 * How the scene builder of the palettev profiles takes a command or a paint effect.
 *
 * - `direct`: it accepts every case.
 * - `partial`: it accepts some cases and refuses the others by name.
 * - `refused`: a frame that needs it fails before reaching the GPU, naming it.
 *
 * Nothing is dropped silently: a refused case fails the frame with the command, the effect,
 * the picture path and the profile. Each table names every member of its union, so a new
 * command or effect does not type-check until it is classified here, and the Rust scene
 * builder's tests hold its own table to this one.
 */
export type PalettevSupport = 'direct' | 'partial' | 'refused';

export const palettevCommandSupport: { readonly [Op in PaintCommand['op']]: PalettevSupport } =
  Object.freeze({
    drawPicture: 'direct',
    // A later translucent clear replaces pixels inside the active clip.
    clear: 'direct',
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
    // Glyphs of the fonts the layout chose. A perspective matrix is refused, and so is a
    // foreground or background paint with a shader, a filter or a blend mode.
    paragraph: 'partial',
    drawRect: 'partial',
    drawPaint: 'partial',
    drawOval: 'partial',
    drawRRect: 'partial',
    drawLine: 'partial',
    // Layers with a color filter, shader or mask are refused, and those with an image filter
    // `palettevImageFilterSupport` refuses.
    saveLayer: 'partial',
    // Translucent unbounded blur, color matrix and their compositions include children in
    // the layer. Nested reads and destructive restores use an isolated target.
    // Bounded effects mix only the filter. See palettevImageFilterSupport for filter limits.
    saveBackdropFilter: 'partial',
    // General nonzero difference clips use a coverage mask. Perspective is refused.
    clipRect: 'partial',
    clipRRect: 'partial',
    drawPath: 'partial',
    // Rounded rectangles and circles cast box gradients that follow Ganesh's falloff, other
    // paths draw in a blur layer. Under a perspective matrix it is refused.
    drawShadow: 'partial',
    clipPath: 'partial',
  });

export const palettevShaderSupport: { readonly [Kind in ShaderSnapshot['kind']]: PalettevSupport } =
  Object.freeze({
    // Only the clamp tile mode is drawn. A perspective matrix is refused.
    linear: 'partial',
    radial: 'partial',
    sweep: 'partial',
    // Image colors are filtered on the texture before tiling. The mirror and decal tile modes
    // and perspective are refused.
    image: 'partial',
    // Runtime shader paints render WGSL on local axes before the shape samples it.
    // Affine rotations use local coordinates. Missing WGSL, color filters and singular transforms fail.
    runtime: 'partial',
  });

/** Solid colors and stops fold the filter in. Image draws and image shaders use
 * offscreen textures for all tint modes, matrices, gamma and inversion. */
export const palettevColorFilterSupport: {
  readonly [Kind in ColorFilterSnapshot['kind']]: PalettevSupport;
} = Object.freeze({
  colorMode: 'partial',
  colorMatrix: 'partial',
  linearToSrgb: 'partial',
  srgbToLinear: 'partial',
});

export const palettevImageFilterSupport: {
  readonly [Kind in ImageFilterSnapshot['kind']]: PalettevSupport;
} = Object.freeze({
  // palettev blurs a layer itself; a backdrop blur, a bounded blur and a blur a backdrop inside
  // the layer reads run as effect passes. A bounded blur inside `compose` is refused.
  blur: 'partial',
  dilate: 'partial',
  erode: 'partial',
  // A backdrop or a layer is drawn again through an affine matrix, as a magnifier and a
  // stretched list do. A matrix with perspective and one inside `compose` are refused.
  matrix: 'partial',
  // Chains of unbounded blurs, morphology and color filters, inner first.
  compose: 'partial',
  // Only srcOver with the supplied color as source.
  colorMode: 'partial',
  colorMatrix: 'partial',
  linearToSrgb: 'partial',
  srgbToLinear: 'partial',
  // Effects with a WGSL program; SkSL or a WebGL2 artifact alone is refused.
  runtimeFilter: 'partial',
  // Gaussian passes along and across the ramp. `full` blurs the captured pixels and `quarter`
  // a quarter-size copy; the other qualities add both where the device sigma passes from 4 to
  // 8, so `dualKawase` draws Gaussian levels in place of its pyramid. A layer's own filter
  // has one level. Inside `compose` it is refused.
  variableBlur: 'partial',
});

/** Execution of accepted cases. All WGSL passes require a positive uniform scale
 * without rotation. A zero radius skips that axis. Matrix resampling uses palettev.
 */
export const palettevImageFilterExecution: {
  readonly [Kind in ImageFilterSnapshot['kind']]: 'palettev' | 'wgsl' | 'palettev-or-wgsl';
} = Object.freeze({
  blur: 'palettev-or-wgsl',
  dilate: 'wgsl',
  erode: 'wgsl',
  matrix: 'palettev',
  compose: 'wgsl',
  colorMode: 'wgsl',
  colorMatrix: 'wgsl',
  linearToSrgb: 'wgsl',
  srgbToLinear: 'wgsl',
  runtimeFilter: 'wgsl',
  variableBlur: 'wgsl',
});

/**
 * Blurs draw for solid paints, each in a blur layer. `solid`, `outer` and `inner` keep the shape
 * with its blur, the blur outside it or the blur inside it. Shader paints are refused, and so
 * is a destructive blend. Only a normal blur of a filled rectangle, rounded rectangle or circle
 * accepts other non-srcOver modes.
 */
export const palettevMaskFilterSupport: { readonly [Style in BlurStyle]: PalettevSupport } =
  Object.freeze({
    normal: 'partial',
    solid: 'partial',
    outer: 'partial',
    inner: 'partial',
  });

/** Destructive draws use separate destination, ink and shape coverage textures.
 * Combining them with a blur mask remains unsupported. */
export const palettevBlendSupport: { readonly [Mode in BlendMode]: PalettevSupport } =
  Object.freeze({
    clear: 'partial',
    src: 'partial',
    dst: 'direct',
    srcOver: 'direct',
    dstOver: 'direct',
    srcIn: 'partial',
    dstIn: 'partial',
    srcOut: 'partial',
    dstOut: 'direct',
    srcATop: 'direct',
    dstATop: 'partial',
    xor: 'direct',
    plus: 'direct',
    modulate: 'partial',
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
