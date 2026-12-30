// SPDX-License-Identifier: BSD-3-Clause
// The one module that knows skia-wasm: which C exports of its Wasm the package calls, what
// they take and return, who frees what they make, and how their errors read. Everything else
// in the package goes through `Skia`. An upgrade of the npm package is checked here first:
// `checkSkiaModule` fails the start of the runtime for an export that is gone.
import type { EngineError, EngineFailureStage } from '@urivf/core/hosting/engine-module';

/** The npm release the package is built with, and the Skia milestone it was linked from. */
export const skiaWasm = Object.freeze({ version: '0.3.0', skia: 'm158b' });

/**
 * The C exports the package calls. Arguments and results are numbers: scalars, pointers into
 * the module's memory, and handles of its resource store.
 *
 * Who frees a result:
 * - `_sk_unref`: shaders, color, image and mask filters, surfaces, pictures, typefaces,
 *   runtime effects and font providers. A factory returns one reference; a paint or a filter
 *   given one keeps its own.
 * - `_sk_paint_delete`, `_sk_path_delete`, `_sk_font_delete`, `_sk_picture_recorder_delete`,
 *   `_sk_rn_paragraph_builder_delete`, `_sk_rn_paragraph_delete`, `_sk_vertices_unref`: the
 *   object of that kind. Vertices are counted apart from what `_sk_unref` takes.
 * - `_sk_resource_release`: a handle of the store, which is what an image is.
 * - `_sk_data_unref`: encoded bytes. `_free`: memory from `_malloc`.
 * - Nothing: a canvas, which belongs to its surface or recorder, and a result buffer, which
 *   the next call that returns one overwrites.
 */
const exportNames = [
  // The context of a device, and work that crosses surfaces.
  '_sk_init',
  '_sk_last_error',
  '_sk_tick',
  '_sk_submit',
  '_sk_unref',
  '_sk_resource_release',
  // Surfaces and images.
  '_sk_surface_from_texture',
  '_sk_surface_snapshot_rect',
  '_sk_offscreen_new',
  '_sk_offscreen_canvas',
  '_sk_offscreen_snapshot',
  '_sk_image_from_texture',
  '_sk_image_make_shader',
  // Canvas state.
  '_sk_canvas_save',
  '_sk_canvas_save_layer',
  '_sk_canvas_restore',
  '_sk_canvas_restore_to_count',
  '_sk_canvas_save_count',
  '_sk_canvas_translate',
  '_sk_canvas_scale',
  '_sk_canvas_concat',
  '_sk_canvas_set_matrix',
  '_sk_canvas_matrix',
  '_sk_canvas_clip_rect',
  '_sk_canvas_clip_rounded_rect',
  '_sk_canvas_clip_path',
  // Canvas draws.
  '_sk_canvas_clear',
  '_sk_canvas_draw_paint',
  '_sk_canvas_draw_rect',
  '_sk_canvas_draw_rounded_rect_corners',
  '_sk_canvas_draw_oval',
  '_sk_canvas_draw_line',
  '_sk_canvas_draw_path',
  '_sk_canvas_draw_image_rect_sampled',
  '_sk_canvas_draw_image_nine',
  '_sk_canvas_draw_picture',
  '_sk_canvas_draw_vertices',
  '_sk_vertices_new',
  '_sk_vertices_unref',
  // Pictures.
  '_sk_picture_recorder_new',
  '_sk_picture_recorder_delete',
  '_sk_picture_recorder_begin',
  '_sk_picture_recorder_finish',
  // Paints.
  '_sk_paint_new',
  '_sk_paint_delete',
  '_sk_paint_set_color',
  '_sk_paint_set_style',
  '_sk_paint_set_stroke_width',
  '_sk_paint_set_stroke_cap',
  '_sk_paint_set_stroke_join',
  '_sk_paint_set_stroke_miter',
  '_sk_paint_set_blend_mode',
  '_sk_paint_set_anti_alias',
  '_sk_paint_set_dither',
  '_sk_paint_set_shader',
  '_sk_paint_set_color_filter',
  '_sk_paint_set_image_filter',
  '_sk_paint_set_mask_filter',
  // Shaders and filters.
  '_sk_shader_linear_gradient',
  '_sk_shader_radial_gradient',
  '_sk_shader_conical_gradient',
  '_sk_shader_sweep_gradient',
  '_sk_shader_with_local_matrix',
  '_sk_color_filter_matrix',
  '_sk_color_filter_blend',
  '_sk_color_filter_compose',
  '_sk_color_filter_builtin',
  '_sk_image_filter_blur',
  '_sk_image_filter_blur_rn',
  '_sk_image_filter_color_filter',
  '_sk_image_filter_morphology',
  '_sk_image_filter_compose',
  '_sk_image_filter_matrix_transform',
  '_sk_image_filter_shader',
  '_sk_image_filter_crop',
  '_sk_mask_filter_blur',
  // Runtime effects, which need no device.
  '_sk_runtime_effect_make',
  '_sk_runtime_effect_uniform_count',
  '_sk_runtime_effect_uniform_size',
  '_sk_runtime_effect_uniform',
  '_sk_runtime_effect_uniform_name',
  '_sk_runtime_effect_make_shader',
  '_sk_runtime_effect_image_filter',
  '_sk_runtime_effect_image_filter_children',
  // Paths.
  '_sk_path_new',
  '_sk_path_delete',
  '_sk_path_move_to',
  '_sk_path_line_to',
  '_sk_path_quad_to',
  '_sk_path_conic_to',
  '_sk_path_cubic_to',
  '_sk_path_close',
  '_sk_path_r_move_to',
  '_sk_path_r_line_to',
  '_sk_path_r_quad_to',
  '_sk_path_r_conic_to',
  '_sk_path_r_cubic_to',
  '_sk_path_add_rect_rn',
  '_sk_path_add_oval_rn',
  '_sk_path_add_rrect_rn',
  '_sk_path_set_fill_type',
  '_sk_path_transform',
  '_sk_path_contains',
  '_sk_path_bounds',
  // Fonts. A typeface copies the bytes it is made of; a provider keeps the typefaces
  // registered with it, and a paragraph the provider it was built with.
  '_sk_typeface_from_data',
  '_sk_typeface_family',
  '_sk_typeface_glyphs',
  '_sk_typeface_font_provider_new',
  '_sk_typeface_font_provider_register',
  '_sk_font_mgr_match_family_style',
  '_sk_font_delete',
  '_sk_font_metrics',
  // Paragraphs, of the kind the package's React Native layer builds: styles come as a stream
  // of floats and a list of strings. `_sk_paragraph_metrics` is of the plain kind and is
  // given the paragraph inside one of these: see `Skia.paragraphMeasures`.
  '_sk_rn_paragraph_builder_new',
  '_sk_rn_paragraph_builder_delete',
  '_sk_rn_paragraph_builder_push',
  '_sk_rn_paragraph_builder_pop',
  '_sk_rn_paragraph_builder_add_text',
  '_sk_rn_paragraph_builder_add_placeholder',
  '_sk_rn_paragraph_builder_build',
  '_sk_rn_paragraph_delete',
  '_sk_rn_paragraph_layout',
  '_sk_rn_paragraph_paint',
  '_sk_rn_paragraph_metrics',
  '_sk_rn_paragraph_position_at',
  '_sk_rn_paragraph_rects_for_range',
  '_sk_rn_paragraph_rects_for_placeholders',
  '_sk_rn_paragraph_line_metrics',
  '_sk_rn_paragraph_visit',
  '_sk_rn_paragraph_visit_fonts',
  '_sk_paragraph_metrics',
] as const;

type ExportName = (typeof exportNames)[number];
type CExport = (...values: number[]) => number;

/** The module skia-wasm's Emscripten factory resolves with. */
export type SkiaModule = { readonly [name in ExportName]: CExport } & {
  /** Replaced when the memory grows: read them from the module at each use. */
  readonly HEAPU8: Uint8Array;
  readonly HEAPU32: Uint32Array;
  readonly HEAPF32: Float32Array;
  readonly HEAPF64: Float64Array;
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  readonly WebGPU: {
    /** Returns a `WGPUDevice` the module owns one reference of. */
    importJsDevice(device: object): number;
    /** Returns a `WGPUTexture` the module owns one reference of. */
    importJsTexture(texture: object): number;
  };
};

type Failure = new (
  stage: EngineFailureStage,
  message: string,
  options?: ErrorOptions,
) => EngineError;

/** Fails with `module`, naming the export, when the Wasm lacks one the package calls. */
export function checkSkiaModule(value: unknown, Failure: Failure): SkiaModule {
  const module = value as Record<string, unknown> | null;
  const missing = (name: string) =>
    new Failure(
      'module',
      `skia-wasm ${skiaWasm.version} is expected to export ${name}, which this module lacks`,
    );
  if (!module || typeof module !== 'object') throw missing('a module');
  for (const name of ['_malloc', '_free', ...exportNames])
    if (typeof module[name] !== 'function') throw missing(name);
  for (const name of ['HEAPU8', 'HEAPU32', 'HEAPF32', 'HEAPF64'])
    if (!ArrayBuffer.isView(module[name])) throw missing(name);
  const gpu = module.WebGPU as Record<string, unknown> | undefined;
  for (const name of ['importJsDevice', 'importJsTexture'])
    if (typeof gpu?.[name] !== 'function') throw missing('WebGPU.' + name);
  return module as unknown as SkiaModule;
}

/** How a native object is given up. */
export type Kind =
  | 'ref'
  | 'paint'
  | 'path'
  | 'font'
  | 'recorder'
  | 'builder'
  | 'paragraph'
  | 'vertices'
  | 'data'
  | 'memory';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let instances = 0;

/**
 * One Wasm instance of Skia. It holds at most one Graphite context, on one device, for as long
 * as it lives; what it makes is of no use to another instance.
 */
export class Skia {
  /** Tells instances apart: an object made by one is never handed to another. */
  readonly generation = ++instances;
  /** The instance was given a device. It holds that context for good. */
  contextual = false;
  /** Objects the package owns, by address, with how many references of each it owes. */
  private readonly owned = new Map<number, { readonly kind: Kind; count: number }>();
  private readonly handles = new Set<number>();
  private block = 0;
  private size = 0;
  private used = 0;
  private retired: number[] = [];

  constructor(
    readonly m: SkiaModule,
    private readonly Failure: Failure,
  ) {}

  /** What the module said of its last failure. */
  error(): string {
    return this.text(this.m._sk_last_error()) || 'Skia gave no reason';
  }

  /** The module made nothing: fails with what it said, as a failure of `stage`. */
  fail(stage: EngineFailureStage, what: string): never {
    throw new this.Failure(stage, `${what}: ${this.error()}`);
  }

  // ---- Ownership.

  /** Takes a reference a factory returned. Zero fails with the module's reason. */
  own(
    kind: Kind,
    pointer: number,
    what: string,
    stage: EngineFailureStage = 'frame-render',
  ): number {
    if (!pointer) this.fail(stage, `Skia made no ${what}`);
    const held = this.owned.get(pointer);
    if (held) {
      if (held.kind !== kind)
        throw new this.Failure('panic', `Skia returned a ${kind} where a ${held.kind} lives`);
      held.count++;
    } else this.owned.set(pointer, { kind, count: 1 });
    return pointer;
  }

  /** Gives up one reference taken with `own`. One that is not owed fails: a double free. */
  drop(pointer: number): void {
    const held = this.owned.get(pointer);
    if (!held) throw new this.Failure('panic', 'A Skia object was given up twice, or never taken');
    if (--held.count === 0) this.owned.delete(pointer);
    const { m } = this;
    switch (held.kind) {
      case 'ref':
        m._sk_unref(pointer);
        break;
      case 'paint':
        m._sk_paint_delete(pointer);
        break;
      case 'path':
        m._sk_path_delete(pointer);
        break;
      case 'recorder':
        m._sk_picture_recorder_delete(pointer);
        break;
      case 'memory':
        m._free(pointer);
        break;
      case 'font':
        m._sk_font_delete(pointer);
        break;
      case 'builder':
        m._sk_rn_paragraph_builder_delete(pointer);
        break;
      case 'paragraph':
        m._sk_rn_paragraph_delete(pointer);
        break;
      case 'vertices':
        m._sk_vertices_unref(pointer);
        break;
      default:
        throw new this.Failure('panic', `Skia objects of kind ${held.kind} are not released here`);
    }
  }

  /** Takes a handle of the module's store: an image. */
  hold(handle: number, what: string, stage: EngineFailureStage = 'frame-render'): number {
    if (!handle) this.fail(stage, `Skia made no ${what}`);
    if (this.handles.has(handle))
      throw new this.Failure('panic', 'Skia returned a handle that is still held');
    this.handles.add(handle);
    return handle;
  }

  release(handle: number): void {
    if (!this.handles.delete(handle))
      throw new this.Failure('panic', 'A Skia handle was released twice, or never held');
    this.m._sk_resource_release(handle);
  }

  /** Objects and handles not given up yet. */
  get live(): number {
    let count = this.handles.size;
    for (const held of this.owned.values()) count += held.count;
    return count;
  }

  // ---- Arguments. Scratch memory lasts until `reset`, which the caller of a group of calls
  // makes before it writes the arguments of the next group.

  reset(): void {
    this.used = 0;
    if (this.retired.length) {
      for (const block of this.retired) this.m._free(block);
      this.retired = [];
    }
  }

  alloc(bytes: number): number {
    const aligned = (bytes + 7) & ~7;
    if (this.used + aligned > this.size) {
      if (this.block) this.retired.push(this.block);
      this.size = Math.max(4096, this.size * 2, aligned);
      this.block = this.m._malloc(this.size);
      if (!this.block) throw new this.Failure('panic', 'Skia memory is exhausted');
      this.used = 0;
    }
    const pointer = this.block + this.used;
    this.used += aligned;
    return pointer;
  }

  floats(values: ArrayLike<number>): number {
    const pointer = this.alloc(values.length * 4);
    this.m.HEAPF32.set(values, pointer >> 2);
    return pointer;
  }

  ints(values: ArrayLike<number>): number {
    const pointer = this.alloc(values.length * 4);
    this.m.HEAPU32.set(values, pointer >> 2);
    return pointer;
  }

  /** UTF-8 with a NUL after it. `length` is the byte length without the NUL. */
  string(text: string): { readonly pointer: number; readonly length: number } {
    const bytes = encoder.encode(text);
    const pointer = this.alloc(bytes.length + 1);
    const heap = this.m.HEAPU8;
    heap.set(bytes, pointer);
    heap[pointer + bytes.length] = 0;
    return { pointer, length: bytes.length };
  }

  /** `left, top, right, bottom` of a rectangle given by its corner and size. */
  ltrb(x: number, y: number, width: number, height: number): number {
    const pointer = this.alloc(16);
    const heap = this.m.HEAPF32,
      at = pointer >> 2;
    heap[at] = x;
    heap[at + 1] = y;
    heap[at + 2] = x + width;
    heap[at + 3] = y + height;
    return pointer;
  }

  /** Bytes copied into memory of their own, which the caller gives up with `drop`. */
  bytes(value: Uint8Array): number {
    const pointer = this.m._malloc(Math.max(1, value.byteLength));
    if (!pointer) throw new this.Failure('panic', 'Skia memory is exhausted');
    this.m.HEAPU8.set(value, pointer);
    return this.own('memory', pointer, 'memory');
  }

  // ---- Results. A result buffer is the module's own and the next call overwrites it, so
  // these copy.

  text(pointer: number): string {
    if (!pointer) return '';
    const heap = this.m.HEAPU8;
    let end = pointer;
    while (heap[end] !== 0) end++;
    return decoder.decode(heap.slice(pointer, end));
  }

  f32(pointer: number, count: number): number[] {
    if (!pointer) return [];
    const at = pointer >> 2;
    return Array.from(this.m.HEAPF32.subarray(at, at + count));
  }

  /** A list the module returns as a count and then `each` numbers for every entry. */
  list(pointer: number, each: number): Float32Array {
    if (!pointer) return new Float32Array(0);
    const heap = this.m.HEAPF32,
      at = pointer >> 2;
    return heap.slice(at + 1, at + 1 + heap[at]! * each);
  }

  // ---- Paragraphs.

  /**
   * What a laid-out paragraph measures: its height, baselines, widths and whether lines were
   * cut. The paragraph functions of the React Native layer tell neither the baselines nor the
   * cut, and those of the plain layer do, for a pointer of another kind. An object of the
   * first kind starts with the pointer of the second (`struct ParagraphObject` of
   * `rn_paragraph.cpp`), which is read here. The two layers must then agree on everything both
   * tell, and on the number of lines: a release that keeps a paragraph otherwise fails here.
   */
  paragraphMeasures(
    paragraph: number,
    lines?: number,
  ): {
    readonly height: number;
    readonly alphabetic: number;
    readonly ideographic: number;
    readonly minWidth: number;
    readonly maxWidth: number;
    readonly longest: number;
    readonly exceeded: boolean;
  } {
    const { m } = this;
    const [height, , minWidth, maxWidth, longest] = this.f32(
      m._sk_rn_paragraph_metrics(paragraph),
      5,
    );
    const inner = m.HEAPU32[paragraph >> 2]!;
    const plain = inner ? this.f32(m._sk_paragraph_metrics(inner), 9) : [];
    if (
      !Object.is(plain[0], height) ||
      !Object.is(plain[1], longest) ||
      !Object.is(plain[3], minWidth) ||
      !Object.is(plain[4], maxWidth) ||
      (lines !== undefined && plain[8] !== lines)
    )
      throw new this.Failure(
        'module',
        `skia-wasm ${skiaWasm.version} is expected to keep a paragraph first in the object of _sk_rn_paragraph_builder_build, which this module does not`,
      );
    return {
      height: height!,
      alphabetic: plain[5]!,
      ideographic: plain[6]!,
      minWidth: minWidth!,
      maxWidth: maxWidth!,
      longest: longest!,
      exceeded: plain[7] !== 0,
    };
  }
}
