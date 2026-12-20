// SPDX-License-Identifier: BSD-3-Clause
import type { WebBackendFactory, WebRenderBackend } from '../render-backend.ts';
import type { WebRenderChoice } from '../render-selection.ts';
import { GaneshDisplay } from './display.ts';
import { libraryServices, loadLibraryRuntime } from './library-services.ts';
import type { LibraryRuntime } from './library-services.ts';
import { GaneshWorkerRoute } from './worker-route.ts';

function supplyOf(choice: WebRenderChoice) {
  if (!choice.canvasKit)
    throw new Error('A Ganesh profile needs the CanvasKit runtime of its build');
  return choice.canvasKit;
}

/** Starts CanvasKit before a view asks for it. A view shares the runtime and its failure. */
export async function prepare(choice: WebRenderChoice): Promise<void> {
  await loadLibraryRuntime(supplyOf(choice));
}

/**
 * The Ganesh backend on a started CanvasKit runtime served from `root`. One CanvasKit library
 * lays out text, holds the view's resources and draws them, on this thread or mirrored to a
 * worker that loads the same runtime.
 */
export function ganeshBackend(runtime: LibraryRuntime, root: URL): WebBackendFactory {
  return (request): WebRenderBackend => {
    const { library, options } = runtime.open(request);
    return {
      ...libraryServices(library),
      openDisplay: () => new GaneshDisplay(library),
      workerRoute: (host) => new GaneshWorkerRoute(library, host, root, runtime.manifest, options),
      dialogWindows: true,
      borrowedServices: [],
      unavailableServices: [],
    };
  };
}

/**
 * Starts CanvasKit for a Ganesh profile, or returns the runtime already started, and
 * resolves with the way to open a view's backend on it.
 */
export async function load(choice: WebRenderChoice): Promise<WebBackendFactory> {
  const supply = supplyOf(choice);
  return ganeshBackend(await loadLibraryRuntime(supply), supply.root);
}
