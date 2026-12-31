// SPDX-License-Identifier: BSD-3-Clause
import type { EngineApi, EngineRuntime } from '@urivf/core/hosting/engine-module';
import type { PalettevRuntimeManifest } from '@urivf/palettev-web/loader';
import type { WebBackendFactory } from '../render-backend.ts';
import type { EngineSupply, WebRenderChoice } from '../render-selection.ts';
import { engineBackend, engineOf } from '../engine/backend.ts';
import type { EngineBackendOptions } from '../engine/backend.ts';
import type { WebEngine } from '../engine/engine.ts';
import { palettevTextInks } from './text-inks.ts';

/** palettev, which runs no SkSL and lays out text with Parley. */
export const palettev: WebEngine = Object.freeze<WebEngine>({
  name: 'palettev',
  stages: {
    runtime: 'palettev-runtime',
    frame: 'palettev-frame',
    surface: { webgpu: 'palettev-webgpu', webgl2: 'palettev-webgl2' },
  },
  sksl: false,
  // A frame of the home of a sample is reported 6 to 12 ms after it is submitted, on WebGL2
  // through a fence wgpu looks at when asked, and a 165 Hz display asks for a frame every
  // 6 ms (work6a.md).
  lateCompletion: ['webgpu', 'webgl2'],
  textInks: () => palettevTextInks,
});

/**
 * Starts the palettev module, or returns the one already started. The loader keeps one module per
 * page, so preparing graphics at startup and opening a view later share it.
 */
async function start({ root, manifest }: EngineSupply): Promise<EngineRuntime> {
  // Only a view on a palettev profile reaches this module, so no other view fetches the loader.
  const { loadPalettev } = await import('@urivf/palettev-web/loader');
  return loadPalettev(root, manifest as PalettevRuntimeManifest);
}

/**
 * Starts the runtime a palettev view uses before it asks. A view shares it; a palettev runtime that
 * fails is reported by the display of the view, with the stage that failed. CanvasKit is not
 * started, whether the build supplies it or not.
 */
export async function prepare(choice: WebRenderChoice): Promise<void> {
  await start(engineOf(choice).supply).catch(() => undefined);
}

/**
 * Resolves with the way to open a palettev view's backend. The palettev module starts here, as a
 * view keeps its fonts, paragraphs and images and answers its text and path queries in the
 * module before any surface opens. A module that fails is reported by the display of the view,
 * with the stage that failed.
 */
export async function load(choice: WebRenderChoice): Promise<WebBackendFactory> {
  const { api, supply } = engineOf(choice);
  const runtime = await start(supply).catch(() => undefined);
  return palettevBackend(api, () => start(supply), runtime ? { runtime } : {});
}

/** The palettev backend of a profile. */
export function palettevBackend(
  api: EngineApi,
  loadRuntime: () => Promise<Pick<EngineRuntime, 'open'>>,
  options?: EngineBackendOptions,
): WebBackendFactory {
  return engineBackend(palettev, api, loadRuntime, options);
}
