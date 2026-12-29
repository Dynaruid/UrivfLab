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
import { compileAhead } from './pipelines.ts';

/** Written by the package build next to the files it describes. */
export interface FemtovgRuntimeManifest extends EngineRuntimeManifest {
  readonly schema: 'urivf.femtovg/v1';
  readonly abi: 9;
  /** Parley lays out text in the module. */
  readonly engine: Readonly<Record<'femtovg' | 'wgpu' | 'parley' | 'wasmBindgen', string>>;
}

export class FemtovgError extends EngineError {
  constructor(
    stage: EngineFailureStage,
    message: string,
    options?: ErrorOptions,
    unsupported?: EngineUnsupported,
  ) {
    super(stage, message, options, unsupported);
    this.name = 'FemtovgError';
  }
}

/** Where the journal of render pipelines lasts between visits: one for the pages of an origin. */
const pipelineKey = 'urivf:femtovg:pipelines';

/**
 * Has the device of a WebGPU surface compile ahead the render pipelines earlier surfaces drew
 * with (`pipelines.ts`), where the browser is known to hand such a pipeline to the renderer
 * when it makes the same one: Chromium and what is built on it. Elsewhere each pipeline would
 * be compiled twice.
 */
function prepareDevice(device: unknown, identity: string): void {
  if (!/Chrom(?:e|ium)\//.test(globalThis.navigator?.userAgent ?? '')) return;
  const gpu = (navigator as { gpu?: { getPreferredCanvasFormat?(): string } }).gpu;
  let storage: Storage | undefined;
  try {
    storage = globalThis.localStorage;
  } catch {
    // A page without storage keeps the journal while it is open.
  }
  compileAhead(device, {
    identity,
    store: storage && {
      read: () => storage.getItem(pipelineKey),
      write: (text) => storage.setItem(pipelineKey, text),
    },
    seed: () => import('./pipeline-seed.generated.ts').then((module) => module.pipelineSeed),
    screen: gpu?.getPreferredCanvasFormat?.(),
    // Half the cores, so that the page keeps the rest while it starts.
    atOnce: Math.max(1, Math.min(4, (navigator.hardwareConcurrency ?? 2) >> 1)),
  });
}

const definition: EngineModuleDefinition = {
  name: 'femtovg',
  Failure: FemtovgError,
  schema: 'urivf.femtovg/v1',
  abi: 9,
  libraries: ['femtovg', 'wgpu', 'parley', 'wasmBindgen'],
  files: ['femtovg-web.mjs', 'femtovg-web.wasm'],
  maxFileBytes: 16 * 1024 * 1024,
  apis: ['webgpu', 'webgl2'],
  sha256,
  prepareDevice,
};

/** Returns the identity of the runtime: the hashes of its two files. */
export function checkFemtovgManifest(root: URL, manifest: FemtovgRuntimeManifest): string {
  return checkEngineManifest(definition, root, manifest);
}

/**
 * The runtime of a module already started. `loadFemtovg` ends here; a test that starts the
 * module itself, where no page fetches it, begins here.
 */
export function bindFemtovgModule(
  started: unknown,
  manifest: FemtovgRuntimeManifest,
  identity: string,
): EngineRuntime {
  return bindEngineModule(definition, started, manifest, identity);
}

/**
 * Fetches, verifies and starts the runtime under `root`. Every caller on the page shares one
 * module, so preparing early and opening later starts it once.
 */
export function loadFemtovg(root: URL, manifest: FemtovgRuntimeManifest): Promise<EngineRuntime> {
  return loadEngineModule(definition, root, manifest);
}
