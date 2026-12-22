// SPDX-License-Identifier: BSD-3-Clause
import { invariant } from '../foundation/errors.ts';
import { WriteBuffer } from '../foundation/serialization.ts';
import {
  captureBorrowedFrame,
  freezeFrame,
  isCapturedFrame,
  paintFrameLimits,
  resourceKey,
  disposeFrame,
} from './frame.ts';
import { blendModes } from './paint.ts';
import type { PaintSnapshot } from './paint.ts';
import { pathOperationNames } from './path.ts';
import type { PathSnapshot } from './path.ts';
import type { PaintFrame, ResourceId, Rect } from './types.ts';
import { encodePaintEffects } from './paint-effects-wire.ts';
import type { EffectProgramResolver } from './paint-effects-wire.ts';
import { filterQualities } from './paint-effects-data.ts';
import {
  webFrameHeaderBytes,
  webFrameRecordBytes,
  webFrameMagic,
  webFrameWireVersion,
} from './web-frame-wire-format.ts';
export const frameWireVersion = 11;
export interface NativeFrameResource {
  readonly id: number;
  readonly generation: number;
}
export type NativeFrameResourceResolver = (resource: ResourceId) => NativeFrameResource;
interface WebFrameEncoding {
  readonly format: 'web';
  readonly allocate?: (byteLength: number) => Uint8Array;
  /**
   * For a receiver that holds GPU effect programs: write runtime effects that have one as a
   * reference to it instead of their sources.
   */
  readonly programs?: EffectProgramResolver;
}
const uint32 = (value: number, label: string) => {
  invariant(
    Number.isInteger(value) && value >= 0 && value <= 0xffffffff,
    'invalid-frame-wire',
    `${label} must fit uint32`,
  );
  return value;
};
/** Numbers of one record while a frame is encoded: op, color, six values, flags, id, generation. */
const recordFields = 11;
const keptFields = recordFields * paintFrameLimits.commands;
const noValues: readonly number[] = [];
// The records of one frame after another go through this array. An encode takes it while it runs:
// a resolver may encode the picture it prepares, and that encode then makes its own.
let spareFields: Float64Array | undefined;
/** Wire 11 adds bounded runtime shaders; native replay retains wires1..10. */
export function encodeFrame(
  frame: PaintFrame,
  resolve?: NativeFrameResourceResolver,
  web?: WebFrameEncoding,
): Uint8Array {
  const frozen = web
      ? isCapturedFrame(frame)
        ? frame
        : captureBorrowedFrame(frame.token, frame.commands)
      : freezeFrame(frame.token, frame.commands),
    bindings = new Map<string, NativeFrameResource>(),
    ids = new Map<number, string>();
  let fields = spareFields ?? new Float64Array(recordFields * 256),
    used = 0;
  spareFields = undefined;
  try {
    function native(resource: ResourceId): NativeFrameResource {
      const key = resourceKey(resource),
        previous = bindings.get(key);
      if (previous) return previous;
      invariant(resolve, 'invalid-frame-resource', 'Native resource mapping is required');
      const entry = resolve(resource),
        id = uint32(entry.id, 'resource id'),
        generation = web ? entry.generation : uint32(entry.generation, 'resource generation');
      invariant(
        id > 0 && generation === resource.generation && !ids.has(id),
        'invalid-frame-resource',
        'Stale or colliding native resource mapping',
      );
      const result = { id, generation };
      bindings.set(key, result);
      ids.set(id, key);
      return result;
    }
    /** Adds a record with the six values that start at `from`. Missing values are zero. */
    const record = (
      op: number,
      color = 0,
      values = noValues,
      flags = 0,
      id = 0,
      generation = 0,
      from = 0,
    ) => {
      if (used === fields.length) {
        const grown = new Float64Array(fields.length * 2);
        grown.set(fields);
        fields = grown;
      }
      fields[used] = op;
      fields[used + 1] = color;
      for (let n = 0; n < 6; n++) fields[used + 2 + n] = values[from + n] ?? 0;
      fields[used + 8] = flags;
      fields[used + 9] = id;
      fields[used + 10] = generation;
      used += recordFields;
    };
    const rectangle = (r: Rect) => [r.x, r.y, r.width, r.height];
    function paint(p: PaintSnapshot): void {
      const flags =
        (p.style === 'stroke' ? 1 : 0) |
        (['butt', 'round', 'square'].indexOf(p.strokeCap) << 1) |
        (['miter', 'round', 'bevel'].indexOf(p.strokeJoin) << 3) |
        (p.isAntiAlias ? 32 : 0) |
        (blendModes.indexOf(p.blendMode) << 6);
      record(10, p.color, [p.strokeWidth, p.strokeMiterLimit], flags);
      for (const row of encodePaintEffects(p, native, web !== undefined, web?.programs))
        record(row.op, row.color, row.values, row.flags, row.aux1, row.aux2);
    }
    function pathOperations(p: PathSnapshot): void {
      for (const item of p.operations) {
        record(23, pathOperationNames.indexOf(item.verb) + 1, item.values);
        if (item.verb === 'addRRect') record(26, 0, item.values, 0, 0, 0, 6);
      }
    }
    function path(op: 21 | 22, p: PathSnapshot, flags = 0): void {
      record(op, p.fillType === 'evenOdd' ? 1 : 0, [], flags, 0, p.operations.length);
      pathOperations(p);
    }
    function rounded(op: 24 | 25, values: readonly number[], flags = 0): void {
      record(op, 0, values, flags);
      record(26, 0, values, 0, 0, 0, 6);
    }
    for (const c of frozen.commands)
      switch (c.op) {
        case 'drawPicture': {
          const r = native(c.resource);
          record(35, 0, [], 0, r.id, r.generation);
          break;
        }
        case 'clear':
          record(1, c.color);
          break;
        case 'save':
          record(2);
          break;
        case 'restore':
          record(3);
          break;
        case 'transform':
          if (c.matrix.length === 16) {
            record(18, 0, c.matrix);
            record(19, 0, c.matrix, 0, 0, 0, 6);
            record(20, 0, c.matrix, 0, 0, 0, 12);
          } else record(4, 0, c.matrix);
          break;
        case 'clip':
          record(5, 0, rectangle(c.rect));
          break;
        case 'rect':
          record(6, c.color, rectangle(c.rect));
          break;
        case 'rrect':
          record(7, c.color, [...rectangle(c.rect), c.radius]);
          break;
        case 'image':
        case 'paragraph': {
          const r = native(c.resource);
          record(
            c.op === 'image' ? 8 : 9,
            0,
            c.op === 'image' ? rectangle(c.rect) : [c.x, c.y],
            0,
            r.id,
            r.generation,
          );
          break;
        }
        case 'drawImageRect':
        case 'drawImageNine': {
          const r = native(c.resource);
          paint(c.paint);
          record(
            c.op === 'drawImageRect' ? 31 : 33,
            0,
            rectangle(c.op === 'drawImageRect' ? c.src : c.center),
            filterQualities.indexOf(c.paint.filterQuality ?? 'none'),
            r.id,
            r.generation,
          );
          record(c.op === 'drawImageRect' ? 32 : 34, 0, rectangle(c.dst));
          break;
        }
        case 'drawRect':
        case 'drawOval':
          paint(c.paint);
          record(c.op === 'drawRect' ? 11 : 13, 0, rectangle(c.rect));
          break;
        case 'drawRRect':
          paint(c.paint);
          if ('rrect' in c) rounded(24, c.rrect.values);
          else record(12, 0, [...rectangle(c.rect), c.radius]);
          break;
        case 'drawLine':
          paint(c.paint);
          record(14, 0, [c.from.x, c.from.y, c.to.x, c.to.y]);
          break;
        case 'saveLayer':
          paint(c.paint);
          record(15, 0, c.bounds ? rectangle(c.bounds) : [], c.bounds ? 1 : 0);
          break;
        case 'saveBackdropFilter':
          paint(c.paint);
          record(38);
          break;
        case 'clipRect':
        case 'clipRRect': {
          const flags = (c.doAntiAlias ? 1 : 0) | (c.clipOp === 'difference' ? 2 : 0);
          if (c.op === 'clipRRect' && 'rrect' in c) rounded(25, c.rrect.values, flags);
          else
            record(
              c.op === 'clipRect' ? 16 : 17,
              0,
              [...rectangle(c.rect), ...(c.op === 'clipRRect' ? [c.radius] : [])],
              flags,
            );
          break;
        }
        case 'drawPath':
          paint(c.paint);
          path(21, c.path);
          break;
        case 'drawShadow':
          record(
            36,
            c.color,
            [c.elevation, c.devicePixelRatio],
            (c.transparentOccluder ? 1 : 0) | (c.path.fillType === 'evenOdd' ? 2 : 0),
            c.path.operations.length,
          );
          pathOperations(c.path);
          break;
        case 'drawPaint':
          paint(c.paint);
          record(37);
          break;
        case 'clipPath':
          path(22, c.path, (c.doAntiAlias ? 1 : 0) | (c.clipOp === 'difference' ? 2 : 0));
          break;
        default: {
          const unhandled: never = c;
          throw new Error('Unhandled paint command: ' + String((unhandled as { op: string }).op));
        }
      }
    const records = used / recordFields;
    if (web) {
      const byteLength = webFrameHeaderBytes + records * webFrameRecordBytes,
        bytes = web.allocate?.(byteLength) ?? new Uint8Array(byteLength);
      invariant(
        bytes.byteLength === byteLength,
        'invalid-frame-wire',
        'Web packet allocation length',
      );
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      [webFrameMagic, webFrameWireVersion, byteLength, records].forEach((value, index) =>
        view.setUint32(index * 4, value, true),
      );
      const token = frozen.token,
        metrics = token.metrics;
      [
        token.owner.generation,
        token.sequence,
        metrics.viewportGeneration,
        metrics.rendererGeneration,
        metrics.nativeContextGeneration ?? 0,
        metrics.nativeSurfaceGeneration ?? 0,
        metrics.physicalWidth,
        metrics.physicalHeight,
        metrics.logicalWidth,
        metrics.logicalHeight,
        metrics.scale,
      ].forEach((value, index) => view.setFloat64(16 + index * 8, value, true));
      for (
        let row = 0, at = webFrameHeaderBytes;
        row < used;
        row += recordFields, at += webFrameRecordBytes
      ) {
        view.setUint32(at, fields[row]!, true);
        view.setUint32(at + 4, fields[row + 1]!, true);
        view.setUint32(at + 8, fields[row + 8]!, true);
        view.setUint32(at + 12, fields[row + 9]!, true);
        view.setFloat64(at + 16, fields[row + 10]!, true);
        for (let n = 0; n < 6; n++) view.setFloat64(at + 24 + n * 8, fields[row + 2 + n]!, true);
      }
      return bytes;
    }
    const byteLength = 64 + records * 48,
      buffer = new WriteBuffer({ startCapacity: byteLength }),
      put = (value: number) =>
        buffer.putUint32(uint32(value, 'wire integer'), { endian: 'little' }),
      float = (value: number) => {
        invariant(
          Number.isFinite(value) && Number.isFinite(Math.fround(value)),
          'invalid-frame-wire',
          'Frame value must fit finite float32',
        );
        buffer.putFloat32(value, { endian: 'little' });
      };
    const t = frozen.token,
      m = t.metrics;
    for (const value of [
      0x494c5a4f,
      frameWireVersion,
      byteLength,
      records,
      t.owner.generation,
      m.viewportGeneration,
      m.rendererGeneration,
      t.sequence,
      m.physicalWidth,
      m.physicalHeight,
    ])
      put(value);
    invariant(m.scale <= 16, 'invalid-frame-wire', 'Native wire density exceeds 16');
    float(m.scale);
    put(m.nativeContextGeneration ?? 0);
    put(m.nativeSurfaceGeneration ?? 0);
    for (let i = 0; i < 12; i++) buffer.putUint8(0);
    // Final reserved bytes use scalar adds, preserving the exact-size owned buffer
    // without triggering WriteBuffer's source bulk-write growth at an exact fit.
    for (let row = 0; row < used; row += recordFields) {
      const op = fields[row]!,
        flags = fields[row + 8]!,
        id = fields[row + 9]!,
        generation = fields[row + 10]!;
      put(op);
      put(fields[row + 1]!);
      for (let n = 0; n < 6; n++) float(fields[row + 2 + n]!);
      put(op === 8 || op === 9 ? id : flags);
      put(op >= 27 ? id : op === 8 || op === 9 || op === 21 || op === 22 ? generation : 0);
      put(op >= 27 ? generation : 0);
      if (row + recordFields === used) for (let i = 0; i < 4; i++) buffer.putUint8(0);
      else put(0);
    }
    const result = buffer.done();
    return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  } finally {
    if (fields.length <= keptFields) spareFields = fields;
    if (frozen !== frame) disposeFrame(frozen);
  }
}
