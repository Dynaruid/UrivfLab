// SPDX-License-Identifier: BSD-3-Clause
// What a frame with scene effects draws through besides its canvas: surfaces of layers drawn
// apart, images of what was drawn, and the textures WGSL passes read and write. All of it
// lasts until the frame is submitted, and is given up together then.
import { sampling } from './paint.ts';
import type { GpuTexture } from './gpu.ts';
import type { Passes } from './passes.ts';
import type { Skia } from './skia.ts';

/** A 3x3 matrix, row by row. */
export type Matrix = readonly number[];

export const identity3: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** The transform that does `b`, then `a`. */
export function multiply3(a: Matrix, b: Matrix): number[] {
  const out: number[] = [];
  for (let row = 0; row < 3; row++)
    for (let column = 0; column < 3; column++)
      out[row * 3 + column] =
        a[row * 3]! * b[column]! +
        a[row * 3 + 1]! * b[3 + column]! +
        a[row * 3 + 2]! * b[6 + column]!;
  return out;
}

export function invert3(m: Matrix): number[] | undefined {
  const [a, b, c, d, e, f, g, h, i] = m as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const A = e * i - f * h,
    B = f * g - d * i,
    C = d * h - e * g;
  const determinant = a * A + b * B + c * C;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-30) return undefined;
  const s = 1 / determinant;
  const out = [
    A * s,
    (c * h - b * i) * s,
    (b * f - c * e) * s,
    B * s,
    (a * i - c * g) * s,
    (c * d - a * f) * s,
    C * s,
    (b * g - a * h) * s,
    (a * e - b * d) * s,
  ];
  return out.every(Number.isFinite) ? out : undefined;
}

export const translate3 = (x: number, y: number): number[] => [1, 0, x, 0, 1, y, 0, 0, 1];
export const scale3 = (x: number, y: number): number[] => [x, 0, 0, 0, y, 0, 0, 0, 1];

export function map3(m: Matrix, x: number, y: number): readonly [number, number] {
  const w = m[6]! * x + m[7]! * y + m[8]!;
  return [(m[0]! * x + m[1]! * y + m[2]!) / w, (m[3]! * x + m[4]! * y + m[5]!) / w];
}

/** Whole pixels of a surface: `right` and `bottom` are the first ones outside. */
export interface Area {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The pixels a rectangle of local space covers, widened by `padding` of its units. */
export function areaOf(matrix: Matrix, bounds: Bounds, padding: number): Area {
  const x0 = bounds.x - padding,
    y0 = bounds.y - padding,
    x1 = bounds.x + bounds.width + padding,
    y1 = bounds.y + bounds.height + padding;
  const points = [
    map3(matrix, x0, y0),
    map3(matrix, x1, y0),
    map3(matrix, x1, y1),
    map3(matrix, x0, y1),
  ];
  const xs = points.map((point) => point[0]),
    ys = points.map((point) => point[1]);
  const whole = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback);
  return {
    left: whole(Math.floor(Math.min(...xs)), -(2 ** 30)),
    top: whole(Math.floor(Math.min(...ys)), -(2 ** 30)),
    right: whole(Math.ceil(Math.max(...xs)), 2 ** 30),
    bottom: whole(Math.ceil(Math.max(...ys)), 2 ** 30),
  };
}

export const intersect = (a: Area, b: Area): Area => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

export const emptyArea = (area: Area): boolean =>
  area.right <= area.left || area.bottom <= area.top;

/** A surface a painter draws on, and the texture under it. */
export interface Target {
  /** Skia's surface. */
  readonly surface: number;
  readonly canvas: number;
  readonly texture: GpuTexture;
  readonly width: number;
  readonly height: number;
}

/** No side of a texture an effect draws into is longer. */
const maxSide = 8192;

/**
 * The pixels an effect of WGSL runs over and how they lie in local space.
 *
 * An effect knows one scale and one origin, so its axes are those of local space. Under a
 * transform that only moves and scales evenly they are the target's own pixels.
 */
export interface Grid {
  readonly width: number;
  readonly height: number;
  readonly origin: readonly [number, number];
  readonly scale: number;
  /** The grid is the target's own pixels. */
  readonly upright: boolean;
  /** Maps grid pixels, top row first, to local space. */
  readonly toLocal: Matrix;
}

/**
 * The target's pixels, with the origin and scale the Ganesh display gives an effect that takes
 * parameter bytes.
 */
export function gridOfPixels(matrix: Matrix, inverse: Matrix, area: Area): Grid {
  const scale = Math.hypot(matrix[0]!, matrix[3]!);
  return {
    width: area.right - area.left,
    height: area.bottom - area.top,
    origin: [area.left / scale, area.top / scale],
    scale,
    upright: true,
    toLocal: multiply3(inverse, translate3(area.left, area.top)),
  };
}

export function gridOf(matrix: Matrix, inverse: Matrix, area: Area): Grid {
  const even =
    matrix[0]! > 0 &&
    matrix[0] === matrix[4] &&
    matrix[1] === 0 &&
    matrix[3] === 0 &&
    matrix[6] === 0 &&
    matrix[7] === 0 &&
    matrix[8] === 1;
  if (even) {
    const corner = map3(inverse, area.left, area.top);
    return {
      width: area.right - area.left,
      height: area.bottom - area.top,
      origin: corner,
      scale: matrix[0]!,
      upright: true,
      toLocal: multiply3(inverse, translate3(area.left, area.top)),
    };
  }
  // The local rectangle around the pixels, at the scale of the longer axis.
  const corners = [
    map3(inverse, area.left, area.top),
    map3(inverse, area.right, area.top),
    map3(inverse, area.right, area.bottom),
    map3(inverse, area.left, area.bottom),
  ];
  const xs = corners.map((point) => point[0]),
    ys = corners.map((point) => point[1]);
  const x0 = Math.min(...xs),
    y0 = Math.min(...ys),
    x1 = Math.max(...xs),
    y1 = Math.max(...ys);
  const longest = Math.max(x1 - x0, y1 - y0, 1e-6);
  const scale = Math.min(
    Math.max(Math.hypot(matrix[0]!, matrix[3]!), Math.hypot(matrix[1]!, matrix[4]!)),
    maxSide / longest,
  );
  const side = (length: number) => Math.max(1, Math.ceil(length * scale));
  return {
    width: side(x1 - x0),
    height: side(y1 - y0),
    origin: [x0, y0],
    scale,
    upright: false,
    toLocal: [1 / scale, 0, x0, 0, 1 / scale, y0, 0, 0, 1],
  };
}

/** Maps the pixels of an output of this size, bottom row first, to the local space of a grid. */
export function gridLocal(grid: Grid, width: number, height: number): number[] {
  return multiply3(grid.toLocal, [
    grid.width / width,
    0,
    0,
    0,
    -grid.height / height,
    grid.height,
    0,
    0,
    1,
  ]);
}

export class Scene {
  private readonly surfaces: number[] = [];
  private readonly handles: number[] = [];

  constructor(
    readonly skia: Skia,
    readonly passes: Passes,
    /** Submits what Skia has drawn so far, so that a pass of the page's reads it. */
    readonly flush: () => void,
  ) {}

  /** A cleared surface of its own for a part of the drawing. */
  child(width: number, height: number): Target {
    const { skia } = this,
      { m } = skia;
    const texture = this.passes.spare(width, height);
    // Skia takes over the reference the import makes, drawn or not.
    const surface = m._sk_surface_from_texture(m.WebGPU.importJsTexture(texture));
    this.surfaces.push(skia.own('ref', surface, `${width}x${height} layer`));
    const canvas = m._sk_offscreen_canvas(surface);
    m._sk_canvas_clear(canvas, 0, 0, 0, 0);
    return { surface, canvas, texture, width, height };
  }

  /** An image of what a surface holds now, or of a part of it. */
  snapshot(target: { readonly surface: number }, area?: Area): number {
    const { skia } = this,
      { m } = skia;
    const handle = area
      ? m._sk_surface_snapshot_rect(target.surface, area.left, area.top, area.right, area.bottom)
      : m._sk_offscreen_snapshot(target.surface);
    this.handles.push(skia.hold(handle, 'copy of the drawing'));
    return handle;
  }

  /** An image of a texture a pass of the page's wrote. */
  wrap(texture: GpuTexture): number {
    const { skia } = this,
      { m } = skia;
    const handle = m._sk_image_from_texture(m.WebGPU.importJsTexture(texture), 0);
    this.handles.push(skia.hold(handle, 'image of an effect'));
    return handle;
  }

  /** A shader that samples an image through `local`, which maps its pixels to local space. */
  sample(image: number, tile: number, linear: boolean, local: Matrix): number {
    const { skia } = this,
      { m } = skia;
    return skia.own(
      'ref',
      m._sk_image_make_shader(
        image,
        tile,
        tile,
        ...sampling(linear ? 'low' : 'none'),
        skia.floats(local),
      ),
      'image shader',
    );
  }

  /** Gives up everything the frame made here. What was submitted keeps what it draws with. */
  finish(): void {
    const { skia } = this;
    const errors: unknown[] = [];
    for (const handle of this.handles.splice(0).reverse())
      try {
        skia.release(handle);
      } catch (error) {
        errors.push(error);
      }
    for (const surface of this.surfaces.splice(0).reverse())
      try {
        skia.drop(surface);
      } catch (error) {
        errors.push(error);
      }
    if (errors.length) throw errors[0];
  }
}
