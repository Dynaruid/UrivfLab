// SPDX-License-Identifier: BSD-3-Clause
import type { WebBackendRequest } from '../render-backend.ts';
import type { CanvasKitSupply } from '../render-selection.ts';
import { libraryServices, loadLibraryRuntime } from '../ganesh/library-services.ts';
import type { LibraryRuntime, LibraryServices } from '../ganesh/library-services.ts';
import type { VelloResourceSuppliers } from './display.ts';

/**
 * The services a Vello view takes from CanvasKit until Vello has its own: text layout and
 * fonts, image decoding, pictures and captures, and path queries. This is the only module of
 * the Vello backend that reaches Skia, and the backend imports it only when the build
 * supplies CanvasKit. Each service that moves to Vello leaves this module; the module goes
 * with the last one.
 */
export interface BorrowedServices extends LibraryServices {
  /** What the Vello display reads from the CanvasKit library that holds the resources. */
  readonly suppliers: VelloResourceSuppliers;
}

/** Opens the borrowed services of one view. */
export type BorrowedFactory = (request: WebBackendRequest) => BorrowedServices;

/** Starts CanvasKit, or returns the runtime already started, for the borrowed services. */
export async function loadBorrowedServices(supply: CanvasKitSupply): Promise<BorrowedFactory> {
  return borrowedServices(await loadLibraryRuntime(supply));
}

/** The borrowed services on a started CanvasKit runtime. No CanvasKit surface draws the view. */
export function borrowedServices(runtime: LibraryRuntime): BorrowedFactory {
  return (request) => {
    const { library } = runtime.open(request);
    // Captures must not open a WebGL2 context: under WebGPU the page may have none.
    library.useCpuRasterization();
    // No CanvasKit surface draws the view, so a picture compiles only once a capture needs it.
    library.setDeferredFramePictures(true);
    return {
      ...libraryServices(library),
      suppliers: {
        kindOf: (resource) => library.resourceSource(resource).kind,
        pictures: {
          frame(resource) {
            const source = library.resourceSource(resource);
            if (source.kind !== 'picture') throw new Error('Vello picture without its frame');
            return source.frame;
          },
        },
        images: { pixels: (resource) => library.imagePixels(resource) },
        paragraphs: {
          raster: (resource, scale, maxTile, phase, region) =>
            library.paragraphRaster(resource, scale, maxTile, phase, region),
        },
        setRetirementListener: (listener) => library.setResourceRetirementListener(listener),
      },
    };
  };
}
