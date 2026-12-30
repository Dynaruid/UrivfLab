// SPDX-License-Identifier: BSD-3-Clause
// Flutter's shadow (`DlSkCanvasDispatcher::DrawShadow`) without `SkCanvas::drawShadow`, which
// skia-wasm exports no call of. What Skia draws for one is made here as Skia makes it, from
// its sources at the release skia-wasm builds (m158):
//
// - A rectangle, a circle or a rounded rectangle of one circular radius, under a transform
//   that keeps rectangles and scales both axes alike: the two meshes of Ganesh's
//   `ShadowCircularRRectOp` (`SurfaceDrawContext::drawFastShadow`), which the Ganesh renderer
//   draws for these.
// - Another convex outline: the meshes of `SkShadowTessellator` (`computeConvexShadow`), which
//   `SkDevice::drawShadow` draws through a Gaussian color filter.
// - Anything else, as an outline that crosses itself or has a hollow: the blurred paths
//   `SkDevice::drawShadow` falls back to when it has no mesh. Skia makes a mesh for a concave
//   outline that does not cross itself; here such an outline is blurred too.
//
// A mesh carries, where Skia's carries a color or a falloff vector, coordinates a runtime
// shader reads: the shader is Ganesh's falloff table and Skia's Gaussian color filter.
import type { PathSnapshot } from '@urivf/core/ui/path';
import type { RuntimeProgram } from './paint.ts';
import { nativePath } from './path.ts';
import type { Skia } from './skia.ts';

/** `SK_ScalarNearlyZero`. */
const nearlyZero = 1 / 4096;
/** The light Flutter casts shadows with: from above the top edge, 800 wide at 600 high. */
const lightRadius = Math.fround(800 / 600);

/**
 * `correction * (1 - |p|)` is how far into the shadow a point is, from 0 at its rim to 1.
 * With `table`, that is read as Ganesh reads its 128 texel falloff texture.
 */
const falloff = `uniform float4 color;
uniform float correction;
uniform float table;
half4 main(float2 p) {
  float t = clamp(correction * (1.0 - length(p)), 0.0, 1.0);
  t = mix(t, clamp((t * 128.0 - 0.5) / 127.0, 0.0, 1.0), table);
  float left = 1.0 - t;
  return half4(color * (exp(-4.0 * left * left) - 0.018));
}`;

/** What a shadow needs of the surface that draws it. */
export interface ShadowHost {
  readonly skia: Skia;
  effect(source: string, internal?: boolean): RuntimeProgram;
}

export interface ShadowCommand {
  readonly path: PathSnapshot;
  readonly color: number;
  readonly elevation: number;
  readonly transparentOccluder: boolean;
  readonly devicePixelRatio: number;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** A 3x3 matrix, row by row. */
type Matrix = readonly number[];

/** `SkShadowUtils::ComputeTonalColors` of the ambient and spot colors Flutter asks for. */
export function tonalColors(color: number): { readonly ambient: number; readonly spot: number } {
  const alpha = color >>> 24,
    r = (color >>> 16) & 255,
    g = (color >>> 8) & 255,
    b = color & 255;
  const ambientAlpha = Math.trunc(Math.fround(0.039) * alpha);
  const spotAlpha = Math.trunc(0.25 * alpha);
  const luminance = (0.5 * (Math.max(r, g, b) + Math.min(r, g, b))) / 255;
  const original = spotAlpha / 255;
  const alphaAdjust = (2.6 + (-2.66667 + 1.06667 * original) * original) * original;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const colorAlpha = clamp(
    alphaAdjust * (3.544762 + (-4.891428 + 2.3466 * luminance) * luminance) * luminance,
  );
  const greyscaleAlpha = clamp(original * (1 - 0.4 * luminance));
  const colorScale = colorAlpha * (1 - greyscaleAlpha);
  const tonalAlpha = colorScale + greyscaleAlpha;
  const unpremul = tonalAlpha > 0 ? colorScale / tonalAlpha : 0;
  const channel = (value: number) => Math.trunc(unpremul * value) & 255;
  return {
    ambient: (ambientAlpha << 24) >>> 0,
    spot:
      (((Math.trunc(tonalAlpha * 255.999) & 255) << 24) |
        (channel(r) << 16) |
        (channel(g) << 8) |
        channel(b)) >>>
      0,
  };
}

/** A color as the premultiplied floats a mesh is shaded with. */
function premultiplied(color: number, bytes: boolean): number[] {
  const alpha = (color >>> 24) / 255;
  const channel = (shift: number) => {
    const value = (((color >>> shift) & 255) / 255) * alpha;
    // Ganesh's op keeps the color in bytes.
    return bytes ? Math.round(value * 255) / 255 : value;
  };
  return [channel(16), channel(8), channel(0), alpha];
}

// ---- Outlines.

type Segment =
  | { readonly kind: 'line'; readonly to: Point }
  | { readonly kind: 'quad'; readonly control: Point; readonly to: Point }
  | { readonly kind: 'conic'; readonly control: Point; readonly to: Point; readonly weight: number }
  | { readonly kind: 'cubic'; readonly a: Point; readonly b: Point; readonly to: Point };

interface Contour {
  readonly start: Point;
  readonly segments: Segment[];
}

/** A rounded rectangle as `SkRRect::setRectRadii` keeps it. */
interface Rounded {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  /** x and y of the top left, top right, bottom right and bottom left corners. */
  readonly radii: readonly number[];
  readonly type: 'empty' | 'rect' | 'oval' | 'simple' | 'complex';
}

function rounded(values: readonly number[]): Rounded {
  const left = Math.min(values[0]!, values[2]!),
    right = Math.max(values[0]!, values[2]!),
    top = Math.min(values[1]!, values[3]!),
    bottom = Math.max(values[1]!, values[3]!);
  const width = right - left,
    height = bottom - top;
  const radii = values.slice(4, 12).map((value) => (value > 0 ? value : 0));
  if (!(width > 0 && height > 0)) return { left, top, right, bottom, radii, type: 'empty' };
  for (let corner = 0; corner < 4; corner++)
    if (radii[corner * 2]! <= 0 || radii[corner * 2 + 1]! <= 0)
      radii[corner * 2] = radii[corner * 2 + 1] = 0;
  let scale = 1;
  const fit = (a: number, b: number, limit: number) => {
    if (a + b > limit) scale = Math.min(scale, limit / (a + b));
  };
  fit(radii[0]!, radii[2]!, width);
  fit(radii[3]!, radii[5]!, height);
  fit(radii[4]!, radii[6]!, width);
  fit(radii[7]!, radii[1]!, height);
  if (scale < 1) for (let index = 0; index < 8; index++) radii[index] = radii[index]! * scale;
  const square = radii.every((value) => value === 0);
  const equal = radii.every((value, index) => value === radii[index % 2]);
  const type = square
    ? 'rect'
    : !equal
      ? 'complex'
      : radii[0]! >= width / 2 && radii[1]! >= height / 2
        ? 'oval'
        : 'simple';
  return { left, top, right, bottom, radii, type };
}

const conicWeight = Math.SQRT1_2;

function rectContour(l: number, t: number, r: number, b: number, from: number): Contour {
  const corners = [
    { x: l, y: t },
    { x: r, y: t },
    { x: r, y: b },
    { x: l, y: b },
  ];
  return {
    start: corners[from % 4]!,
    segments: [1, 2, 3].map((step) => ({ kind: 'line', to: corners[(from + step) % 4]! })),
  };
}

function ovalContour(l: number, t: number, r: number, b: number, from: number): Contour {
  const cx = (l + r) / 2,
    cy = (t + b) / 2;
  // Clockwise from the top; the corner of the rectangle after each point is its control.
  const points = [
    { x: cx, y: t },
    { x: r, y: cy },
    { x: cx, y: b },
    { x: l, y: cy },
  ];
  const corners = [
    { x: r, y: t },
    { x: r, y: b },
    { x: l, y: b },
    { x: l, y: t },
  ];
  return {
    start: points[from % 4]!,
    segments: [0, 1, 2, 3].map((step) => ({
      kind: 'conic',
      control: corners[(from + step) % 4]!,
      to: points[(from + step + 1) % 4]!,
      weight: conicWeight,
    })),
  };
}

/** The contours of a path, as `SkPath` holds one built with the same calls. */
function contours(path: PathSnapshot): Contour[] {
  const out: Contour[] = [];
  let open: Contour | undefined;
  let current: Point = { x: 0, y: 0 };
  let moved: Point = { x: 0, y: 0 };
  /** The contour a segment goes to: a new one from the last start when none is open. */
  const contour = (): Contour => {
    if (!open) {
      open = { start: moved, segments: [] };
      out.push(open);
      current = moved;
    }
    return open;
  };
  for (const { verb, values: v } of path.operations) {
    const relative = verb.startsWith('relative');
    const at = (index: number): Point =>
      relative
        ? { x: current.x + v[index]!, y: current.y + v[index + 1]! }
        : { x: v[index]!, y: v[index + 1]! };
    switch (verb) {
      case 'moveTo':
      case 'relativeMoveTo':
        moved = at(0);
        current = moved;
        open = undefined;
        // A contour of nothing but its start draws no shadow, and a segment after it opens it.
        break;
      case 'lineTo':
      case 'relativeLineTo': {
        const target = contour();
        const to = at(0);
        target.segments.push({ kind: 'line', to });
        current = to;
        break;
      }
      case 'quadraticBezierTo':
      case 'relativeQuadraticBezierTo': {
        const target = contour();
        const control = at(0),
          to = at(2);
        target.segments.push({ kind: 'quad', control, to });
        current = to;
        break;
      }
      case 'conicTo':
      case 'relativeConicTo': {
        const target = contour();
        const control = at(0),
          to = at(2);
        target.segments.push({ kind: 'conic', control, to, weight: v[4]! });
        current = to;
        break;
      }
      case 'cubicTo':
      case 'relativeCubicTo': {
        const target = contour();
        const a = at(0),
          b = at(2),
          to = at(4);
        target.segments.push({ kind: 'cubic', a, b, to });
        current = to;
        break;
      }
      case 'close':
        if (open) current = open.start;
        open = undefined;
        break;
      case 'addRect':
        out.push(rectContour(v[0]!, v[1]!, v[2]!, v[3]!, 0));
        open = undefined;
        moved = current = { x: v[0]!, y: v[1]! };
        break;
      case 'addOval':
        out.push(ovalContour(v[0]!, v[1]!, v[2]!, v[3]!, 1));
        open = undefined;
        moved = current = out.at(-1)!.start;
        break;
      case 'addRRect': {
        const shape = rounded(v);
        const { left: l, top: t, right: r, bottom: b, radii } = shape;
        if (shape.type === 'empty' || shape.type === 'rect') out.push(rectContour(l, t, r, b, 3));
        else if (shape.type === 'oval') out.push(ovalContour(l, t, r, b, 3));
        else {
          const points = [
            { x: l + radii[0]!, y: t },
            { x: r - radii[2]!, y: t },
            { x: r, y: t + radii[3]! },
            { x: r, y: b - radii[5]! },
            { x: r - radii[4]!, y: b },
            { x: l + radii[6]!, y: b },
            { x: l, y: b - radii[7]! },
            { x: l, y: t + radii[1]! },
          ];
          const corners = [
            { x: l, y: t },
            { x: r, y: t },
            { x: r, y: b },
            { x: l, y: b },
          ];
          // Clockwise from the left side above the bottom left corner: a side, then a corner.
          const segments: Segment[] = [];
          for (let corner = 0; corner < 4; corner++) {
            segments.push({ kind: 'line', to: points[(7 + corner * 2) % 8]! });
            segments.push({
              kind: 'conic',
              control: corners[corner]!,
              to: points[(8 + corner * 2) % 8]!,
              weight: conicWeight,
            });
          }
          out.push({ start: points[6]!, segments });
        }
        open = undefined;
        moved = current = out.at(-1)!.start;
        break;
      }
    }
  }
  return out.filter((entry) => entry.segments.length > 0);
}

/**
 * The caster Ganesh draws a shadow of without a mesh of its outline: a rectangle, a circle or
 * a rounded rectangle whose corners share one circular radius.
 */
interface Caster {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly radius: number;
  readonly kind: 'rect' | 'circle' | 'rrect';
}

const nearlyEqual = (a: number, b: number): boolean => Math.abs(a - b) <= nearlyZero;

function caster(path: PathSnapshot): Caster | 'empty' | undefined {
  const operations = path.operations;
  const first = operations[0];
  if (!first) return undefined;
  const box = (v: readonly number[]) => ({ left: v[0]!, top: v[1]!, right: v[2]!, bottom: v[3]! });
  if (operations.length === 1) {
    const v = first.values;
    if (first.verb === 'addRect')
      return v[2]! > v[0]! && v[3]! > v[1]! ? { ...box(v), radius: 0, kind: 'rect' } : 'empty';
    if (first.verb === 'addOval') {
      const width = v[2]! - v[0]!;
      return nearlyEqual(width, v[3]! - v[1]!) && width > nearlyZero
        ? { ...box(v), radius: width / 2, kind: 'circle' }
        : undefined;
    }
    if (first.verb === 'addRRect') {
      const shape = rounded(v);
      const { left, top, right, bottom, radii } = shape;
      const bounds = { left, top, right, bottom };
      const width = right - left;
      switch (shape.type) {
        case 'empty':
          return 'empty';
        case 'rect':
          return { ...bounds, radius: 0, kind: 'rect' };
        case 'oval':
          return nearlyEqual(width, bottom - top) && width > nearlyZero
            ? { ...bounds, radius: width / 2, kind: 'circle' }
            : undefined;
        case 'simple':
          return nearlyEqual(radii[0]!, radii[1]!) && radii[0]! > nearlyZero
            ? { ...bounds, radius: radii[0]!, kind: 'rrect' }
            : undefined;
        default:
          return undefined;
      }
    }
  }
  // Four sides along the axes, as `SkPath::isRect` finds them.
  const points: Point[] = [];
  for (const [index, { verb, values: v }] of operations.entries()) {
    if (verb === 'close' && index === operations.length - 1) break;
    if (verb !== (index ? 'lineTo' : 'moveTo')) return undefined;
    points.push({ x: v[0]!, y: v[1]! });
  }
  if (points.length === 5 && points[4]!.x === points[0]!.x && points[4]!.y === points[0]!.y)
    points.pop();
  if (points.length !== 4) return undefined;
  for (let index = 0; index < 4; index++) {
    const a = points[index]!,
      b = points[(index + 1) % 4]!,
      c = points[(index + 2) % 4]!;
    const along = a.x === b.x ? 'y' : a.y === b.y ? 'x' : undefined;
    if (!along || (a.x === b.x && a.y === b.y)) return undefined;
    // The next side turns to the other axis.
    if (along === 'y' ? b.y !== c.y : b.x !== c.x) return undefined;
  }
  const xs = points.map((point) => point.x),
    ys = points.map((point) => point.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
    radius: 0,
    kind: 'rect',
  };
}

// ---- Meshes.

interface Mesh {
  /** x, y of each vertex, in the space the canvas draws in. */
  readonly positions: number[];
  /** What the shader reads at each vertex. */
  readonly coordinates: number[];
  readonly indices: number[];
  readonly correction: number;
  readonly table: boolean;
}

const fillCircle = [0, 1, 8, 1, 2, 8, 2, 3, 8, 3, 4, 8, 4, 5, 8, 5, 6, 8, 6, 7, 8, 7, 0, 8];
const strokeCircle = [
  0, 1, 9, 0, 9, 8, 1, 2, 10, 1, 10, 9, 2, 3, 11, 2, 11, 10, 3, 4, 12, 3, 12, 11, 4, 5, 13, 4, 13,
  12, 5, 6, 14, 5, 14, 13, 6, 7, 15, 6, 15, 14, 7, 0, 8, 7, 8, 15,
];
/** `gRRectIndices`: the quads of an overstroke, the corners, the edges, the center. */
const roundRect = [
  0, 6, 25, 0, 25, 24, 6, 18, 27, 6, 27, 25, 18, 12, 26, 18, 26, 27, 12, 0, 24, 12, 24, 26, 0, 1, 2,
  0, 2, 3, 0, 3, 4, 0, 4, 5, 6, 11, 10, 6, 10, 9, 6, 9, 8, 6, 8, 7, 12, 17, 16, 12, 16, 15, 12, 15,
  14, 12, 14, 13, 18, 19, 20, 18, 20, 21, 18, 21, 22, 18, 22, 23, 0, 5, 11, 0, 11, 6, 6, 7, 19, 6,
  19, 18, 18, 23, 17, 18, 17, 12, 12, 13, 1, 12, 1, 0, 0, 6, 18, 0, 18, 12,
];

/** `ShadowCircularRRectOp`: its vertices and the falloff vector of each. */
function analyticMesh(
  bounds: readonly [number, number, number, number],
  radius: number,
  circle: boolean,
  blur: number,
  inset: number,
): Mesh | undefined {
  if (!(inset > 0)) return undefined;
  const [left, top, right, bottom] = bounds;
  const width = right - left,
    height = bottom - top;
  const positions: number[] = [],
    coordinates: number[] = [];
  const vertex = (x: number, y: number, u: number, v: number) => {
    positions.push(x, y);
    coordinates.push(u, v);
  };
  if (circle) {
    const inner = radius - inset;
    const stroked = inner > 0;
    const cx = (left + right) / 2,
      cy = (top + bottom) / 2,
      half = width / 2,
      oct = 0.41421356237;
    const ring: readonly (readonly [number, number])[] = [
      [-oct, -1],
      [oct, -1],
      [1, -oct],
      [1, oct],
      [oct, 1],
      [-oct, 1],
      [-1, oct],
      [-1, -oct],
    ];
    for (const [x, y] of ring) vertex(cx + x * half, cy + y * half, x, y);
    if (stroked) {
      const c = 0.923579533,
        s = 0.382683432,
        normal = inner / radius;
      const hole: readonly (readonly [number, number])[] = [
        [-s, -c],
        [s, -c],
        [c, -s],
        [c, s],
        [s, c],
        [-s, c],
        [-c, s],
        [-c, -s],
      ];
      for (const [x, y] of hole) vertex(cx + x * inner, cy + y * inner, x * normal, y * normal);
    } else vertex(cx, cy, 0, 0);
    return {
      positions,
      coordinates,
      indices: stroked ? strokeCircle : fillCircle,
      correction: radius / blur,
      table: true,
    };
  }
  let umbra = Math.max(radius, blur);
  let type: 'fill' | 'stroke' | 'overstroke' = 'fill';
  let inner = 0;
  if (inset <= 0.5 * Math.min(width, height)) {
    inner = Math.max(inset - umbra, 0);
    type = inner > 0 ? 'overstroke' : 'stroke';
  }
  // The corners meet in the middle of a shadow narrower than its blur, which then fades from
  // less than its whole strength.
  umbra = Math.min(umbra, 0.5 * Math.min(width, height));
  const correction = umbra / blur;
  const xInner = [left + umbra, right - umbra, left + umbra, right - umbra],
    xMid = [left + radius, right - radius, left + radius, right - radius],
    xOuter = [left, right, left, right],
    yInner = [top + umbra, top + umbra, bottom - umbra, bottom - umbra],
    yMid = [top + radius, top + radius, bottom - radius, bottom - radius],
    yOuter = [top, top, bottom, bottom];
  // The corner triangles are skewed when the umbra is inset further than the radius, and so
  // are the vectors that draw the quarter circle in them.
  const length = Math.hypot(radius - umbra, -radius - umbra);
  const outer: readonly [number, number] = length
    ? [(radius - umbra) / length, (-radius - umbra) / length]
    : [0, 0];
  const diagonal = umbra / (Math.SQRT2 * (radius - umbra) - radius);
  for (let corner = 0; corner < 4; corner++) {
    vertex(xInner[corner]!, yInner[corner]!, 0, 0);
    vertex(xOuter[corner]!, yInner[corner]!, 0, -1);
    vertex(xOuter[corner]!, yMid[corner]!, outer[0], outer[1]);
    vertex(xOuter[corner]!, yOuter[corner]!, diagonal, diagonal);
    vertex(xMid[corner]!, yOuter[corner]!, outer[0], outer[1]);
    vertex(xInner[corner]!, yOuter[corner]!, 0, -1);
  }
  if (type === 'overstroke') {
    const edge = umbra + inner;
    vertex(left + edge, top + edge, 0, 0);
    vertex(right - edge, top + edge, 0, 0);
    vertex(left + edge, bottom - edge, 0, 0);
    vertex(right - edge, bottom - edge, 0, 0);
  }
  const indices =
    type === 'overstroke'
      ? roundRect.slice(0, 96)
      : roundRect.slice(24, type === 'fill' ? 102 : 96);
  return { positions, coordinates, indices, correction, table: true };
}

const mapPoint = (m: Matrix, x: number, y: number): Point => ({
  x: m[0]! * x + m[1]! * y + m[2]!,
  y: m[3]! * x + m[4]! * y + m[5]!,
});

function mapRect(
  m: Matrix,
  l: number,
  t: number,
  r: number,
  b: number,
): [number, number, number, number] {
  const points = [mapPoint(m, l, t), mapPoint(m, r, t), mapPoint(m, r, b), mapPoint(m, l, b)];
  const xs = points.map((point) => point.x),
    ys = points.map((point) => point.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const ambientBlurRadius = (height: number): number => Math.min(height / 2, 150);
const ambientRecipAlpha = (height: number): number => 1 + Math.max(height / 128, 0);

/** `SurfaceDrawContext::drawFastShadow`: the ambient mesh, then the spot one. */
function fastMeshes(
  shape: Caster,
  m: Matrix,
  height: number,
  transparent: boolean,
): { readonly ambient: Mesh | undefined; readonly spot: Mesh | undefined } {
  const [sx, kx, , ky, sy] = m as [number, number, number, number, number];
  const devToSrc = kx === 0 && ky === 0 ? 1 / Math.abs(sx) : 1 / Math.hypot(sx, kx);
  // What `ShadowRRectOp::Make` scales a radius and an inset by.
  const factor = Math.abs(sx + kx);
  const circle = shape.kind === 'circle';
  const made = (
    l: number,
    t: number,
    r: number,
    b: number,
    radius: number,
    blur: number,
    inset: number,
  ) => analyticMesh(mapRect(m, l, t, r, b), radius * factor, circle, blur, inset * factor);

  let inset = ambientBlurRadius(height);
  const ambientBlur = inset * ambientRecipAlpha(height);
  const outset = inset * devToSrc;
  // A wide inset fills the shadow. The other inset is one of the device that Skia scales
  // once more, as it is here.
  if (transparent) inset = shape.right - shape.left + 2 * outset;
  const ambient = made(
    shape.left - outset,
    shape.top - outset,
    shape.right + outset,
    shape.bottom + outset,
    shape.radius + outset,
    ambientBlur,
    inset,
  );

  const spotBlur = lightRadius * height;
  const blurOutset = spotBlur * devToSrc;
  // The shadow lies `height` below the caster on the device: the same in the caster's space.
  const determinant = sx * sy - kx * ky;
  const dx = (-kx * height) / determinant,
    dy = (sx * height) / determinant;
  let spotInset = blurOutset;
  if (transparent) spotInset += shape.right - shape.left;
  else
    spotInset += Math.max(
      blurOutset,
      shape.kind === 'rect' ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.hypot(dx, dy),
    );
  const spot = made(
    shape.left + dx - blurOutset,
    shape.top + dy - blurOutset,
    shape.right + dx + blurOutset,
    shape.bottom + dy + blurOutset,
    shape.radius + blurOutset,
    2 * spotBlur,
    spotInset,
  );
  return { ambient, spot };
}

// ---- `SkShadowTessellator`, for a convex outline.

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const scaled = (a: Point, by: number): Point => ({ x: a.x * by, y: a.y * by });
const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
const distanceSquared = (a: Point, b: Point): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
/** Points closer than a sixteenth of a pixel are one. */
const duplicate = (a: Point, b: Point): boolean => distanceSquared(a, b) < 1 / 256;

function segmentDistanceSquared(point: Point, a: Point, b: Point): number {
  const along = sub(b, a),
    to = sub(point, a);
  const length = dot(along, along);
  const t = length > 0 ? Math.min(1, Math.max(0, dot(to, along) / length)) : 0;
  return distanceSquared(point, add(a, scaled(along, t)));
}

function normal(from: Point, to: Point, direction: number): Point | undefined {
  const x = (from.y - to.y) * direction,
    y = (to.x - from.x) * direction;
  const length = Math.hypot(x, y);
  return length > 1e-12 && Number.isFinite(length) ? { x: x / length, y: y / length } : undefined;
}

/** The outline of a path as the polygon Skia makes of it, with what it finds on the way. */
class Outline {
  readonly polygon: Point[] = [];
  private sum: Point = { x: 0, y: 0 };
  area = 0;
  private lastArea = 0;
  private lastCross = 0;
  convex = true;
  centroid: Point = { x: 0, y: 0 };
  /** -1 when the polygon runs counterclockwise. */
  direction = 1;

  private accumulate(current: Point, next: Point): boolean {
    if (duplicate(current, next)) return false;
    const v0 = sub(current, this.polygon[0]!),
      v1 = sub(next, this.polygon[0]!);
    const quad = cross(v0, v1);
    this.sum = { x: this.sum.x + (v0.x + v1.x) * quad, y: this.sum.y + (v0.y + v1.y) * quad };
    this.area += quad;
    if (quad * this.lastArea < 0) this.convex = false;
    if (quad !== 0) this.lastArea = quad;
    return true;
  }

  /** False for a point in line with the two before it. */
  private turns(p0: Point, p1: Point, p2: Point): boolean {
    const turn = cross(sub(p1, p0), sub(p2, p1));
    if (Math.abs(turn) <= nearlyZero) return false;
    if (this.lastCross * turn < 0) this.convex = false;
    if (turn !== 0) this.lastCross = turn;
    return true;
  }

  line(point: Point): void {
    const { polygon } = this;
    // To the nearest sixteenth of a pixel.
    const p = { x: Math.floor(16 * point.x + 0.5) / 16, y: Math.floor(16 * point.y + 0.5) / 16 };
    if (polygon.length && !this.accumulate(polygon.at(-1)!, p)) return;
    if (polygon.length > 1 && !this.turns(polygon.at(-2)!, polygon.at(-1)!, p)) {
      polygon.pop();
      if (duplicate(polygon.at(-1)!, p)) polygon.pop();
    }
    polygon.push(p);
  }

  quad(p0: Point, p1: Point, p2: Point): void {
    if (Math.abs(cross(sub(p1, p0), sub(p2, p0))) <= nearlyZero) return;
    // `GrPathUtils::quadraticPointCount` at a fifth of a pixel: Wang's formula.
    const bend = Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
    const split = (a: Point, b: Point, c: Point, left: number): void => {
      if (left < 2 || segmentDistanceSquared(b, a, c) < 0.04) {
        this.line(c);
        return;
      }
      const q0 = scaled(add(a, b), 0.5),
        q1 = scaled(add(b, c), 0.5),
        r = scaled(add(q0, q1), 0.5);
      split(a, q0, r, left >> 1);
      split(r, q1, c, left >> 1);
    };
    split(p0, p1, p2, pointCount(Math.sqrt(1.25 * bend)));
  }

  cubic(p0: Point, p1: Point, p2: Point, p3: Point): void {
    const bend = Math.max(
      Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y),
      Math.hypot(p1.x - 2 * p2.x + p3.x, p1.y - 2 * p2.y + p3.y),
    );
    const split = (a: Point, b: Point, c: Point, d: Point, left: number): void => {
      if (
        left < 2 ||
        (segmentDistanceSquared(b, a, d) < 0.04 && segmentDistanceSquared(c, a, d) < 0.04)
      ) {
        this.line(d);
        return;
      }
      const q0 = scaled(add(a, b), 0.5),
        q1 = scaled(add(b, c), 0.5),
        q2 = scaled(add(c, d), 0.5),
        r0 = scaled(add(q0, q1), 0.5),
        r1 = scaled(add(q1, q2), 0.5),
        s = scaled(add(r0, r1), 0.5);
      split(a, q0, r0, s, left >> 1);
      split(s, r1, q2, d, left >> 1);
    };
    split(p0, p1, p2, p3, pointCount(Math.sqrt(3.75 * bend)));
  }

  /** `SkAutoConicToQuads` at a quarter of a pixel, each quad then as `quad`. */
  conic(p0: Point, p1: Point, p2: Point, weight: number): void {
    const k = (weight - 1) / (4 * (2 + (weight - 1)));
    let error = Math.hypot(k * (p0.x - 2 * p1.x + p2.x), k * (p0.y - 2 * p1.y + p2.y));
    let levels = 0;
    for (; levels < 5 && error > 0.25; levels++) error *= 0.25;
    const split = (a: Point, b: Point, c: Point, w: number, level: number): void => {
      if (level === 0) {
        this.quad(a, b, c);
        return;
      }
      const scale = 1 / (1 + w),
        next = Math.sqrt(0.5 + w * 0.5);
      const wb = scaled(b, w);
      const middle = scaled(add(add(a, scaled(wb, 2)), c), scale * 0.5);
      split(a, scaled(add(a, wb), scale), middle, next, level - 1);
      split(middle, scaled(add(wb, c), scale), c, next, level - 1);
    };
    split(p0, p1, p2, weight, levels);
  }

  finish(): void {
    const { polygon } = this;
    if (polygon.length > 1 && !this.accumulate(polygon.at(-1)!, polygon[0]!)) polygon.pop();
    if (polygon.length > 2) {
      this.centroid = add(scaled(this.sum, 1 / (3 * this.area)), polygon[0]!);
      if (!this.turns(polygon.at(-2)!, polygon.at(-1)!, polygon[0]!)) {
        polygon[0] = polygon.at(-1)!;
        polygon.pop();
      }
    }
    this.direction = this.area > 0 ? -1 : 1;
  }
}

/** How many points a curve may be cut into: a power of two, at most 1024. */
function pointCount(segments: number): number {
  return 1 << Math.min(10, Math.max(0, Math.ceil(Math.log2(Math.max(segments, 1)))));
}

/** The outline of one contour under a transform, and then moved down by `drop`. */
function outline(contour: Contour, m: Matrix, drop: number): Outline {
  const out = new Outline();
  const map = (point: Point): Point => {
    const mapped = mapPoint(m, point.x, point.y);
    return { x: mapped.x, y: mapped.y + drop };
  };
  let from = map(contour.start);
  const start = from;
  for (const segment of contour.segments) {
    const to = map(segment.to);
    switch (segment.kind) {
      case 'line':
        out.line(to);
        break;
      case 'quad':
        out.quad(from, map(segment.control), to);
        break;
      case 'conic':
        out.conic(from, map(segment.control), to, segment.weight);
        break;
      case 'cubic':
        out.cubic(from, map(segment.a), map(segment.b), to);
        break;
    }
    from = to;
  }
  // The side that closes the contour.
  if (from.x !== start.x || from.y !== start.y) out.line(start);
  out.finish();
  return out;
}

/** `SkInsetConvexPolygon`. Nothing when the polygon has no inset of that depth. */
function insetConvex(polygon: readonly Point[], inset: number): Point[] | undefined {
  const size = polygon.length;
  if (size < 3 || !Number.isFinite(inset) || inset < -nearlyZero) return undefined;
  if (inset <= nearlyZero) return [...polygon];
  const tolerance = nearlyZero * nearlyZero;
  const side = (origin: Point, along: Point, point: Point): number => {
    const value = cross(along, sub(point, origin));
    return Math.abs(value) <= tolerance ? 0 : value > 0 ? 1 : -1;
  };
  let area = 0;
  for (let index = 2; index < size; index++)
    area += cross(sub(polygon[index - 1]!, polygon[0]!), sub(polygon[index]!, polygon[0]!));
  if (Math.abs(area) <= tolerance) return undefined;
  const winding = area > 0 ? 1 : -1;

  interface Edge {
    prev: number;
    next: number;
    readonly origin: Point;
    readonly along: Point;
    intersection: Point;
    t: number;
  }
  const edges: Edge[] = [];
  for (let current = 0; current < size; current++) {
    const prev = (current + size - 1) % size,
      next = (current + 1) % size;
    const here = polygon[current]!;
    if (side(polygon[prev]!, sub(here, polygon[prev]!), polygon[next]!) * winding < 0)
      return undefined;
    const along = sub(polygon[next]!, here);
    const length = Math.hypot(along.x, along.y);
    const reach = length > 0 ? (inset * winding) / length : 0;
    const origin = { x: here.x - along.y * reach, y: here.y + along.x * reach };
    edges.push({ prev, next, origin, along, intersection: origin, t: -Infinity });
  }
  const meet = (
    a: Edge,
    b: Edge,
  ): { readonly point: Point; readonly s: number; readonly t: number } | undefined => {
    const w = sub(b.origin, a.origin);
    const denominator = cross(a.along, b.along);
    // Sides that run alike meet nowhere a corner could be.
    if (Math.abs(denominator) <= tolerance) return undefined;
    const outside = (numerator: number) =>
      denominator > 0
        ? numerator < 0 || numerator > denominator
        : numerator > 0 || numerator < denominator;
    const sNumerator = cross(w, b.along);
    if (outside(sNumerator)) return undefined;
    const tNumerator = cross(w, a.along);
    if (outside(tNumerator)) return undefined;
    const s = sNumerator / denominator;
    return { point: add(a.origin, scaled(a.along, s)), s, t: tNumerator / denominator };
  };
  let head: number | undefined = 0;
  let count = size;
  const remove = (index: number): void => {
    const edge = edges[index]!;
    edges[edge.prev]!.next = edge.next;
    edges[edge.next]!.prev = edge.prev;
    if (index === head) head = edge.next === index ? undefined : edge.next;
    count--;
  };
  let current = 0,
    prev = edges[0]!.prev;
  for (let iterations = 0; head !== undefined && prev !== current;) {
    if (++iterations > size * size) return undefined;
    const before = edges[prev]!,
      here = edges[current]!;
    const met = meet(before, here);
    if (met) {
      if (met.s < before.t) {
        remove(prev);
        prev = before.prev;
      } else if (
        here.t > -Infinity &&
        Math.abs(met.point.x - here.intersection.x) <= 1e-6 &&
        Math.abs(met.point.y - here.intersection.y) <= 1e-6
      )
        break;
      else {
        here.intersection = met.point;
        here.t = met.t;
        prev = current;
        current = here.next;
      }
      continue;
    }
    const where = winding * side(here.origin, here.along, before.origin);
    if (
      where < 0 &&
      where === winding * side(here.origin, here.along, add(before.origin, before.along))
    ) {
      remove(prev);
      prev = before.prev;
    } else {
      remove(current);
      current = here.next;
    }
  }
  if (head === undefined || count < 3) return undefined;
  const close = (a: Point, b: Point) => Math.abs(a.x - b.x) <= 0.01 && Math.abs(a.y - b.y) <= 0.01;
  const out = [edges[head]!.intersection];
  for (let index = edges[head]!.next; index !== head; index = edges[index]!.next) {
    const point = edges[index]!.intersection;
    if (!close(point, out.at(-1)!)) out.push(point);
  }
  if (out.length > 1 && close(out[0]!, out.at(-1)!)) out.pop();
  return convexPolygon(out) ? out : undefined;
}

/** `SkIsConvexPolygon`. */
function convexPolygon(polygon: readonly Point[]): boolean {
  const size = polygon.length;
  if (size < 3) return false;
  let last = 0,
    xChanges = 0,
    yChanges = 0;
  let v0 = sub(polygon[0]!, polygon[size - 1]!);
  let lastX = v0.x,
    lastY = v0.y;
  for (let index = 0; index < size; index++) {
    const v1 = sub(polygon[(index + 1) % size]!, polygon[index]!);
    const turn = cross(v0, v1);
    if (last * turn < 0) return false;
    if (turn !== 0) last = turn;
    if (lastX * v1.x < 0) xChanges++;
    if (lastY * v1.y < 0) yChanges++;
    if (xChanges > 2 || yChanges > 2) return false;
    if (v1.x !== 0) lastX = v1.x;
    if (v1.y !== 0) lastY = v1.y;
    v0 = v1;
  }
  return true;
}

/**
 * `SkBaseShadowTessellator::computeConvexShadow`: a ring from the outline moved in by `inset`
 * out to the outline moved out by `outset`, and with `filled` the inside of the ring too.
 * A vertex carries how much is left to full shadow.
 */
function convexMesh(
  shape: Outline,
  inset: number,
  outset: number,
  filled: boolean,
): Mesh | undefined {
  const { polygon, centroid, direction } = shape;
  const count = polygon.length;
  let umbra = 1;
  let minimum = Infinity;
  for (let index = 0; index < count; index++)
    minimum = Math.min(
      minimum,
      segmentDistanceSquared(centroid, polygon[index]!, polygon[(index + 1) % count]!),
    );
  let ring: readonly Point[] = polygon;
  let valid = true;
  if (inset > nearlyZero) {
    if (minimum < (inset + 0.01) ** 2) {
      // The umbra would close: it is inset less, and is lighter for it.
      const less = Math.sqrt(minimum) - 0.01;
      const ratio = Math.trunc(128 * (less / inset + 1));
      umbra = Math.trunc((255 * ratio) / 256) / 255;
      inset = less;
    }
    const made = insetConvex(polygon, inset);
    if (made) ring = made;
    else valid = false;
  }

  const positions: Point[] = [],
    left: number[] = [],
    indices: number[] = [];
  const push = (point: Point, shadow: number): number => {
    positions.push(point);
    left.push(1 - shadow);
    return positions.length - 1;
  };
  const triangle = (a: number, b: number, c: number) => void indices.push(a, b, c);
  if (filled) push(centroid, umbra);

  let nearest = 0;
  /** The corner of the ring nearest to a corner of the outline, walking on from the last. */
  const closest = (point: Point): Point => {
    const size = ring.length;
    let best = distanceSquared(point, ring[nearest]!);
    let index = nearest;
    let step = 1;
    let next = (index + step) % size;
    let distance = distanceSquared(point, ring[next]!);
    if (distance < best) {
      index = next;
      best = distance;
    } else step = size - 1;
    next = (index + step) % size;
    distance = distanceSquared(point, ring[next]!);
    while (distance < best) {
      index = next;
      best = distance;
      next = (index + step) % size;
      distance = distanceSquared(point, ring[next]!);
    }
    nearest = index;
    return ring[index]!;
  };

  const first = normal(polygon[count - 1]!, polygon[0]!, direction);
  if (!first) return undefined;
  const firstOutset = scaled(first, outset);
  const firstVertex = positions.length;
  let prevOutset = firstOutset,
    prevPoint = polygon[count - 1]!,
    prevUmbra = -1;

  /** The umbra vertex of a corner, and whether it is the one before it. */
  const inner = (point: Point): { readonly index: number; readonly same: boolean } => {
    const at = valid ? closest(point) : add(point, scaled(sub(centroid, point), 0.95));
    prevPoint = point;
    if (prevUmbra !== -1 && duplicate(at, positions[prevUmbra]!))
      return { index: prevUmbra, same: true };
    if (prevUmbra >= 0 && duplicate(at, positions[firstVertex]!))
      return { index: firstVertex, same: false };
    return { index: push(at, umbra), same: false };
  };

  const edge = (next: Point, nextNormal: Point, last: boolean): void => {
    let index: number,
      same = false;
    if (last) {
      index = firstVertex;
      prevPoint = next;
    } else ({ index, same } = inner(next));
    const penumbra = same || index === firstVertex ? positions.length - 1 : positions.length - 2;
    if (!same && filled) triangle(0, prevUmbra, index);
    push(add(next, nextNormal), 0);
    if (!same) triangle(prevUmbra, penumbra, index);
    triangle(penumbra, positions.length - 1, index);
    prevUmbra = index;
    prevOutset = nextNormal;
  };

  /** The fan around a corner, from the outset before it to the one after. */
  const arc = (nextNormal: Point, finish: boolean): boolean => {
    const theta = Math.atan2(cross(prevOutset, nextNormal), dot(prevOutset, nextNormal));
    const wanted = Math.abs(outset * theta * 0.25);
    let steps = Number.isFinite(wanted) && wanted < 65535 ? Math.floor(wanted + 0.5) : 0;
    const turn = steps > 0 ? theta / steps : 0;
    const sin = Math.sin(turn),
      cos = Math.cos(turn);
    if (steps > 0 && (sin === 0 || cos === 1)) steps = 0;
    let previous = prevOutset;
    for (let step = 0; step < steps - 1; step++) {
      const current = {
        x: previous.x * cos - previous.y * sin,
        y: previous.y * cos + previous.x * sin,
      };
      push(add(prevPoint, current), 0);
      triangle(prevUmbra, positions.length - 1, positions.length - 2);
      previous = current;
    }
    if (finish && steps) {
      push(add(prevPoint, nextNormal), 0);
      triangle(prevUmbra, positions.length - 1, positions.length - 2);
    }
    prevOutset = nextNormal;
    return steps > 0;
  };

  prevUmbra = inner(prevPoint).index;
  push(add(prevPoint, firstOutset), 0);
  edge(polygon[0]!, firstOutset, false);
  for (let index = 1; index < count; index++) {
    const next = normal(prevPoint, polygon[index]!, direction);
    if (!next) return undefined;
    const reach = scaled(next, outset);
    arc(reach, true);
    edge(polygon[index]!, reach, index === count - 1);
  }
  if (arc(firstOutset, false)) triangle(firstVertex, positions.length - 1, firstVertex + 1);
  else positions[firstVertex + 1] = positions.at(-1)!;
  if (positions.length > 65535) return undefined;
  return {
    positions: positions.flatMap((point) => [point.x, point.y]),
    coordinates: left.flatMap((value) => [value, 0]),
    indices,
    correction: 1,
    table: false,
  };
}

/**
 * The polygon Skia keeps an opaque caster's spot shadow outside of: the ends of its sides and
 * a point or two on each curve.
 */
function clipPolygon(contour: Contour, m: Matrix): Point[] {
  const out: Point[] = [];
  const map = (point: Point): Point => mapPoint(m, point.x, point.y);
  const mix = (points: readonly Point[], weights: readonly number[], scale = 1): Point => {
    let x = 0,
      y = 0;
    for (const [index, point] of points.entries()) {
      x += point.x * weights[index]!;
      y += point.y * weights[index]!;
    }
    return { x: x * scale, y: y * scale };
  };
  let from = map(contour.start);
  const start = from;
  for (const segment of contour.segments) {
    const to = map(segment.to);
    if (segment.kind === 'quad') out.push(mix([from, map(segment.control), to], [0.25, 0.5, 0.25]));
    else if (segment.kind === 'conic') {
      const w = segment.weight;
      out.push(mix([from, map(segment.control), to], [0.25, w * 0.5, 0.25], 1 / (0.5 + 0.5 * w)));
    } else if (segment.kind === 'cubic') {
      const weights = [0.32495117187, 0.44311523437, 0.20141601562, 0.03051757812];
      const points = [from, map(segment.a), map(segment.b), to];
      out.push(mix(points, weights), mix(points, [...weights].reverse()));
    }
    out.push(to);
    from = to;
  }
  if (from.x !== start.x || from.y !== start.y) out.push(start);
  return out;
}

/** Whether a point lies inside a convex polygon, as Skia tests the centroid of a shadow. */
function inside(polygon: readonly Point[], point: Point): boolean {
  const size = polygon.length;
  if (size < 3) return false;
  const turn = (index: number) =>
    cross(sub(polygon[(index + 1) % size]!, polygon[index]!), sub(point, polygon[index]!));
  const first = turn(0);
  for (let index = 1; index < size; index++) if (first * turn(index) <= 0) return false;
  return true;
}

// ---- Drawing.

function drawMesh(host: ShadowHost, canvas: number, mesh: Mesh, color: number): void {
  const { skia } = host,
    { m } = skia;
  const effect = host.effect(falloff, true);
  const count = mesh.positions.length / 2;
  if (!count || !mesh.indices.length) return;
  const indices = skia.alloc(mesh.indices.length * 2);
  new Uint16Array(m.HEAPU8.buffer, indices, mesh.indices.length).set(mesh.indices);
  const uniforms = [...premultiplied(color, mesh.table), mesh.correction, mesh.table ? 1 : 0];
  const shader = skia.own(
    'ref',
    m._sk_runtime_effect_make_shader(
      effect.pointer,
      skia.floats(uniforms),
      uniforms.length,
      0,
      0,
      0,
    ),
    'shadow shader',
  );
  try {
    const paint = skia.own('paint', m._sk_paint_new(), 'paint');
    try {
      m._sk_paint_set_shader(paint, shader);
      const vertices = skia.own(
        'vertices',
        m._sk_vertices_new(
          0,
          count,
          skia.floats(mesh.positions),
          skia.floats(mesh.coordinates),
          0,
          mesh.indices.length,
          indices,
        ),
        'shadow mesh',
      );
      try {
        // The mode blends colors of the vertices, which these have none of.
        m._sk_canvas_draw_vertices(canvas, vertices, 3, paint);
      } finally {
        skia.drop(vertices);
      }
    } finally {
      skia.drop(paint);
    }
  } finally {
    skia.drop(shader);
  }
}

/** `SkBlurMask::ConvertRadiusToSigma`. */
const sigmaOf = (radius: number): number => (radius > 0 ? 0.57735 * radius + 0.5 : 0);

/** A path of the space the canvas draws in, blurred, in one color. */
function drawBlurred(
  host: ShadowHost,
  canvas: number,
  path: number,
  color: number,
  radius: number,
  stroke: number,
): void {
  const { skia } = host,
    { m } = skia;
  const paint = skia.own('paint', m._sk_paint_new(), 'paint');
  try {
    m._sk_paint_set_color(
      paint,
      ((color >>> 16) & 255) / 255,
      ((color >>> 8) & 255) / 255,
      (color & 255) / 255,
      (color >>> 24) / 255,
    );
    if (stroke >= 0) {
      m._sk_paint_set_stroke_width(paint, stroke);
      // Stroke and fill.
      m._sk_paint_set_style(paint, 2);
    }
    const sigma = sigmaOf(radius);
    if (sigma > 0) {
      const blur = skia.own('ref', m._sk_mask_filter_blur(0, sigma, 0), 'mask filter');
      m._sk_paint_set_mask_filter(paint, blur);
      skia.drop(blur);
    }
    m._sk_canvas_draw_path(canvas, path, paint);
  } finally {
    skia.drop(paint);
  }
}

/**
 * Draws the shadow of a path. `matrix` takes the path to the space the canvas draws in now,
 * which is that of the device but for where its origin lies: lengths in it are pixels, and
 * down in it is down on the screen.
 */
export function drawShadow(
  host: ShadowHost,
  canvas: number,
  command: ShadowCommand,
  matrix: Matrix,
): void {
  const { skia } = host,
    { m } = skia;
  const height = Math.fround(command.devicePixelRatio) * Math.fround(command.elevation);
  if (!Number.isFinite(height) || !matrix.every(Number.isFinite)) return;
  const { ambient, spot } = tonalColors(command.color);
  const transparent = command.transparentOccluder;
  const perspective = matrix[6] !== 0 || matrix[7] !== 0 || matrix[8] !== 1;
  const [sx, kx, , ky, sy] = matrix as [number, number, number, number, number];
  const spotBlur = lightRadius * height;

  if (!perspective) {
    // `SkMatrix::rectStaysRect` and `isSimilarity`.
    const keepsRects =
      (kx === 0 && ky === 0 && sx !== 0 && sy !== 0) ||
      (sx === 0 && sy === 0 && kx !== 0 && ky !== 0);
    const alike =
      Math.abs(sx * kx + ky * sy) <= nearlyZero * nearlyZero &&
      Math.abs(sx * sx + ky * ky - (kx * kx + sy * sy)) <= nearlyZero * nearlyZero;
    const shape = keepsRects && alike ? caster(command.path) : undefined;
    if (shape === 'empty') return;
    if (shape) {
      const meshes = fastMeshes(shape, matrix, height, transparent);
      if (ambient >>> 24 && meshes.ambient) drawMesh(host, canvas, meshes.ambient, ambient);
      if (spot >>> 24 && meshes.spot) drawMesh(host, canvas, meshes.spot, spot);
      return;
    }
  }

  const outlines = contours(command.path);
  const single = !perspective && outlines.length === 1 ? outlines[0] : undefined;
  let ambientDone = !(ambient >>> 24),
    spotDone = !(spot >>> 24);
  if (single) {
    if (!ambientDone) {
      const shape = outline(single, matrix, 0);
      if (shape.polygon.length < 3 || !Number.isFinite(shape.area)) ambientDone = true;
      else if (shape.convex) {
        const outset = ambientBlurRadius(height);
        const inset = outset * ambientRecipAlpha(height) - outset;
        const mesh = convexMesh(shape, inset, outset, transparent);
        if (mesh) {
          drawMesh(host, canvas, mesh, ambient);
          ambientDone = true;
        }
      }
    }
    if (!spotDone) {
      const shape = outline(single, matrix, height);
      if (shape.polygon.length < 3 || !Number.isFinite(shape.area)) spotDone = true;
      else if (shape.convex) {
        const mesh = convexMesh(shape, spotBlur, spotBlur, true);
        if (mesh) {
          // An opaque caster hides the umbra under it, unless the shadow lies so far from it
          // that the middle of the shadow shows.
          const hidden = !transparent ? clipPolygon(single, matrix) : undefined;
          const xs = single.segments.flatMap((segment) => bounds(segment));
          xs.push(single.start);
          const box = mapRect(
            matrix,
            Math.min(...xs.map((point) => point.x)),
            Math.min(...xs.map((point) => point.y)),
            Math.max(...xs.map((point) => point.x)),
            Math.max(...xs.map((point) => point.y)),
          );
          const clipped =
            hidden !== undefined &&
            Math.abs(height) <= 0.5 * (box[3] - box[1]) &&
            inside(hidden, shape.centroid);
          if (clipped) {
            const count = m._sk_canvas_save(canvas);
            const cut = skia.own('path', m._sk_path_new(), 'path');
            try {
              m._sk_path_move_to(cut, hidden[0]!.x, hidden[0]!.y);
              for (const point of hidden.slice(1)) m._sk_path_line_to(cut, point.x, point.y);
              m._sk_path_close(cut);
              m._sk_canvas_clip_path(canvas, cut, 0, 0);
              drawMesh(host, canvas, mesh, spot);
            } finally {
              skia.drop(cut);
              m._sk_canvas_restore_to_count(canvas, count);
            }
          } else drawMesh(host, canvas, mesh, spot);
          spotDone = true;
        }
      }
    }
  }
  if (ambientDone && spotDone) return;

  // What Skia draws when it makes no mesh: the path of the device, blurred.
  const path = nativePath(skia, command.path);
  try {
    m._sk_path_transform(path, skia.floats(matrix));
    if (!ambientDone) {
      const outset = ambientBlurRadius(height);
      const radius = 0.5 * outset * ambientRecipAlpha(height);
      drawBlurred(host, canvas, path, ambient, radius, 0.5 * (outset - radius));
    }
    if (!spotDone) {
      m._sk_path_transform(path, skia.floats([1, 0, 0, 0, 1, height, 0, 0, 1]));
      drawBlurred(host, canvas, path, spot, spotBlur, -1);
    }
  } finally {
    skia.drop(path);
  }
}

/** The points that bound a segment. */
function bounds(segment: Segment): Point[] {
  switch (segment.kind) {
    case 'line':
      return [segment.to];
    case 'cubic':
      return [segment.a, segment.b, segment.to];
    default:
      return [segment.control, segment.to];
  }
}
