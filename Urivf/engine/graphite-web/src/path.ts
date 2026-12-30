// SPDX-License-Identifier: BSD-3-Clause
// Skia geometry from frame commands. A frame and `Path.contains` build the same path here,
// and neither needs a device.
import type { PathSnapshot } from '@urivf/core/ui/path';
import { pathOperationArities, pathOperationNames } from '@urivf/core/ui/path';
import type { Skia } from './skia.ts';

/**
 * The path of a snapshot, which the caller gives up with `skia.drop`. Paths are built for
 * each frame.
 */
export function nativePath(skia: Skia, value: PathSnapshot): number {
  const { m } = skia;
  const path = skia.own('path', m._sk_path_new(), 'path', 'path-invalid');
  try {
    if (value.fillType === 'evenOdd') m._sk_path_set_fill_type(path, 1);
    for (const { verb, values: v } of value.operations)
      switch (verb) {
        case 'moveTo':
          m._sk_path_move_to(path, v[0]!, v[1]!);
          break;
        case 'relativeMoveTo':
          m._sk_path_r_move_to(path, v[0]!, v[1]!);
          break;
        case 'lineTo':
          m._sk_path_line_to(path, v[0]!, v[1]!);
          break;
        case 'relativeLineTo':
          m._sk_path_r_line_to(path, v[0]!, v[1]!);
          break;
        case 'quadraticBezierTo':
          m._sk_path_quad_to(path, v[0]!, v[1]!, v[2]!, v[3]!);
          break;
        case 'relativeQuadraticBezierTo':
          m._sk_path_r_quad_to(path, v[0]!, v[1]!, v[2]!, v[3]!);
          break;
        case 'cubicTo':
          m._sk_path_cubic_to(path, v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!);
          break;
        case 'relativeCubicTo':
          m._sk_path_r_cubic_to(path, v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!);
          break;
        case 'conicTo':
          m._sk_path_conic_to(path, v[0]!, v[1]!, v[2]!, v[3]!, v[4]!);
          break;
        case 'relativeConicTo':
          m._sk_path_r_conic_to(path, v[0]!, v[1]!, v[2]!, v[3]!, v[4]!);
          break;
        case 'close':
          m._sk_path_close(path);
          break;
        case 'addRect':
          m._sk_path_add_rect_rn(path, skia.floats(v), 0);
          break;
        case 'addOval':
          // From the right, as CanvasKit adds it.
          m._sk_path_add_oval_rn(path, skia.floats(v), 0, 1);
          break;
        case 'addRRect':
          m._sk_path_add_rrect_rn(path, skia.floats(v), 0);
          break;
      }
  } catch (error) {
    skia.drop(path);
    throw error;
  }
  return path;
}

/**
 * The snapshot of a path query: `codes` holds the verb of each row a frame would carry and
 * zero for the corner row after `addRRect`; `values` six numbers a row. Nothing for rows no
 * frame carries.
 */
export function queryPath(
  codes: Uint8Array,
  values: Float64Array,
  evenOdd: boolean,
): PathSnapshot | undefined {
  if (values.length !== codes.length * 6 || values.some((value) => !Number.isFinite(value)))
    return undefined;
  const operations: PathSnapshot['operations'][number][] = [];
  let corners = false;
  for (let row = 0; row < codes.length; row++) {
    const code = codes[row]!,
      rowValues = Array.from(values.subarray(row * 6, row * 6 + 6));
    if (corners !== (code === 0) || code > 14) return undefined;
    if (corners) {
      const head = operations.at(-1)!;
      operations[operations.length - 1] = {
        verb: head.verb,
        values: [...head.values, ...rowValues],
      };
      corners = false;
      continue;
    }
    const verb = pathOperationNames[code - 1]!;
    corners = code === 14;
    operations.push({
      verb,
      values: corners ? rowValues : rowValues.slice(0, pathOperationArities[verb]),
    });
  }
  return corners ? undefined : { fillType: evenOdd ? 'evenOdd' : 'nonZero', operations };
}
