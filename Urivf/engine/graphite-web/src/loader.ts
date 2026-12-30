// SPDX-License-Identifier: BSD-3-Clause
import { sha256 } from '@noble/hashes/sha2.js';
import {
  checkEngineManifest,
  EngineError,
  loadEngineModule,
} from '@urivf/core/hosting/engine-module';
import type {
  EngineFailureStage,
  EngineModuleDefinition,
  EngineModuleFiles,
  EngineRuntime,
  EngineRuntimeManifest,
  EngineUnsupported,
} from '@urivf/core/hosting/engine-module';
import { ImageCodec } from './codec.ts';
import { GraphiteRuntime } from './runtime.ts';
import type { SkiaFactory, SkiaWrapper } from './runtime.ts';
import { skiaWasm } from './skia.ts';

/** Written by the package build next to the files it describes. */
export interface GraphiteRuntimeManifest extends EngineRuntimeManifest {
  readonly schema: 'urivf.graphite/v3';
  readonly abi: 3;
  /**
   * The release of the `skia-wasm` npm package the files of Skia are, and what the module of
   * image codecs is built with.
   */
  readonly engine: Readonly<Record<'skiaWasm' | 'image' | 'wasmBindgen', string>>;
  /** The package of Skia, and the Skia release its Wasm is linked from. */
  readonly origin: Readonly<Record<'package' | 'skia', string>>;
}

export class GraphiteError extends EngineError {
  constructor(
    stage: EngineFailureStage,
    message: string,
    options?: ErrorOptions,
    unsupported?: EngineUnsupported,
  ) {
    super(stage, message, options, unsupported);
    this.name = 'GraphiteError';
  }
}

/**
 * The files of the runtime, by what each is: the three of the `skia-wasm` package, then the
 * image codecs, which that package's module has not.
 */
const files = Object.freeze({
  wrapper: 'index.js',
  factory: 'skia-wasm.js',
  wasm: 'skia-wasm.wasm',
  codec: 'image-codec.mjs',
  codecWasm: 'image-codec.wasm',
});

/** Imports a checked script from memory. Its address is gone when this returns. */
async function importScript(
  _id: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Record<string, unknown>> {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
  try {
    return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The runtime of files already fetched and checked. `loadGraphite` ends here; a test that reads
 * the files itself, where no page fetches them, begins here, with a `load` that imports the
 * script named `id` where memory has no address to import from.
 */
export async function startGraphite(
  runtime: EngineModuleFiles,
  load: (
    id: string,
    bytes: Uint8Array<ArrayBuffer>,
  ) => Promise<Record<string, unknown>> = importScript,
): Promise<EngineRuntime> {
  let compiled: WebAssembly.Module;
  try {
    // Once: every instance the page starts is of this module, and none fetches it again.
    compiled = await WebAssembly.compile(runtime.bytes(files.wasm));
  } catch (error) {
    throw new GraphiteError(
      'module',
      `Graphite cannot compile ${files.wasm} of skia-wasm ${skiaWasm.version} in this browser`,
      { cause: error },
    );
  }
  let codecs: WebAssembly.Module;
  try {
    codecs = await WebAssembly.compile(runtime.bytes(files.codecWasm));
  } catch (error) {
    throw new GraphiteError(
      'module',
      `Graphite cannot compile ${files.codecWasm} in this browser`,
      {
        cause: error,
      },
    );
  }
  const [factory, wrapper, codec] = await Promise.all([
    load(files.factory, runtime.bytes(files.factory)),
    load(files.wrapper, runtime.bytes(files.wrapper)),
    load(files.codec, runtime.bytes(files.codec)),
  ]);
  const init = (wrapper.Skia as { init?: unknown } | undefined)?.init;
  if (typeof factory.default !== 'function' || typeof init !== 'function')
    throw new GraphiteError(
      'module',
      `skia-wasm ${skiaWasm.version} is expected to export a module factory and Skia.init`,
    );
  return GraphiteRuntime.start(
    runtime.manifest,
    runtime.identity,
    compiled,
    factory.default as SkiaFactory,
    wrapper as unknown as SkiaWrapper,
    await ImageCodec.start(codec, codecs, GraphiteError),
    GraphiteError,
  );
}

const definition: EngineModuleDefinition = {
  name: 'Graphite',
  Failure: GraphiteError,
  schema: 'urivf.graphite/v3',
  abi: 3,
  libraries: ['skiaWasm', 'image', 'wasmBindgen'],
  // The adapter in `skia.ts` is written against the exports of this release.
  versions: { skiaWasm: skiaWasm.version },
  origin: { package: 'skia-wasm', skia: skiaWasm.skia },
  files: [files.wrapper, files.factory, files.wasm, files.codec, files.codecWasm],
  // Skia with its text, codecs and Unicode data.
  maxFileBytes: 32 * 1024 * 1024,
  apis: ['webgpu'],
  sha256,
  start: (runtime) => startGraphite(runtime),
};

/** Returns the identity of the runtime: the hashes of its files. */
export function checkGraphiteManifest(root: URL, manifest: GraphiteRuntimeManifest): string {
  return checkEngineManifest(definition, root, manifest);
}

/**
 * Fetches, verifies and starts the runtime under `root`. Every caller on the page shares one
 * runtime, so preparing early and opening later starts it once.
 */
export function loadGraphite(root: URL, manifest: GraphiteRuntimeManifest): Promise<EngineRuntime> {
  return loadEngineModule(definition, root, manifest);
}
