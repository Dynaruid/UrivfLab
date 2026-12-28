// SPDX-License-Identifier: BSD-3-Clause
import { sha256 } from '@noble/hashes/sha2.js';
import {
  bindEngineModule,
  checkEngineManifest,
  EngineError,
  loadEngineModule,
} from '@urivf/core/hosting/engine-module';
import type {
  EngineFailureStage,
  EngineModuleDefinition,
  EngineRuntime,
  EngineRuntimeManifest,
  EngineUnsupported,
} from '@urivf/core/hosting/engine-module';

/** Written by the package build next to the files it describes. */
export interface GraphiteRuntimeManifest extends EngineRuntimeManifest {
  readonly schema: 'urivf.graphite/v1';
  readonly abi: 1;
  /** `skia` is the Skia milestone and `skiaSafe` the Rust crate that links it. */
  readonly engine: Readonly<Record<'skia' | 'skiaSafe' | 'wgpu' | 'wasmBindgen', string>>;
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

const definition: EngineModuleDefinition = {
  name: 'Graphite',
  Failure: GraphiteError,
  schema: 'urivf.graphite/v1',
  abi: 1,
  libraries: ['skia', 'skiaSafe', 'wgpu', 'wasmBindgen'],
  files: ['graphite-web.mjs', 'graphite-web.wasm'],
  // Skia with its text, codecs and Unicode data.
  maxFileBytes: 32 * 1024 * 1024,
  apis: ['webgpu'],
  sha256,
};

/**
 * A module of one function that uses what Skia is compiled with: it catches into an `exnref`
 * with `try_table`, then calls itself with `return_call`.
 */
const featureProbe = new Uint8Array([
  0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 10, 17, 1, 15, 0, 2, 0x69, 0x1f,
  0x40, 1, 3, 0, 11, 0, 11, 0x1a, 0x12, 0, 11,
]);

/** Returns the identity of the runtime: the hashes of its two files. */
export function checkGraphiteManifest(root: URL, manifest: GraphiteRuntimeManifest): string {
  return checkEngineManifest(definition, root, manifest);
}

/**
 * The runtime of a module already started. `loadGraphite` ends here; a test that starts the
 * module itself, where no page fetches it, begins here.
 */
export function bindGraphiteModule(
  started: unknown,
  manifest: GraphiteRuntimeManifest,
  identity: string,
): EngineRuntime {
  return bindEngineModule(definition, started, manifest, identity);
}

/**
 * Fetches, verifies and starts the runtime under `root`. Every caller on the page shares one
 * module, so preparing early and opening later starts it once. A browser that cannot compile the
 * module is told so before it downloads one.
 */
export function loadGraphite(root: URL, manifest: GraphiteRuntimeManifest): Promise<EngineRuntime> {
  if (!WebAssembly.validate(featureProbe))
    return Promise.reject(
      new GraphiteError(
        'module',
        'Graphite needs WebAssembly tail calls and exnref exception handling, which this browser lacks',
      ),
    );
  return loadEngineModule(definition, root, manifest);
}
