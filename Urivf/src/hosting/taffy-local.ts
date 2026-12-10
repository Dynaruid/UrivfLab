// SPDX-License-Identifier: BSD-3-Clause
// The four stateless checks that every layout repeats, computed in this realm.
// Each one mirrors its Rust command in engine/taffy/src/urivf_commands.rs bit
// for bit, including the inputs that the packet codec rejects before the engine
// sees them. tests/taffy-local.test.mjs compares both on random inputs.
import type {
  Bounds,
  BoxComparison,
  ConstraintVerdict,
  MeasuredSize,
  Size,
  SliverComparison,
  SliverRecord,
} from './taffy.generated.ts';

function f64(value: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) throw new RangeError('Invalid Taffy f64');
  return value;
}
function u32(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw new RangeError('Invalid Taffy u32');
  return value;
}
function bounds(value: Bounds): Bounds {
  f64(value.min_width);
  f64(value.max_width);
  f64(value.min_height);
  f64(value.max_height);
  return value;
}
// Bounds::valid
function valid(b: Bounds, applied: boolean): boolean {
  return (
    b.min_width >= 0 &&
    b.min_width <= b.max_width &&
    b.min_height >= 0 &&
    b.min_height <= b.max_height &&
    (!applied || (Number.isFinite(b.min_width) && Number.isFinite(b.min_height)))
  );
}
// f64::clamp keeps a negative zero that equals its lower bound. Math.max would not.
const clamp = (value: number, min: number, max: number) =>
  value < min ? min : value > max ? max : value;
// Bounds::constrain
const constrain = (b: Bounds, natural: Size): Size => ({
  width: clamp(natural.width, b.min_width, b.max_width),
  height: clamp(natural.height, b.min_height, b.max_height),
});
function sliver(value: SliverRecord): SliverRecord {
  u32(value.direction);
  u32(value.growth);
  u32(value.user);
  u32(value.cross_direction);
  f64(value.scroll);
  f64(value.preceding);
  f64(value.overlap);
  f64(value.paint);
  f64(value.cross);
  f64(value.viewport);
  f64(value.cache);
  f64(value.origin);
  return value;
}

export function compareBox(q: BoxComparison): ConstraintVerdict {
  const c = bounds(q.current),
    p = q.previous === null ? null : bounds(q.previous);
  return {
    valid: valid(c, true),
    same:
      p !== null &&
      p.min_width === c.min_width &&
      p.max_width === c.max_width &&
      p.min_height === c.min_height &&
      p.max_height === c.max_height,
  };
}

export function compareSliver(q: SliverComparison): ConstraintVerdict {
  const c = sliver(q.current),
    p = q.previous === null ? null : sliver(q.previous);
  if (typeof q.debug !== 'boolean') throw new TypeError('Invalid Taffy boolean');
  return {
    valid:
      !q.debug ||
      (c.direction < 4 &&
        c.cross_direction < 4 &&
        c.direction % 2 !== c.cross_direction % 2 &&
        c.growth < 2 &&
        c.user < 3 &&
        c.scroll >= 0 &&
        c.preceding >= 0 &&
        c.cross >= 0 &&
        c.paint >= 0 &&
        c.viewport >= 0 &&
        c.cache >= 0 &&
        c.origin <= 0),
    same:
      p !== null &&
      p.direction === c.direction &&
      p.growth === c.growth &&
      p.user === c.user &&
      p.cross_direction === c.cross_direction &&
      p.scroll === c.scroll &&
      p.preceding === c.preceding &&
      p.overlap === c.overlap &&
      p.paint === c.paint &&
      p.cross === c.cross &&
      p.viewport === c.viewport &&
      p.cache === c.cache &&
      p.origin === c.origin,
  };
}

export function measuredSize(q: MeasuredSize): Size {
  const b = bounds(q.bounds),
    width = f64(q.natural.width),
    height = f64(q.natural.height);
  if (!valid(b, true) || !(width >= 0 && height >= 0))
    throw new Error('Taffy measured_size: invalid measured box size');
  return constrain(b, q.natural);
}

export function delegateSize(q: MeasuredSize): Size {
  const b = bounds(q.bounds);
  f64(q.natural.width);
  f64(q.natural.height);
  if (!valid(b, false)) throw new Error('Taffy delegate_size: invalid custom layout dimensions');
  return constrain(b, q.natural);
}
