// SPDX-License-Identifier: BSD-3-Clause
import { sha256 as portableSha256 } from '@noble/hashes/sha2.js';

/** GPU API a Vello surface draws with. */
export type VelloApi = 'webgpu' | 'webgl2';

/** Written by the package build next to the files it describes. */
export interface VelloRuntimeManifest {
  readonly schema: 'urivf.vello/v1';
  readonly abi: 4;
  readonly version: string;
  readonly engine: {
    readonly velloGpu: string;
    readonly wgpu: string;
    readonly wasmBindgen: string;
  };
  readonly files: readonly {
    readonly id: 'vello-web.mjs' | 'vello-web.wasm';
    readonly path: string;
    readonly sha256: string;
  }[];
}

/**
 * The step that failed. The first group is the runtime: what it needs of the browser, then
 * its files. The second is the GPU, the third a frame. Every frame stage but `frame-fence`
 * fails before the GPU receives the frame.
 */
export type VelloFailureStage =
  | 'wasm-simd'
  | 'manifest'
  | 'missing-file'
  | 'integrity'
  | 'module'
  | 'canvas-realm'
  | 'webgpu-unavailable'
  | 'webgpu-adapter'
  | 'webgpu-device'
  | 'webgpu-surface'
  | 'webgl2-context'
  | 'webgl2-renderer'
  | 'surface-lost'
  | 'frame-size'
  | 'frame-decode'
  | 'frame-scene'
  | 'frame-rasters'
  | 'frame-unsupported'
  | 'frame-render'
  | 'frame-fence'
  | 'picture-budget'
  | 'image-size'
  | 'image-budget'
  | 'raster-budget'
  | 'program-invalid'
  | 'program-compile'
  | 'program-budget'
  | 'panic';

/** Commands a frame needs that the renderer cannot draw yet. */
export interface VelloUnsupported {
  /** Commands refused in the frame and the pictures it draws. */
  readonly count: number;
  /** Their Web frame wire opcodes, ascending. */
  readonly opcodes: readonly number[];
  /** Picture identities around the first refused command, outermost first. */
  readonly pictures: readonly number[];
  /** What the renderer refused about those commands, such as `blend mode clear`. */
  readonly reasons: readonly string[];
}

/** A paragraph raster the frame needs before it can draw. */
export interface VelloRasterNeed {
  readonly id: number;
  /** Raster pixels per paragraph unit. */
  readonly scale: number;
  /**
   * How far right of the raster's pixel grid to draw the glyphs, in quarters of a pixel: the
   * quarter pixel the paragraph's origin falls on, where Ganesh places glyphs.
   */
  readonly phase: number;
  /** The part of the paragraph the frame shows, in paragraph units. */
  readonly visible: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  /**
   * Grid cells, as `[column, row]`, of the raster the surface holds that the frame shows and
   * the surface lacks. Empty when it holds no raster at this scale and phase: draw the cells
   * `visible` touches then.
   */
  readonly cells: readonly (readonly [number, number])[];
}

/** Reads `id, scale, phase, left, top, right, bottom, cell count, cells…` records. */
function rasterNeeds(values: Float64Array): VelloRasterNeed[] {
  const needs: VelloRasterNeed[] = [];
  for (let at = 0; at + 8 <= values.length;) {
    const [id, scale, phase, left, top, right, bottom, count] = values.subarray(at, at + 8);
    at += 8;
    const cells: [number, number][] = [];
    for (let cell = 0; cell < count! && at + 2 <= values.length; cell++, at += 2)
      cells.push([values[at]!, values[at + 1]!]);
    needs.push({
      id: id!,
      scale: scale!,
      phase: phase!,
      visible: { left: left!, top: top!, right: right!, bottom: bottom! },
      cells,
    });
  }
  return needs;
}

export class VelloError extends Error {
  constructor(
    readonly stage: VelloFailureStage,
    message: string,
    options?: ErrorOptions,
    readonly unsupported?: VelloUnsupported,
    /** For `frame-rasters`: the paragraphs to rasterize before submitting again. */
    readonly rasters?: readonly VelloRasterNeed[],
  ) {
    super(message, options);
    this.name = 'VelloError';
  }
}

export interface VelloTarget {
  /** Size of the canvas backing store in pixels. */
  readonly width: number;
  readonly height: number;
  /** Pixels per frame unit. */
  readonly scale: number;
  /** The frame covers `left..right` and `0..bottom`; other pixels stay transparent. */
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

export interface VelloFrameResult {
  readonly sequence: number;
  /** Draw commands that reached the scene. */
  readonly drawn: number;
  /** Paragraph draws, each from a raster the surface holds. */
  readonly paragraphs: number;
  /** GPU passes the frame took: Vello scenes, region copies and effect programs. */
  readonly passes: number;
  readonly effects: VelloEffectCounts;
}

/** The effects a frame ran, by what ran them. */
export interface VelloEffectCounts {
  readonly backdrops: number;
  /** Layers drawn apart and run through an effect. */
  readonly filteredLayers: number;
  /** Layers drawn apart because a backdrop inside them reads their content. */
  readonly isolatedLayers: number;
  /** Program runs of an app's own WGSL effect, or its WebGL2 translation. */
  readonly appPrograms: number;
  /** Program runs of the WGSL counterpart an SkSL effect carries. */
  readonly counterparts: number;
  /** Program runs of the SDK's own effects: blurs and color matrices. */
  readonly builtins: number;
  /** Layer blurs Vello draws itself. */
  readonly velloBlurs: number;
  /**
   * Draws whose SkSL runtime shader paint ran its WGSL counterpart in a pass of its own, then
   * filled with the result. Each is also one of `counterparts`.
   */
  readonly shaderPaints: number;
}

/**
 * An effect program as `GpuEffectProgram` carries it: WGSL for WebGPU, its GLSL ES 3.00
 * translation for WebGL2, and how parameters reach each.
 */
export interface VelloEffectProgram {
  readonly wgsl: {
    readonly source: string;
    readonly entryPoint: string;
    readonly texture: boolean;
    readonly sampler: boolean;
    readonly frame: boolean;
    /** WGSL bytes of the parameter block; zero when the program reads none. */
    readonly parameters: number;
  } | null;
  readonly webgl2: {
    readonly vertex: string;
    readonly fragment: string;
    readonly sampler: string | null;
    readonly frame: { readonly name: string; readonly size: number } | null;
    readonly parameters: { readonly name: string; readonly size: number } | null;
  };
  /** `[std140 offset, WGSL offset, length]` triples. */
  readonly spans: readonly number[];
  /** The std140 offset of each float an SkSL counterpart takes; `null` for parameter bytes. */
  readonly floats: readonly number[] | null;
}

/** One tile of a paragraph raster, in raster pixels. */
export interface VelloRasterTile {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface VelloParagraphRaster {
  readonly generation: number;
  /** Raster pixels per paragraph unit and glyph offset in pixels, as the frame asked. */
  readonly scale: number;
  readonly phase: number;
  /** The paragraph-local point raster pixel (0, 0) shows. */
  readonly left: number;
  readonly top: number;
  /** The whole raster's pixels, and the square tiles of the grid it is cut into. */
  readonly width: number;
  readonly height: number;
  readonly tile: number;
  /** Some tiles of the grid; tiles of the same raster the surface holds already stay. */
  readonly tiles: readonly VelloRasterTile[];
  /** Premultiplied RGBA rows of each tile in turn. */
  readonly pixels: Uint8Array;
}

export interface VelloTextureStats {
  readonly images: number;
  readonly imageBytes: number;
  readonly rasters: number;
  readonly rasterBytes: number;
  /** Raster bytes uploaded since the last call. */
  readonly uploadedRasterBytes: number;
}

export interface VelloSurface {
  readonly api: VelloApi;
  readonly description: string;
  /** The largest backing width or height the GPU accepts. */
  readonly maxDimension: number;
  /** Keep a picture's Web frame bytes so later frames can draw it by identity. */
  registerPicture(id: number, generation: number, frame: Uint8Array): void;
  releasePicture(id: number): void;
  /** Keep a decoded image as a texture: premultiplied sRGB RGBA rows. */
  registerImage(
    id: number,
    generation: number,
    width: number,
    height: number,
    pixels: Uint8Array,
  ): void;
  releaseImage(id: number): void;
  /**
   * Keep tiles of a paragraph raster. Tiles of the raster held at the same scale, phase and
   * grid join it; any other raster of the paragraph is replaced.
   */
  registerParagraph(id: number, raster: VelloParagraphRaster): void;
  releaseParagraph(id: number): void;
  takeTextureStats(): VelloTextureStats;
  /**
   * Keep an effect program that frames name by `id`, replacing any earlier one. WebGL2
   * compiles it at once and fails with `program-compile` when it does not build.
   */
  registerProgram(id: number, program: VelloEffectProgram): void;
  /**
   * Draw one Web frame. The GPU work is still pending when this returns. Fails with
   * `frame-rasters` and the paragraphs to rasterize when the surface lacks one; nothing
   * reaches the GPU then.
   */
  submit(frame: Uint8Array, target: VelloTarget): VelloFrameResult;
  /**
   * Build and check one Web frame as `submit` does, without drawing it. `present` draws it
   * and `discard` drops it. A frame drawn on several surfaces is staged on each before any
   * draws, so one a surface refuses reaches none. Releasing a resource drops a staged frame.
   */
  stage(frame: Uint8Array, target: VelloTarget): VelloFrameResult;
  /** Draw the staged frame. */
  present(): void;
  discard(): void;
  /** Wait for the GPU to finish; WebGPU cannot wait and returns at once. */
  finish(): void;
  /** Sequences of the frames the GPU finished since the last call. */
  poll(): readonly number[];
  /** Why the surface cannot draw any more, once its device or context is gone. */
  lost(): string | undefined;
  /** The first GPU error since the last call. WebGPU reports these after the submit. */
  takeFault(): string | undefined;
  dispose(): void;
}

export interface VelloRuntime {
  readonly identity: string;
  readonly manifest: VelloRuntimeManifest;
  open(canvas: HTMLCanvasElement, api: VelloApi): Promise<VelloSurface>;
}

interface WasmSurface {
  describe(): string;
  max_dimension(): number;
  register_picture(id: number, generation: number, bytes: Uint8Array): void;
  release_picture(id: number): boolean;
  register_image(
    id: number,
    generation: number,
    width: number,
    height: number,
    pixels: Uint8Array,
  ): void;
  release_image(id: number): boolean;
  register_paragraph(
    id: number,
    generation: number,
    scale: number,
    phase: number,
    left: number,
    top: number,
    width: number,
    height: number,
    tile: number,
    tiles: Float64Array,
    pixels: Uint8Array,
  ): void;
  release_paragraph(id: number): boolean;
  take_texture_stats(): Float64Array;
  register_program(
    id: number,
    wgsl: string | undefined,
    entry_point: string,
    wgsl_inputs: number,
    wgsl_parameters: number,
    vertex: string,
    fragment: string,
    sampler: string | undefined,
    frame: string | undefined,
    parameters: string | undefined,
    parameter_bytes: number,
    spans: Uint32Array,
    floats: Uint32Array | undefined,
  ): void;
  submit(
    bytes: Uint8Array,
    width: number,
    height: number,
    left: number,
    right: number,
    bottom: number,
    scale: number,
  ): Float64Array;
  stage(
    bytes: Uint8Array,
    width: number,
    height: number,
    left: number,
    right: number,
    bottom: number,
    scale: number,
  ): Float64Array;
  present(): void;
  discard(): void;
  poll(): Float64Array;
  finish(): void;
  lost(): string | undefined;
  take_fault(): string | undefined;
  free(): void;
}
interface WasmModule {
  default(input: { module_or_path: BufferSource }): Promise<unknown>;
  abi_version(): number;
  take_panic(): string | undefined;
  open_webgpu(canvas: HTMLCanvasElement): Promise<WasmSurface>;
  open_webgl2(canvas: HTMLCanvasElement): WasmSurface;
}

const abi = 4;
const files = ['vello-web.mjs', 'vello-web.wasm'] as const;
/**
 * A module of one function, `i32.const 0; i8x16.splat; i8x16.popcnt`, which validates only
 * where WebAssembly has its fixed-width SIMD. The runtime is compiled with it.
 */
const simdProbe = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15,
  253, 98, 11,
]);
const maxFileBytes = 16 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/;
const version = /^\d+\.\d+\.\d+$/;

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  // Pages served without TLS have no SubtleCrypto.
  const hash = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    : portableSha256(bytes);
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Returns the identity of the runtime: the hashes of its two files. */
export function checkVelloManifest(root: URL, manifest: VelloRuntimeManifest): string {
  if (
    !root.pathname.endsWith('/') ||
    root.search ||
    root.hash ||
    manifest?.schema !== 'urivf.vello/v1' ||
    manifest.abi !== abi ||
    !version.test(manifest.version) ||
    !['velloGpu', 'wgpu', 'wasmBindgen'].every((name) =>
      version.test(manifest.engine?.[name as keyof VelloRuntimeManifest['engine']] ?? ''),
    ) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== files.length ||
    files.some((id, index) => {
      const file = manifest.files[index];
      return file?.id !== id || file.path !== id || !hex.test(file.sha256);
    })
  )
    throw new VelloError('manifest', 'Invalid Vello runtime manifest');
  return manifest.files.map((file) => file.sha256).join('/');
}

async function read(root: URL, file: VelloRuntimeManifest['files'][number]) {
  const url = new URL(file.path, root);
  let response: Response;
  try {
    response = await fetch(url, { redirect: 'error' });
  } catch (error) {
    throw new VelloError('missing-file', `Vello runtime file ${file.id} could not be fetched`, {
      cause: error,
    });
  }
  if (!response.ok)
    throw new VelloError('missing-file', `Vello runtime file ${file.id}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > maxFileBytes)
    throw new VelloError(
      'integrity',
      `Vello runtime file ${file.id} has ${bytes.byteLength} bytes`,
    );
  const actual = await sha256(bytes);
  if (actual !== file.sha256)
    throw new VelloError(
      'integrity',
      `Vello runtime file ${file.id} SHA-256: expected ${file.sha256}, received ${actual}`,
    );
  return bytes;
}

const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number') : [];

async function instantiate(
  root: URL,
  manifest: VelloRuntimeManifest,
  identity: string,
): Promise<VelloRuntime> {
  const [script, wasm] = await Promise.all(manifest.files.map((file) => read(root, file)));
  const url = URL.createObjectURL(new Blob([script!], { type: 'text/javascript' }));
  let module: WasmModule;
  try {
    module = (await import(/* @vite-ignore */ url)) as WasmModule;
    await module.default({ module_or_path: wasm! });
  } catch (error) {
    throw new VelloError('module', 'Vello runtime module failed to start', { cause: error });
  } finally {
    URL.revokeObjectURL(url);
  }
  if (module.abi_version() !== manifest.abi)
    throw new VelloError('module', 'Vello runtime module ABI differs from its manifest');

  // A trap leaves the module's memory in an unknown state, so nothing calls into it again.
  let trapped: VelloError | undefined;
  function failure(error: unknown): VelloError {
    if (error instanceof VelloError) return error;
    const stage = (error as { stage?: unknown } | null)?.stage;
    if (error instanceof Error && typeof stage === 'string') {
      const details = error as Error & {
        opcodes?: unknown;
        pictures?: unknown;
        count?: unknown;
        reasons?: unknown;
        needs?: unknown;
      };
      const needs = details.needs instanceof Float64Array ? details.needs : undefined;
      return new VelloError(
        stage as VelloFailureStage,
        error.message,
        { cause: error },
        stage === 'frame-unsupported'
          ? {
              count: typeof details.count === 'number' ? details.count : 0,
              opcodes: numbers(details.opcodes),
              pictures: numbers(details.pictures),
              reasons: Array.isArray(details.reasons)
                ? details.reasons.filter((item): item is string => typeof item === 'string')
                : [],
            }
          : undefined,
        needs ? rasterNeeds(needs) : undefined,
      );
    }
    let panic: string | undefined;
    try {
      panic = module.take_panic();
    } catch {
      // The trap already explains the failure.
    }
    return (trapped = new VelloError(
      'panic',
      panic ?? (error instanceof Error ? error.message : String(error)),
      { cause: error },
    ));
  }
  function call<T>(run: () => T): T {
    if (trapped) throw trapped;
    try {
      return run();
    } catch (error) {
      throw failure(error);
    }
  }

  return Object.freeze({
    identity,
    manifest,
    async open(canvas: HTMLCanvasElement, api: VelloApi): Promise<VelloSurface> {
      if (trapped) throw trapped;
      // Vello checks the WebGL2 context against this window's constructors and traps on a
      // canvas that belongs to another window.
      if (api === 'webgl2' && !(canvas instanceof HTMLCanvasElement))
        throw new VelloError(
          'canvas-realm',
          'Vello WebGL2 needs a canvas created by the window that loaded the runtime',
        );
      let surface: WasmSurface;
      try {
        surface = api === 'webgpu' ? await module.open_webgpu(canvas) : module.open_webgl2(canvas);
      } catch (error) {
        throw failure(error);
      }
      let open = true;
      const description = call(() => surface.describe());
      const maxDimension = call(() => surface.max_dimension());
      type Draw = (
        bytes: Uint8Array,
        width: number,
        height: number,
        left: number,
        right: number,
        bottom: number,
        scale: number,
      ) => Float64Array;
      const frameResult = (draw: Draw, frame: Uint8Array, target: VelloTarget) => {
        const result = call(() =>
          draw(
            frame,
            target.width,
            target.height,
            target.left,
            target.right,
            target.bottom,
            target.scale,
          ),
        );
        const at = (index: number) => result[index] ?? 0;
        return {
          sequence: at(0),
          drawn: at(1),
          paragraphs: at(2),
          passes: at(3),
          effects: {
            backdrops: at(4),
            filteredLayers: at(5),
            isolatedLayers: at(6),
            appPrograms: at(7),
            counterparts: at(8),
            builtins: at(9),
            velloBlurs: at(10),
            shaderPaints: at(11),
          },
        };
      };
      return {
        api,
        description,
        maxDimension,
        registerPicture: (id, generation, frame) =>
          call(() => surface.register_picture(id, generation, frame)),
        releasePicture(id) {
          if (open) call(() => surface.release_picture(id));
        },
        registerImage: (id, generation, width, height, pixels) =>
          call(() => surface.register_image(id, generation, width, height, pixels)),
        releaseImage(id) {
          if (open) call(() => surface.release_image(id));
        },
        registerParagraph(id, raster) {
          const tiles = new Float64Array(raster.tiles.length * 4);
          raster.tiles.forEach((tile, index) =>
            tiles.set([tile.x, tile.y, tile.width, tile.height], index * 4),
          );
          call(() =>
            surface.register_paragraph(
              id,
              raster.generation,
              raster.scale,
              raster.phase,
              raster.left,
              raster.top,
              raster.width,
              raster.height,
              raster.tile,
              tiles,
              raster.pixels,
            ),
          );
        },
        releaseParagraph(id) {
          if (open) call(() => surface.release_paragraph(id));
        },
        takeTextureStats() {
          const [images = 0, imageBytes = 0, rasters = 0, rasterBytes = 0, uploaded = 0] = open
            ? call(() => surface.take_texture_stats())
            : [];
          return { images, imageBytes, rasters, rasterBytes, uploadedRasterBytes: uploaded };
        },
        registerProgram(id, program) {
          const { wgsl, webgl2 } = program;
          call(() =>
            surface.register_program(
              id,
              wgsl?.source,
              wgsl?.entryPoint ?? '',
              wgsl ? (wgsl.texture ? 1 : 0) | (wgsl.sampler ? 2 : 0) | (wgsl.frame ? 4 : 0) : 0,
              wgsl?.parameters ?? 0,
              webgl2.vertex,
              webgl2.fragment,
              webgl2.sampler ?? undefined,
              webgl2.frame?.name,
              webgl2.parameters?.name,
              webgl2.parameters?.size ?? 0,
              Uint32Array.from(program.spans),
              program.floats ? Uint32Array.from(program.floats) : undefined,
            ),
          );
        },
        submit: (frame, target) => frameResult(surface.submit.bind(surface), frame, target),
        stage: (frame, target) => frameResult(surface.stage.bind(surface), frame, target),
        present() {
          call(() => surface.present());
        },
        discard() {
          call(() => surface.discard());
        },
        finish() {
          if (open) call(() => surface.finish());
        },
        poll: () => (open ? Array.from(call(() => surface.poll())) : []),
        lost: () => (open ? call(() => surface.lost()) : 'the surface is closed'),
        takeFault: () => (open ? call(() => surface.take_fault()) : undefined),
        dispose() {
          if (!open) return;
          open = false;
          if (!trapped) call(() => surface.free());
        },
      };
    },
  });
}

let cache: { readonly key: string; readonly runtime: Promise<VelloRuntime> } | undefined;

/**
 * Fetches, verifies and starts the runtime under `root`. Every caller on the page shares one
 * module, so preparing early and opening later starts it once.
 */
export function loadVello(root: URL, manifest: VelloRuntimeManifest): Promise<VelloRuntime> {
  let identity: string;
  try {
    identity = checkVelloManifest(root, manifest);
  } catch (error) {
    return Promise.reject(error);
  }
  // Without SIMD the module would fail to compile with an error that names no cause. Nothing
  // is fetched, and asking again gives the same answer.
  if (!WebAssembly.validate(simdProbe))
    return Promise.reject(
      new VelloError(
        'wasm-simd',
        'The Vello runtime needs WebAssembly SIMD, which this browser does not have ' +
          '(Chrome 91, Firefox 89 and Safari 16.4 are the first with it)',
      ),
    );
  const key = root.href + '#' + identity;
  if (cache) {
    if (cache.key !== key)
      return Promise.reject(
        new VelloError('manifest', 'Vello runtime changes require a page reload'),
      );
    return cache.runtime;
  }
  const runtime = instantiate(root, manifest, identity);
  cache = { key, runtime };
  void runtime.catch(() => {
    if (cache?.runtime === runtime) cache = undefined;
  });
  return runtime;
}
