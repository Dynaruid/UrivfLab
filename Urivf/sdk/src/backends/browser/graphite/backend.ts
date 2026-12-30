// SPDX-License-Identifier: BSD-3-Clause
import type { EngineRuntime } from '@urivf/core/hosting/engine-module';
import type { GraphiteRuntimeManifest } from '@urivf/graphite-web/loader';
import type { WebBackendFactory } from '../render-backend.ts';
import type { EngineSupply, WebRenderChoice } from '../render-selection.ts';
import { engineBackend, engineOf } from '../engine/backend.ts';
import type { EngineBackendOptions } from '../engine/backend.ts';
import type { WebEngine } from '../engine/engine.ts';
import { graphiteTextInkOwner, graphiteTextInks } from './text-inks.ts';

/**
 * Skia Graphite, which runs SkSL itself and lays out text with SkParagraph. Its module reads
 * frames in the page, so it is told whose frames a surface draws.
 */
export const graphite: WebEngine = Object.freeze<WebEngine>({
  name: 'Graphite',
  stages: {
    runtime: 'graphite-runtime',
    frame: 'graphite-frame',
    surface: { webgpu: 'graphite-webgpu' },
  },
  sksl: true,
  // On a 120 Hz phone, which asks for a frame every 8.3 ms, a frame of the home of a sample is
  // reported 9.4 ms after it is submitted (Galaxy S25, Android WebView).
  lateCompletion: ['webgpu'],
  textInks: graphiteTextInks,
  textInkOwner: graphiteTextInkOwner,
});

/**
 * Starts the Graphite module, or returns the one already started. The loader keeps one module
 * per page, so preparing graphics at startup and opening a view later share it.
 */
async function start({ root, manifest }: EngineSupply): Promise<EngineRuntime> {
  // Only a view on the Graphite profile reaches this module, so no other view fetches the loader.
  const { loadGraphite } = await import('@urivf/graphite-web/loader');
  return loadGraphite(root, manifest as GraphiteRuntimeManifest);
}

/**
 * Starts the runtime a Graphite view uses before it asks. A view shares it; a runtime that fails
 * is reported by the display of the view, with the stage that failed. CanvasKit is not started,
 * whether the build supplies it or not.
 */
export async function prepare(choice: WebRenderChoice): Promise<void> {
  await start(engineOf(choice).supply).catch(() => undefined);
}

/**
 * Resolves with the way to open a Graphite view's backend. The module starts here, as a view
 * keeps its fonts, paragraphs and images and answers its text and path queries in the module
 * before any surface opens. A module that fails is reported by the display of the view, with the
 * stage that failed.
 */
export async function load(choice: WebRenderChoice): Promise<WebBackendFactory> {
  const { supply } = engineOf(choice);
  const runtime = await start(supply).catch(() => undefined);
  return graphiteBackend(() => start(supply), runtime ? { runtime } : {});
}

/** The backend of the Graphite profile, which draws with WebGPU alone. */
export function graphiteBackend(
  loadRuntime: () => Promise<Pick<EngineRuntime, 'open'>>,
  options?: EngineBackendOptions,
): WebBackendFactory {
  return engineBackend(graphite, 'webgpu', loadRuntime, options);
}
