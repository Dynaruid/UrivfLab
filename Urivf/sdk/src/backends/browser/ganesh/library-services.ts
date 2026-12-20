// SPDX-License-Identifier: BSD-3-Clause
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import type { WebSkiaSurfaceOptions } from '@urivf/skia-web/library';
import type { WebBackendRequest, WebRenderBackend } from '../render-backend.ts';
import { readCanvasKitManifest } from '../render-selection.ts';
import type { CanvasKitSupply } from '../render-selection.ts';
import type { CanvasKitManifest } from './canvaskit-manifest.ts';
import { loadCanvasKit } from './canvaskit.ts';

/** A started CanvasKit runtime and the way to create one view's library on it. */
export interface LibraryRuntime {
  readonly manifest: CanvasKitManifest;
  open(request: WebBackendRequest): {
    readonly library: WebSkiaLibrary;
    readonly options: WebSkiaSurfaceOptions;
  };
}

/**
 * Starts the CanvasKit runtime a build supplies, or returns the one already started. The
 * manifest is read here when the build did not pass it, once per page.
 */
export async function loadLibraryRuntime(supply: CanvasKitSupply): Promise<LibraryRuntime> {
  const manifest = supply.manifest ?? (await readCanvasKitManifest(supply.root));
  const ck = await loadCanvasKit(supply.root, manifest);
  return {
    manifest,
    open(request) {
      const options: WebSkiaSurfaceOptions = {
        ...(request.maxRasterScale === undefined ? {} : { maxRasterScale: request.maxRasterScale }),
        ...(request.preserveDrawingBuffer === undefined
          ? {}
          : { preserveDrawingBuffer: request.preserveDrawingBuffer }),
        ...(request.retainedBackingPixelLimit === undefined
          ? {}
          : { retainedBackingPixelLimit: request.retainedBackingPixelLimit }),
      };
      return {
        library: new WebSkiaLibrary(ck, request.createCanvas, request.owner, options),
        options,
      };
    },
  };
}

/** The parts of the backend contract a CanvasKit library answers by itself. */
export type LibraryServices = Pick<
  WebRenderBackend,
  | 'capabilities'
  | 'bind'
  | 'updateMetrics'
  | 'setVisible'
  | 'dispose'
  | 'text'
  | 'fonts'
  | 'images'
  | 'pictures'
  | 'paths'
  | 'wasmMemory'
  | 'diagnostics'
>;

/**
 * Connects one `WebSkiaLibrary` to the backend contract. The library stays one object: text
 * layout, fonts, images, pictures and path queries share its CanvasKit resources.
 */
export function libraryServices(library: WebSkiaLibrary): LibraryServices {
  return {
    capabilities: library.capabilities,
    bind: (resources) => library.bind(resources),
    updateMetrics: (metrics) => library.updateMetrics(metrics),
    setVisible: (visible) => library.setVisible(visible),
    dispose: () => library.dispose(),
    // The library is the layout service itself: core keys its font revision on this object.
    text: library,
    fonts: {
      registerFont: (family, bytes) => library.registerFont(family, bytes),
      registerFallbackFont: (family, bytes) => library.registerFallbackFont(family, bytes),
      get onMissingGlyphs() {
        return library.onMissingGlyphs;
      },
      set onMissingGlyphs(listener) {
        library.onMissingGlyphs = listener;
      },
    },
    images: {
      decode: (asset, bytes) => library.decode(asset, bytes),
      createRgbaFrame: (bytes, width, height) => library.createRgbaFrame(bytes, width, height),
      instantiateCodec: (bytes, options) => library.instantiateBrowserImageCodec(bytes, options),
      imagePixels: (resource) => library.imagePixels(resource),
    },
    pictures: {
      framePictures: library.framePictureBackend,
      rasterize: (capture, width, height) => library.rasterize(capture, width, height),
      retirePictures: () => library.retirePictures(),
      rasterPlatformView: (frame, range, bounds) =>
        library.rasterPlatformView(frame, range, bounds),
    },
    paths: library,
    wasmMemory: library.wasmMemory,
    diagnostics: {
      get owner() {
        return library.debugOwner;
      },
      get text() {
        return library.debugTextStats;
      },
    },
  };
}
