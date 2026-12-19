// SPDX-License-Identifier: BSD-3-Clause
import { sha256 as portableSha256 } from '@noble/hashes/sha2.js';

/** GPU API a Vello surface draws with. */
export type VelloApi = 'webgpu' | 'webgl2';

/** Written by the package build next to the files it describes. */
export interface VelloRuntimeManifest {
  readonly schema: 'urivf.vello/v1';
  readonly abi: 2;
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
 * The step that failed. The first group is the runtime files, the second the GPU, the third
 * a frame. Every frame stage but `frame-fence` fails before the GPU receives the frame.
 */
export type VelloFailureStage =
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
  | 'frame-unsupported'
  | 'frame-render'
  | 'frame-fence'
  | 'picture-budget'
  | 'panic';

/** Commands a frame needs that the renderer cannot draw yet. */
export interface VelloUnsupported {
  /** Commands refused in the frame and the pictures it draws. */
  readonly count: number;
  /** Their Web frame wire opcodes, ascending. */
  readonly opcodes: readonly number[];
  /** Picture identities around the first refused command, outermost first. */
  readonly pictures: readonly number[];
}

export class VelloError extends Error {
  constructor(
    readonly stage: VelloFailureStage,
    message: string,
    options?: ErrorOptions,
    readonly unsupported?: VelloUnsupported,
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
}

export interface VelloSurface {
  readonly api: VelloApi;
  readonly description: string;
  /** The largest backing width or height the GPU accepts. */
  readonly maxDimension: number;
  /** Keep a picture's Web frame bytes so later frames can draw it by identity. */
  registerPicture(id: number, generation: number, frame: Uint8Array): void;
  releasePicture(id: number): void;
  /** Draw one Web frame. The GPU work is still pending when this returns. */
  submit(frame: Uint8Array, target: VelloTarget): VelloFrameResult;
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
  submit(
    bytes: Uint8Array,
    width: number,
    height: number,
    left: number,
    right: number,
    bottom: number,
    scale: number,
  ): Float64Array;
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

const abi = 2;
const files = ['vello-web.mjs', 'vello-web.wasm'] as const;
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
      const details = error as Error & { opcodes?: unknown; pictures?: unknown; count?: unknown };
      return new VelloError(
        stage as VelloFailureStage,
        error.message,
        { cause: error },
        stage === 'frame-unsupported'
          ? {
              count: typeof details.count === 'number' ? details.count : 0,
              opcodes: numbers(details.opcodes),
              pictures: numbers(details.pictures),
            }
          : undefined,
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
      return {
        api,
        description,
        maxDimension,
        registerPicture: (id, generation, frame) =>
          call(() => surface.register_picture(id, generation, frame)),
        releasePicture(id) {
          if (open) call(() => surface.release_picture(id));
        },
        submit(frame, target) {
          const result = call(() =>
            surface.submit(
              frame,
              target.width,
              target.height,
              target.left,
              target.right,
              target.bottom,
              target.scale,
            ),
          );
          return { sequence: result[0]!, drawn: result[1]! };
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
