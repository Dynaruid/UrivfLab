// SPDX-License-Identifier: BSD-3-Clause
// Wire 6 value records. Counts include every gradient stop and matrix row.
//
// A runtime effect is written inline, with its SkSL and WebGL2 sources, or, for a receiver
// that holds the effect's GPU program, as a reference to the program and its inputs: the
// Web frame wire's program references. A renderer without SkSL reads every effect that way, one
// with SkSL those that have none.
import type { PaintSnapshot } from './paint.ts';
import { blendModeValues as blendModes } from './blend-mode-data.ts';
import {
  tileModes,
  filterQualities,
  blurStyles,
  variableBlurQualities,
} from './paint-effects-data.ts';
import type {
  ShaderSnapshot,
  ColorFilterSnapshot,
  ImageFilterSnapshot,
} from './paint-effects-data.ts';
import type { ResourceId } from './types.ts';
export interface EffectWireRecord {
  readonly op: 27 | 28 | 29 | 30;
  readonly color: number;
  readonly values: readonly number[];
  readonly flags: number;
  readonly aux1: number;
  readonly aux2: number;
}
/** Gives a GPU effect program (`GpuEffectProgram` JSON) the identity a receiver knows it by. */
export type EffectProgramResolver = (gpu: string) => number;
/** Effect codes of program references. */
export const effectReference = Object.freeze({ filter: 31, shader: 6 });
/** How the receiver of a frame takes runtime effects. */
export interface EffectReceiver {
  /** Names the GPU programs the receiver holds. Absent for one that holds none. */
  readonly programs?: EffectProgramResolver;
  /**
   * The receiver runs SkSL itself. An effect with SkSL is written inline even when it has a GPU
   * program, except one that takes parameter bytes: only its program reads those.
   */
  readonly sksl?: boolean;
}
const payloadRows = (count: number) => Math.ceil(count / 6);
/** Whether an effect is written as a reference. Counting and writing records both ask this. */
function referenced(
  value: { readonly gpu?: string; readonly source: string; readonly gpuInput?: unknown },
  receiver: EffectReceiver | undefined,
): value is { readonly gpu: string; readonly source: string } {
  return (
    receiver?.programs !== undefined &&
    value.gpu !== undefined &&
    !(receiver.sksl && value.source && !value.gpuInput)
  );
}
/** Parameter bytes travel four to a value. */
function packedBytes(bytes: readonly number[]): number[] {
  const values: number[] = [];
  for (let at = 0; at < bytes.length; at += 4)
    values.push(
      ((bytes[at] ?? 0) |
        ((bytes[at + 1] ?? 0) << 8) |
        ((bytes[at + 2] ?? 0) << 16) |
        ((bytes[at + 3] ?? 0) << 24)) >>>
        0,
    );
  return values;
}
export function paintHasEffects(value: PaintSnapshot): boolean {
  return !!(
    value.shader ||
    value.colorFilter ||
    value.imageFilter ||
    value.maskFilter ||
    (value.filterQuality && value.filterQuality !== 'none') ||
    value.invertColors ||
    value.dither
  );
}
function colorCount(value: ColorFilterSnapshot): number {
  return value.kind === 'colorMatrix' ? 5 : 1;
}
function imageCount(value: ImageFilterSnapshot, receiver?: EffectReceiver): number {
  switch (value.kind) {
    case 'compose':
      return 1 + imageCount(value.outer, receiver) + imageCount(value.inner, receiver);
    case 'matrix':
      return 4;
    case 'blur':
      return value.bounds ? 2 : 1;
    case 'runtimeFilter':
      if (referenced(value, receiver))
        return (
          2 +
          payloadRows(
            value.gpuInput ? Math.ceil(value.gpuInput.bytes.length / 4) : value.uniforms.length,
          )
        );
      return (
        2 +
        Math.ceil(value.source.length / 18) +
        Math.ceil(value.uniforms.length / 6) +
        Math.ceil((value.webGL2?.length ?? 0) / 18)
      );
    case 'variableBlur':
      return 1;
    case 'dilate':
    case 'erode':
      return 1;
    default:
      return colorCount(value);
  }
}
function shaderCount(value: ShaderSnapshot, receiver?: EffectReceiver): number {
  if (value.kind === 'runtime' && referenced(value, receiver))
    return 1 + payloadRows(value.uniforms.length);
  return value.kind === 'runtime'
    ? 1 + Math.ceil(value.source.length / 18) + Math.ceil(value.uniforms.length / 6)
    : value.kind === 'image'
      ? 4
      : 1 + value.colors.length + (value.matrix ? 3 : 0);
}
export function paintEffectRecordCount(value: PaintSnapshot, receiver?: EffectReceiver): number {
  return paintHasEffects(value)
    ? 1 +
        (value.shader ? shaderCount(value.shader, receiver) : 0) +
        (value.colorFilter ? colorCount(value.colorFilter) : 0) +
        (value.imageFilter ? imageCount(value.imageFilter, receiver) : 0) +
        (value.maskFilter ? 1 : 0)
    : 0;
}
export function encodePaintEffects(
  value: PaintSnapshot,
  resolve: (resource: ResourceId) => { id: number; generation: number },
  preserveImplicitStops = false,
  receiver?: EffectReceiver,
): readonly EffectWireRecord[] {
  if (!paintHasEffects(value)) return [];
  const rows: EffectWireRecord[] = [],
    record = (
      op: EffectWireRecord['op'],
      color = 0,
      values: readonly number[] = [],
      flags = 0,
      aux1 = 0,
      aux2 = 0,
    ) => rows.push({ op, color, values, flags, aux1, aux2 });
  const matrix = (values: readonly number[]) => {
    for (let at = 0; at < values.length; at += 6) record(30, 0, values.slice(at, at + 6));
  };
  const program = (source: string, uniforms: readonly number[]) => {
    if (!source) throw new TypeError('A WGSL-only effect requires a GPU program reference');
    const packed: number[] = [];
    for (let n = 0; n < source.length; n += 3)
      packed.push(
        source.charCodeAt(n) |
          ((source.charCodeAt(n + 1) || 0) << 8) |
          ((source.charCodeAt(n + 2) || 0) << 16),
      );
    matrix(packed);
    matrix(uniforms);
  };
  const color = (filter: ColorFilterSnapshot) => {
    switch (filter.kind) {
      case 'colorMode':
        record(28, 10, [], blendModes.indexOf(filter.blendMode), filter.color);
        break;
      case 'colorMatrix':
        record(28, 11);
        matrix(filter.matrix);
        break;
      case 'linearToSrgb':
        record(28, 12);
        break;
      case 'srgbToLinear':
        record(28, 13);
        break;
    }
  };
  const image = (filter: ImageFilterSnapshot): void => {
    switch (filter.kind) {
      case 'runtimeFilter':
        if (referenced(filter, receiver)) {
          // Payload kind in the flags: 0 for float uniforms, 1 for std140 parameter bytes.
          const input = filter.gpuInput;
          const payload = input ? packedBytes(input.bytes) : filter.uniforms;
          record(
            28,
            effectReference.filter,
            [filter.samplingRadius, input?.time ?? 0, input?.resolutionScale ?? 1],
            input ? 1 : 0,
            receiver!.programs!(filter.gpu),
            input ? input.bytes.length : filter.uniforms.length,
          );
          record(30, 0, [
            filter.bounds.x,
            filter.bounds.y,
            filter.bounds.width,
            filter.bounds.height,
          ]);
          matrix(payload);
          break;
        }
        record(
          28,
          filter.webGL2 ? 27 : 25,
          [filter.samplingRadius],
          filter.webGL2?.length ?? 0,
          filter.source.length,
          filter.uniforms.length,
        );
        record(30, 0, [
          filter.bounds.x,
          filter.bounds.y,
          filter.bounds.width,
          filter.bounds.height,
        ]);
        program(filter.source, filter.uniforms);
        if (filter.webGL2) program(filter.webGL2, []);
        break;
      case 'variableBlur':
        record(
          28,
          26,
          [
            filter.bounds.x,
            filter.bounds.y,
            filter.bounds.width,
            filter.bounds.height,
            filter.startSigma,
            filter.endSigma,
          ],
          variableBlurQualities.indexOf(filter.quality) * 2 + (filter.axis === 'vertical' ? 1 : 0),
        );
        break;
      case 'blur':
        record(
          28,
          20,
          [filter.sigmaX, filter.sigmaY],
          (filter.tileMode === null ? 4 : tileModes.indexOf(filter.tileMode)) |
            (filter.bounds ? 8 : 0),
        );
        if (filter.bounds) {
          const b = filter.bounds;
          record(30, 0, [b.x, b.y, b.width, b.height]);
        }
        break;
      case 'dilate':
      case 'erode':
        record(28, filter.kind === 'dilate' ? 21 : 22, [filter.radiusX, filter.radiusY]);
        break;
      case 'matrix':
        record(28, 23, [], filterQualities.indexOf(filter.filterQuality));
        matrix(filter.matrix);
        break;
      case 'compose':
        record(28, 24);
        image(filter.outer);
        image(filter.inner);
        break;
      default:
        color(filter);
    }
  };
  record(
    27,
    0,
    [
      value.shader ? shaderCount(value.shader, receiver) : 0,
      value.colorFilter ? colorCount(value.colorFilter) : 0,
      value.imageFilter ? imageCount(value.imageFilter, receiver) : 0,
      value.maskFilter ? 1 : 0,
    ],
    filterQualities.indexOf(value.filterQuality ?? 'none') |
      (value.invertColors ? 4 : 0) |
      (value.dither ? 8 : 0),
  );
  if (value.shader) {
    const shader = value.shader;
    if (shader.kind === 'runtime' && referenced(shader, receiver)) {
      record(
        28,
        effectReference.shader,
        [],
        0,
        receiver!.programs!(shader.gpu),
        shader.uniforms.length,
      );
      matrix(shader.uniforms);
    } else if (shader.kind === 'runtime') {
      record(28, 5, [], 0, shader.source.length, shader.uniforms.length);
      program(shader.source, shader.uniforms);
    } else if (shader.kind === 'image') {
      const resource = resolve(shader.image);
      record(
        28,
        4,
        [],
        tileModes.indexOf(shader.tileModeX) |
          (tileModes.indexOf(shader.tileModeY) << 2) |
          ((shader.filterQuality === null ? 4 : filterQualities.indexOf(shader.filterQuality)) <<
            4),
        resource.id,
        resource.generation,
      );
      matrix(shader.matrix);
    } else {
      record(
        28,
        shader.kind === 'linear' ? 1 : shader.kind === 'radial' ? 2 : 3,
        shader.points,
        tileModes.indexOf(shader.tileMode) |
          (shader.matrix ? 4 : 0) |
          (preserveImplicitStops && shader.stops === null ? 8 : 0),
        shader.colors.length,
      );
      for (let n = 0; n < shader.colors.length; n++)
        record(29, shader.colors[n]!, [shader.stops?.[n] ?? n / (shader.colors.length - 1)]);
      if (shader.matrix) matrix(shader.matrix);
    }
  }
  if (value.colorFilter) color(value.colorFilter);
  if (value.imageFilter) image(value.imageFilter);
  if (value.maskFilter)
    record(28, 30, [value.maskFilter.sigma], blurStyles.indexOf(value.maskFilter.style));
  return rows;
}
