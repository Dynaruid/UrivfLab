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
  EnginePipelines,
  EngineRuntime,
  EngineRuntimeManifest,
  EngineUnsupported,
} from '@urivf/core/hosting/engine-module';
import { compileAhead } from './pipelines.ts';

/** Written by the package build next to the files it describes. */
export interface PalettevRuntimeManifest extends EngineRuntimeManifest {
  readonly schema: 'urivf.palettev/v1';
  readonly abi: 10;
  /** Parley lays out text in the module. */
  readonly engine: Readonly<Record<'palettev' | 'wgpu' | 'parley' | 'wasmBindgen', string>>;
}

export class PalettevError extends EngineError {
  constructor(
    stage: EngineFailureStage,
    message: string,
    options?: ErrorOptions,
    unsupported?: EngineUnsupported,
  ) {
    super(stage, message, options, unsupported);
    this.name = 'PalettevError';
  }
}

/** Where the journal of render pipelines lasts between visits: one for the pages of an origin. */
const pipelineKey = 'urivf:palettev:pipelines';

/**
 * Where the journal lasted while the engine was named femtovg. No runtime reads it any more,
 * so a page that still has one drops it, once.
 */
const formerPipelineKey = 'urivf:femtovg:pipelines';
let formerJournalDropped = false;
function dropFormerJournal(): void {
  if (formerJournalDropped) return;
  formerJournalDropped = true;
  try {
    globalThis.localStorage?.removeItem(formerPipelineKey);
  } catch {
    // A page without storage kept none.
  }
}

/**
 * The browsers a surface was seen to draw in with pipelines compiled beside its frames:
 * Chromium and what is built on it, and Firefox. In another one the module makes each pipeline
 * where it is first drawn with.
 */
const compilesAhead = /Chrom(?:e|ium)\/|Firefox\//;

/**
 * Has the device of a WebGPU surface compile beside the frames the render pipelines the module
 * declares and those earlier visits drew with (`pipelines.ts`).
 */
function prepareDevice(device: unknown, identity: string): EnginePipelines | undefined {
  if (!compilesAhead.test(globalThis.navigator?.userAgent ?? '')) return undefined;
  let storage: Storage | undefined;
  try {
    storage = globalThis.localStorage;
  } catch {
    // A page without storage keeps the journal while it is open.
  }
  return compileAhead(device, {
    identity,
    store: storage && {
      read: () => storage.getItem(pipelineKey),
      write: (text) => storage.setItem(pipelineKey, text),
    },
    // Half the cores, so that the page keeps the rest while it starts.
    atOnce: Math.max(1, Math.min(4, (navigator.hardwareConcurrency ?? 2) >> 1)),
  });
}

const definition: EngineModuleDefinition = {
  name: 'palettev',
  Failure: PalettevError,
  schema: 'urivf.palettev/v1',
  abi: 10,
  libraries: ['palettev', 'wgpu', 'parley', 'wasmBindgen'],
  files: ['palettev-web.mjs', 'palettev-web.wasm'],
  maxFileBytes: 16 * 1024 * 1024,
  apis: ['webgpu', 'webgl2'],
  sha256,
  prepareDevice,
};

/** Returns the identity of the runtime: the hashes of its two files. */
export function checkPalettevManifest(root: URL, manifest: PalettevRuntimeManifest): string {
  return checkEngineManifest(definition, root, manifest);
}

/**
 * The runtime of a module already started. `loadPalettev` ends here; a test that starts the
 * module itself, where no page fetches it, begins here.
 */
export function bindPalettevModule(
  started: unknown,
  manifest: PalettevRuntimeManifest,
  identity: string,
): EngineRuntime {
  return bindEngineModule(definition, started, manifest, identity);
}

/**
 * Fetches, verifies and starts the runtime under `root`. Every caller on the page shares one
 * module, so preparing early and opening later starts it once.
 */
export function loadPalettev(root: URL, manifest: PalettevRuntimeManifest): Promise<EngineRuntime> {
  dropFormerJournal();
  return loadEngineModule(definition, root, manifest);
}
