// SPDX-License-Identifier: BSD-3-Clause
// Skia's paints for the paints of a frame, with the values CanvasKit is given for the Ganesh
// renderer (`engine/skia-web/src/paint-effects.ts`).
import { blendModes } from '@urivf/core/ui/paint';
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import {
  blurStyles,
  filterQualities,
  planeMatrix,
  tileModes,
} from '@urivf/core/ui/paint-effects-data';
import type {
  ColorFilterSnapshot,
  FilterQuality,
  ImageFilterSnapshot,
  ShaderSnapshot,
} from '@urivf/core/ui/paint-effects-data';
import type { ResourceId } from '@urivf/core/ui/types';
import type { Skia } from './skia.ts';

const invert = [-1, 0, 0, 0, 1, 0, -1, 0, 0, 1, 0, 0, -1, 0, 1, 0, 0, 0, 1, 0];

/** `filter, mipmap, B, C` as the image exports take them; a negative filter is a cubic. */
export function sampling(quality: FilterQuality): readonly [number, number, number, number] {
  switch (quality) {
    case 'none':
      return [0, 0, 0, 0];
    case 'low':
      return [1, 0, 0, 0];
    case 'medium':
      return [1, 2, 0, 0];
    default:
      // Mitchell, as CanvasKit is asked for.
      return [-1, 0, 1 / 3, 1 / 3];
  }
}

/** An ARGB color as Skia's four floats. */
export function rgba(color: number): readonly [number, number, number, number] {
  return [
    ((color >>> 16) & 255) / 255,
    ((color >>> 8) & 255) / 255,
    (color & 255) / 255,
    (color >>> 24) / 255,
  ];
}

/** What a paint of a frame needs from the surface that draws it. */
export interface PaintSources {
  /** The store handle of an image a shader draws, and whether its mipmaps are read. */
  image(resource: ResourceId, mipmapped: boolean): number;
  /** The compiled runtime effect of SkSL the surface keeps. */
  effect(source: string, internal?: boolean): RuntimeProgram;
}

/** A runtime effect the surface keeps compiled, and how many floats it takes. */
export interface RuntimeProgram {
  readonly pointer: number;
  readonly floats: number;
}

/**
 * Native objects made for one drawing, given up together. Skia's paints and filters keep
 * references of their own, so the frame's go as soon as it is recorded.
 */
export class Arena {
  private readonly pointers: number[] = [];
  constructor(readonly skia: Skia) {}

  take(pointer: number): number {
    this.pointers.push(pointer);
    return pointer;
  }

  dispose(): void {
    const errors: unknown[] = [];
    for (let index = this.pointers.length - 1; index >= 0; index--)
      try {
        this.skia.drop(this.pointers[index]!);
      } catch (error) {
        errors.push(error);
      }
    this.pointers.length = 0;
    if (errors.length) throw errors[0];
  }
}

function tile(name: (typeof tileModes)[number]): number {
  return tileModes.indexOf(name);
}

/** Nothing for a filter that changes nothing, as a blend that keeps the destination. */
function colorFilter(arena: Arena, filter: ColorFilterSnapshot): number {
  const { skia } = arena,
    { m } = skia;
  let made: number;
  switch (filter.kind) {
    case 'colorMode':
      made = m._sk_color_filter_blend(...rgba(filter.color), blendModes.indexOf(filter.blendMode));
      break;
    case 'colorMatrix':
      made = m._sk_color_filter_matrix(
        skia.floats(filter.matrix.map((value, index) => (index % 5 === 4 ? value / 255 : value))),
      );
      break;
    case 'linearToSrgb':
      made = m._sk_color_filter_builtin(1);
      break;
    case 'srgbToLinear':
      made = m._sk_color_filter_builtin(2);
      break;
  }
  return made ? arena.take(skia.own('ref', made, 'color filter')) : 0;
}

/**
 * The image filter Skia runs itself. Zero for one that changes nothing, as a blur of zero, and
 * for a filter the surface runs as a scene effect, which never reaches here.
 */
export function imageFilter(arena: Arena, filter: ImageFilterSnapshot, dynamic = 3): number {
  const { skia } = arena,
    { m } = skia;
  let made = 0;
  switch (filter.kind) {
    case 'runtimeFilter':
    case 'variableBlur':
      return 0;
    case 'blur':
      if (filter.bounds) return 0;
      made = m._sk_image_filter_blur(
        filter.sigmaX,
        filter.sigmaY,
        filter.tileMode === null ? dynamic : tile(filter.tileMode),
        0,
      );
      break;
    case 'dilate':
    case 'erode':
      made = m._sk_image_filter_morphology(
        filter.kind === 'erode' ? 1 : 0,
        filter.radiusX,
        filter.radiusY,
        0,
      );
      break;
    case 'matrix':
      // `filterQualities` in the order of the export's samplings: nearest, linear, mipmaps,
      // Mitchell.
      made = m._sk_image_filter_matrix_transform(
        skia.floats(planeMatrix(filter.matrix)),
        filterQualities.indexOf(filter.filterQuality),
        0,
      );
      break;
    case 'compose': {
      const outer = imageFilter(arena, filter.outer, 0),
        inner = imageFilter(arena, filter.inner, 0);
      if (!outer || !inner) return outer || inner;
      made = m._sk_image_filter_compose(outer, inner);
      break;
    }
    default: {
      const color = colorFilter(arena, filter);
      if (!color) return 0;
      made = m._sk_image_filter_color_filter(color, 0);
    }
  }
  return made ? arena.take(skia.own('ref', made, 'image filter')) : 0;
}

function shader(
  arena: Arena,
  value: ShaderSnapshot,
  quality: FilterQuality,
  sources: PaintSources,
): number {
  const { skia } = arena,
    { m } = skia;
  if (value.kind === 'runtime') {
    const effect = sources.effect(value.source);
    if (effect.floats !== value.uniforms.length)
      throw new PaintError(
        `Runtime effect expects ${effect.floats} float values, received ${value.uniforms.length}`,
      );
    return arena.take(
      skia.own(
        'ref',
        m._sk_runtime_effect_make_shader(
          effect.pointer,
          skia.floats(value.uniforms),
          value.uniforms.length,
          0,
          0,
          0,
        ),
        'runtime shader',
      ),
    );
  }
  if (value.kind === 'image') {
    const own = value.filterQuality ?? quality;
    const handle = sources.image(value.image, own === 'medium');
    const made = m._sk_image_make_shader(
      handle,
      tile(value.tileModeX),
      tile(value.tileModeY),
      ...sampling(own),
      skia.floats(planeMatrix(value.matrix)),
    );
    if (!made) throw new PaintError('image shader Skia cannot draw');
    return arena.take(skia.own('ref', made, 'image shader'));
  }
  const p = value.points,
    colors = skia.floats(value.colors.flatMap(rgba)),
    stops = value.stops ? skia.floats(value.stops) : 0,
    count = value.colors.length,
    mode = tile(value.tileMode),
    local = value.matrix ? skia.floats(planeMatrix(value.matrix)) : 0;
  let made: number;
  switch (value.kind) {
    case 'linear':
      made = m._sk_shader_linear_gradient(
        p[0]!,
        p[1]!,
        p[2]!,
        p[3]!,
        colors,
        stops,
        count,
        mode,
        local,
      );
      break;
    case 'radial':
      made =
        p[0] === p[3] && p[1] === p[4] && p[2] === 0
          ? m._sk_shader_radial_gradient(p[3]!, p[4]!, p[5]!, colors, stops, count, mode, local)
          : m._sk_shader_conical_gradient(
              p[0]!,
              p[1]!,
              p[2]!,
              p[3]!,
              p[4]!,
              p[5]!,
              colors,
              stops,
              count,
              mode,
              local,
            );
      break;
    case 'sweep':
      // The export takes radians, as the frame gives them.
      made = m._sk_shader_sweep_gradient(
        p[0]!,
        p[1]!,
        p[2]!,
        p[3]!,
        colors,
        stops,
        count,
        mode,
        local,
      );
      break;
  }
  if (!made) throw new PaintError('gradient Skia cannot draw');
  return arena.take(skia.own('ref', made, 'gradient'));
}

/** A paint Skia cannot be given. Staging tells it as a refused frame. */
export class PaintError extends Error {}

/**
 * The Skia paint of `value`, without its image filter: what a filter applies to is the
 * command's to say. A runtime shader that is a GPU program reference is left out too.
 */
export function nativePaint(arena: Arena, value: PaintSnapshot, sources: PaintSources): number {
  const { skia } = arena,
    { m } = skia;
  const paint = arena.take(skia.own('paint', m._sk_paint_new(), 'paint'));
  m._sk_paint_set_color(paint, ...rgba(value.color));
  m._sk_paint_set_anti_alias(paint, value.isAntiAlias ? 1 : 0);
  m._sk_paint_set_style(paint, value.style === 'stroke' ? 1 : 0);
  m._sk_paint_set_stroke_width(paint, value.strokeWidth);
  m._sk_paint_set_stroke_miter(paint, value.strokeMiterLimit);
  m._sk_paint_set_stroke_cap(
    paint,
    value.strokeCap === 'butt' ? 0 : value.strokeCap === 'round' ? 1 : 2,
  );
  m._sk_paint_set_stroke_join(
    paint,
    value.strokeJoin === 'miter' ? 0 : value.strokeJoin === 'round' ? 1 : 2,
  );
  m._sk_paint_set_blend_mode(paint, blendModes.indexOf(value.blendMode));
  if (value.dither) m._sk_paint_set_dither(paint, 1);
  if (
    value.shader &&
    !(value.shader.kind === 'runtime' && (value.shader.gpu !== undefined || !value.shader.source))
  )
    m._sk_paint_set_shader(
      paint,
      shader(arena, value.shader, value.filterQuality ?? 'none', sources),
    );
  let filter = value.colorFilter ? colorFilter(arena, value.colorFilter) : 0;
  if (value.invertColors) {
    const inversion = arena.take(
      skia.own('ref', m._sk_color_filter_matrix(skia.floats(invert)), 'color filter'),
    );
    filter = filter
      ? arena.take(skia.own('ref', m._sk_color_filter_compose(inversion, filter), 'color filter'))
      : inversion;
  }
  if (filter) m._sk_paint_set_color_filter(paint, filter);
  if (value.maskFilter)
    m._sk_paint_set_mask_filter(
      paint,
      arena.take(
        skia.own(
          'ref',
          m._sk_mask_filter_blur(
            blurStyles.indexOf(value.maskFilter.style),
            value.maskFilter.sigma,
            1,
          ),
          'mask filter',
        ),
      ),
    );
  return paint;
}
