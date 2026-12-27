// SPDX-License-Identifier: BSD-3-Clause
import { intersect } from '@urivf/core/ui/geometry';
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import type { PaintCommand, Rect, ResourceId } from '@urivf/core/ui/types';

/** One row of the shape list a native host replays on its own canvas, in logical pixels.
 *  `['c', x, y, width, height, antialias]` replaces the clip of the rows after it.
 *  `['r' | 'o' | 'l', a, b, c, d, color, flags, strokeWidth, miterLimit, ...radii]` draws a
 *  rectangle or rounded rectangle (x, y, width, height) or a line (two points). `flags` uses the
 *  bits of the Web frame wire: 1 stroke, cap << 1, join << 3, 32 antialias. A rounded rectangle
 *  ends with its top-left, top-right, bottom-right and bottom-left radii. */
export type NativeShape = readonly [string, ...number[]];

export const maxNativeShapes = 128;

const caps = { butt: 0, round: 1, square: 2 } as const;
const joins = { miter: 0, round: 1, bevel: 2 } as const;

/** Nine digits are enough for the float the native canvas stores. */
const short = (value: number) => Number(value.toPrecision(9));

function plain(paint: PaintSnapshot): boolean {
  return (
    paint.blendMode === 'srcOver' &&
    !paint.shader &&
    !paint.colorFilter &&
    !paint.imageFilter &&
    !paint.maskFilter &&
    !paint.invertColors
  );
}

function translation(matrix: readonly number[]): readonly [number, number] | undefined {
  if (
    matrix.length === 6 &&
    matrix[0] === 1 &&
    matrix[1] === 0 &&
    matrix[2] === 0 &&
    matrix[3] === 1
  )
    return [matrix[4]!, matrix[5]!];
  if (
    matrix.length === 16 &&
    matrix.every(
      (value, index) => index === 12 || index === 13 || value === (index % 5 === 0 ? 1 : 0),
    )
  )
    return [matrix[12]!, matrix[13]!];
}

/** A hard-edged clip draws the pixels whose centers it holds. */
function holdsPixel({ x, y, width, height }: Rect, antialias: boolean, scale: number): boolean {
  if (antialias) return width > 0 && height > 0;
  return (
    Math.round((x + width) * scale) > Math.round(x * scale) &&
    Math.round((y + height) * scale) > Math.round(y * scale)
  );
}

function radii(command: Extract<PaintCommand, { op: 'drawRRect' }>): {
  rect: Rect;
  corners: readonly number[];
} {
  if ('rrect' in command) {
    const [left, top, right, bottom, ...corners] = command.rrect.values;
    return { rect: { x: left, y: top, width: right - left, height: bottom - top }, corners };
  }
  return { rect: command.rect, corners: Array.from({ length: 8 }, () => command.radius) };
}

/** Flatten a platform view foreground into shapes the native canvas draws itself.
 *  Returns undefined when a visible command is not a solid rectangle, rounded rectangle or
 *  line, or when there are more than `maxNativeShapes` of them. */
export function foregroundShapes(
  commands: readonly PaintCommand[],
  bounds: Rect,
  scale: number,
): NativeShape[] | undefined {
  type State = { x: number; y: number; clip: Rect; antialias: boolean };
  const shapes: NativeShape[] = [];
  const stack: State[] = [{ x: 0, y: 0, clip: bounds, antialias: false }];
  let applied: State | undefined;
  let drawn = 0;
  const draw = (state: State, reach: Rect, row: NativeShape): boolean => {
    const visible = intersect(state.clip, reach);
    if (visible.width <= 0 || visible.height <= 0) return true;
    if (++drawn > maxNativeShapes) return false;
    if (
      !applied ||
      applied.antialias !== state.antialias ||
      applied.clip.x !== state.clip.x ||
      applied.clip.y !== state.clip.y ||
      applied.clip.width !== state.clip.width ||
      applied.clip.height !== state.clip.height
    ) {
      const { x, y, width, height } = state.clip;
      shapes.push(['c', short(x), short(y), short(width), short(height), Number(state.antialias)]);
      applied = { ...state };
    }
    shapes.push(row);
    return true;
  };
  const styled = (paint: PaintSnapshot) =>
    [
      paint.color,
      (paint.style === 'stroke' ? 1 : 0) |
        (caps[paint.strokeCap] << 1) |
        (joins[paint.strokeJoin] << 3) |
        (paint.isAntiAlias ? 32 : 0),
      short(paint.strokeWidth),
      short(paint.strokeMiterLimit),
    ] as const;
  // A stroke reaches half its width past the outline, further at a miter or a square cap.
  const reach = ({ x, y, width, height }: Rect, paint?: PaintSnapshot, line = false): Rect => {
    const stroke =
      paint && (line || paint.style === 'stroke')
        ? Math.max(paint.strokeWidth, 1 / scale) * Math.max(1, line ? 1 : paint.strokeMiterLimit)
        : 0;
    const margin = stroke + 1 / scale;
    return {
      x: x - margin,
      y: y - margin,
      width: width + 2 * margin,
      height: height + 2 * margin,
    };
  };
  for (const [index, command] of commands.entries()) {
    const state = stack.at(-1)!;
    if (command.op === 'save') {
      stack.push({ ...state });
      continue;
    }
    if (command.op === 'restore') {
      if (stack.length === 1) return;
      stack.pop();
      continue;
    }
    if (!holdsPixel(state.clip, state.antialias, scale)) {
      // Nothing below this clip reaches a pixel. Only its save depth matters.
      if (command.op === 'saveLayer' || command.op === 'saveBackdropFilter')
        stack.push({ ...state });
      continue;
    }
    const place = (rect: Rect): Rect => ({ ...rect, x: rect.x + state.x, y: rect.y + state.y });
    switch (command.op) {
      case 'clear':
        // The isolated range begins with its transparent clear.
        if (index !== 0 || command.color !== 0) return;
        break;
      case 'transform': {
        const offset = translation(command.matrix);
        if (!offset) return;
        state.x += offset[0];
        state.y += offset[1];
        break;
      }
      case 'clip':
        state.clip = intersect(state.clip, place(command.rect));
        break;
      case 'clipRect': {
        const rect = place(command.rect);
        if (command.clipOp === 'difference') {
          const cut = intersect(state.clip, rect);
          if (cut.width > 0 && cut.height > 0) return;
          break;
        }
        state.clip = intersect(state.clip, rect);
        state.antialias ||= command.doAntiAlias;
        break;
      }
      case 'rect':
      case 'rrect': {
        if (!(command.color >>> 24)) break;
        const rect = place(command.rect);
        const head = [short(rect.x), short(rect.y), short(rect.width), short(rect.height)] as const;
        const row: NativeShape =
          command.op === 'rect' || command.radius === 0
            ? ['r', ...head, command.color, 32, 0, 0]
            : [
                'o',
                ...head,
                command.color,
                32,
                0,
                0,
                ...Array.from({ length: 8 }, () => short(command.radius)),
              ];
        if (!draw(state, reach(rect), row)) return;
        break;
      }
      case 'drawRect':
      case 'drawRRect': {
        const { paint } = command;
        if (!plain(paint)) return;
        if (!(paint.color >>> 24)) break;
        const shape =
          command.op === 'drawRect' ? { rect: command.rect, corners: [] } : radii(command);
        const rect = place(shape.rect);
        const head = [short(rect.x), short(rect.y), short(rect.width), short(rect.height)] as const;
        const row: NativeShape = shape.corners.some((radius) => radius !== 0)
          ? ['o', ...head, ...styled(paint), ...shape.corners.map(short)]
          : ['r', ...head, ...styled(paint)];
        if (!draw(state, reach(rect, paint), row)) return;
        break;
      }
      case 'drawLine': {
        const { paint } = command;
        if (!plain(paint)) return;
        if (!(paint.color >>> 24)) break;
        const from = { x: command.from.x + state.x, y: command.from.y + state.y };
        const to = { x: command.to.x + state.x, y: command.to.y + state.y };
        const span = {
          x: Math.min(from.x, to.x),
          y: Math.min(from.y, to.y),
          width: Math.abs(from.x - to.x),
          height: Math.abs(from.y - to.y),
        };
        const row: NativeShape = [
          'l',
          short(from.x),
          short(from.y),
          short(to.x),
          short(to.y),
          ...styled(paint),
        ];
        if (!draw(state, reach(span, paint, true), row)) return;
        break;
      }
      default:
        return;
    }
  }
  return shapes;
}

/** Device pixels a rectangle covers completely. */
function inner({ x, y, width, height }: Rect, scale: number): Rect {
  // Absorb the float error of a logical edge that sits on a device pixel.
  const left = Math.ceil(x * scale - 1e-4);
  const top = Math.ceil(y * scale - 1e-4);
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.floor((x + width) * scale + 1e-4) - left),
    height: Math.max(0, Math.floor((y + height) * scale + 1e-4) - top),
  };
}

/** Device pixels whose centers a hard-edged rectangle holds. */
function centers({ x, y, width, height }: Rect, scale: number): Rect {
  const left = Math.round(x * scale);
  const top = Math.round(y * scale);
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.round((x + width) * scale) - left),
    height: Math.max(0, Math.round((y + height) * scale) - top),
  };
}

function contains(outer: Rect, { x, y, width, height }: Rect): boolean {
  return (
    x >= outer.x &&
    y >= outer.y &&
    x + width <= outer.x + outer.width &&
    y + height <= outer.y + outer.height
  );
}

/** Opaque axis-aligned rectangles these commands paint, as device pixels inside `within`.
 *  Whatever was painted below such a rectangle cannot show through it. A rectangle counts
 *  only under translations and rectangular clips, outside layers and filters. */
export function opaqueCovers(
  commands: readonly PaintCommand[],
  picture: (resource: ResourceId) => readonly PaintCommand[] | undefined,
  scale: number,
  within: Rect,
): Rect[] {
  type State = { x: number; y: number; clip: Rect; exact: boolean };
  const covers: Rect[] = [];
  let budget = 16_384;
  const walk = (list: readonly PaintCommand[], initial: State, depth: number): void => {
    const stack: State[] = [{ ...initial }];
    for (const command of list) {
      if (--budget < 0) return;
      const state = stack.at(-1)!;
      const place = (rect: Rect): Rect => ({ ...rect, x: rect.x + state.x, y: rect.y + state.y });
      const cover = (rect: Rect) => {
        if (!state.exact) return;
        const area = intersect(state.clip, inner(place(rect), scale));
        if (area.width > 0 && area.height > 0) covers.push(area);
      };
      const opaque = (paint: PaintSnapshot) =>
        paint.style === 'fill' && paint.color >>> 24 === 255 && plain(paint);
      switch (command.op) {
        case 'save':
          stack.push({ ...state });
          break;
        case 'saveLayer':
        case 'saveBackdropFilter':
          stack.push({ ...state, exact: false });
          break;
        case 'restore':
          if (stack.length > 1) stack.pop();
          break;
        case 'transform': {
          const offset = translation(command.matrix);
          if (offset) {
            state.x += offset[0];
            state.y += offset[1];
          } else state.exact = false;
          break;
        }
        case 'clip':
          state.clip = intersect(state.clip, centers(place(command.rect), scale));
          break;
        case 'clipRect':
          if (command.clipOp === 'difference') state.exact = false;
          else
            state.clip = intersect(
              state.clip,
              (command.doAntiAlias ? inner : centers)(place(command.rect), scale),
            );
          break;
        case 'clipRRect':
        case 'clipPath':
          state.exact = false;
          break;
        case 'drawPicture': {
          const nested = depth < 64 ? picture(command.resource) : undefined;
          if (nested) walk(nested, state, depth + 1);
          break;
        }
        case 'rect':
          if (command.color >>> 24 === 255) cover(command.rect);
          break;
        case 'rrect':
          if (command.color >>> 24 === 255 && command.radius === 0) cover(command.rect);
          break;
        case 'drawRect':
          if (opaque(command.paint)) cover(command.rect);
          break;
        case 'drawRRect': {
          if (!opaque(command.paint)) break;
          const { rect, corners } = radii(command);
          if (corners.every((radius) => radius === 0)) cover(rect);
          break;
        }
      }
    }
  };
  walk(commands, { x: 0, y: 0, clip: within, exact: true }, 0);
  return covers.filter(
    (area, index) =>
      !covers.some(
        (other, at) =>
          at !== index && contains(other, area) && (at < index || !contains(area, other)),
      ),
  );
}

export function subtractRect(rect: Rect, cut: Rect): Rect[] {
  const middle = intersect(rect, cut);
  if (middle.width <= 0 || middle.height <= 0) return [rect];
  const right = middle.x + middle.width,
    bottom = middle.y + middle.height;
  return [
    { x: rect.x, y: rect.y, width: rect.width, height: middle.y - rect.y },
    { x: rect.x, y: bottom, width: rect.width, height: rect.y + rect.height - bottom },
    { x: rect.x, y: middle.y, width: middle.x - rect.x, height: middle.height },
    { x: right, y: middle.y, width: rect.x + rect.width - right, height: middle.height },
  ].filter(({ width, height }) => width > 0 && height > 0);
}

/** Shrink a device-pixel region by the covers that cross it from one side, so that what is
 *  left is still one rectangle. `keep` names rectangles the result has to go on touching. */
export function uncovered(region: Rect, covers: readonly Rect[], keep: readonly Rect[]): Rect {
  for (let changed = true; changed;) {
    changed = false;
    for (const cover of covers) {
      const left = subtractRect(region, cover);
      const next = left[0];
      if (
        left.length !== 1 ||
        !next ||
        (next.width === region.width && next.height === region.height) ||
        keep.some((rect) => {
          const shared = intersect(next, rect);
          return shared.width <= 0 || shared.height <= 0;
        })
      )
        continue;
      region = next;
      changed = true;
    }
  }
  return region;
}

export const maxNativeHoles = 16;
const maxNativePieces = 8;

/** The parts of `covers` inside `region` as rectangles that do not overlap one another, the
 *  largest covers first. A cover is left out when the region around the holes would need more
 *  than a few rectangles, because every one of them replays the foreground. */
export function holesIn(region: Rect, covers: readonly Rect[]): Rect[] {
  let holes: Rect[] = [];
  const largest = [...covers].sort((a, b) => b.width * b.height - a.width * a.height);
  for (const cover of largest) {
    let pieces = [intersect(region, cover)].filter(({ width, height }) => width > 0 && height > 0);
    for (const hole of holes) pieces = pieces.flatMap((piece) => subtractRect(piece, hole));
    const next = [...holes, ...pieces];
    if (next.length <= maxNativeHoles && around(region, next).length <= maxNativePieces)
      holes = next;
  }
  return holes;
}

/** `region` without `holes`, as rectangles that do not overlap one another. */
export function around(region: Rect, holes: readonly Rect[]): Rect[] {
  let pieces = [region];
  for (const hole of holes) pieces = pieces.flatMap((piece) => subtractRect(piece, hole));
  return pieces;
}

/** The device pixels a logical rectangle touches. */
export function outerPixels({ x, y, width, height }: Rect, scale: number): Rect {
  const left = Math.floor(x * scale + 1e-4);
  const top = Math.floor(y * scale + 1e-4);
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.ceil((x + width) * scale - 1e-4) - left),
    height: Math.max(0, Math.ceil((y + height) * scale - 1e-4) - top),
  };
}

export function scaleRect({ x, y, width, height }: Rect, by: number): Rect {
  return { x: x * by, y: y * by, width: width * by, height: height * by };
}
