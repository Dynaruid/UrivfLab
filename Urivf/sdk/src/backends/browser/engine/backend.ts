// SPDX-License-Identifier: BSD-3-Clause
import type { RendererCapabilities } from '@urivf/core/ui/types';
import type { EngineApi, EngineRuntime } from '@urivf/core/hosting/engine-module';
import type { WebBackendFactory, WebDisplayHost, WebRenderBackend } from '../render-backend.ts';
import type { EngineSupply, WebRenderChoice } from '../render-selection.ts';
import { EngineDisplay } from './display.ts';
import type { EngineResourceSuppliers } from './display.ts';
import type { WebEngine } from './engine.ts';
import { EnginePictureFrames } from './pictures.ts';
import { EngineViewResources } from './resources.ts';
import { EngineTextService } from './text.ts';

/** The GPU API and the runtime of a choice whose profile names a renderer of this kind. */
export function engineOf(choice: WebRenderChoice): {
  readonly api: EngineApi;
  readonly supply: EngineSupply;
} {
  if (!choice.engine)
    throw new Error(`Profile ${choice.profile.id} needs the renderer runtime of its build`);
  return choice.engine;
}

const capabilities: RendererCapabilities = Object.freeze({
  admission: 'bounded',
  completion: 'gpu-retired',
  present: 'unobserved',
  textRanges: true,
  nativeIdentity: true,
  notifications: 'submitted-and-retired',
});

export interface EngineBackendOptions {
  /** The started module, whose store keeps the fonts, paragraphs and images of a view. */
  readonly runtime?: Pick<EngineRuntime, 'openResources'>;
  /** False decodes every image in the module, whatever decoders the browser has. */
  readonly browserDecoders?: boolean;
}

/**
 * The backend of a renderer that ships as a Wasm module. Every service is its own: the display,
 * pictures, images, captures, path queries, and text, which the module lays out and its surface
 * draws. Nothing of it reaches CanvasKit.
 */
export function engineBackend(
  engine: WebEngine,
  api: EngineApi,
  loadRuntime: () => Promise<Pick<EngineRuntime, 'open'>>,
  { runtime, browserDecoders }: EngineBackendOptions = {},
): WebBackendFactory {
  return (request): WebRenderBackend => {
    const frames = new EnginePictureFrames();
    const resources = new EngineViewResources(
      engine,
      request.owner,
      runtime && (() => runtime.openResources(engine.textInkOwner)),
      browserDecoders === undefined ? {} : { browserDecoders },
    );
    // Fonts and paragraphs live in the same store as the images.
    const text = new EngineTextService(engine, request.owner, resources.shared, (image) =>
      resources.storedImage(image),
    );
    const suppliers: EngineResourceSuppliers = {
      kindOf(resource) {
        if (frames.has(resource)) return 'picture';
        if (resources.has(resource)) return 'image';
        return text.kindOf(resource);
      },
      pictures: { frame: (resource) => frames.frame(resource) },
      images: {
        source: (resource) => resources.source(resource),
        setCaptureTarget: (target) => resources.setCaptureTarget(target),
      },
      paragraphs: { source: (resource) => text.source(resource) },
      setRetirementListener(listener) {
        frames.setRetirementListener(listener);
        resources.setRetirementListener(listener);
        text.setRetirementListener(listener);
      },
    };
    const options = {
      ...(request.maxRasterScale === undefined ? {} : { maxRasterScale: request.maxRasterScale }),
      ...(request.retainedBackingPixelLimit === undefined
        ? {}
        : { retainedBackingPixelLimit: request.retainedBackingPixelLimit }),
    };
    return {
      capabilities,
      bind(registry) {
        resources.bind(registry);
        text.bind(registry);
      },
      // Text is laid out in logical units and drawn at the scale of each frame.
      updateMetrics() {},
      setVisible() {},
      async dispose() {
        frames.clear();
        // The store goes with the resources, and every font and paragraph with it.
        text.dispose();
        resources.dispose();
      },
      text,
      fonts: {
        registerFont: (family, bytes) => text.registerFont(family, bytes),
        registerFallbackFont: (family, bytes) => text.registerFallbackFont(family, bytes),
        get onMissingGlyphs() {
          return text.onMissingGlyphs;
        },
        set onMissingGlyphs(listener) {
          text.onMissingGlyphs = listener;
        },
      },
      images: {
        decode: (asset, bytes) =>
          asset.kind === 'font' ? text.decodeFont(asset, bytes) : resources.decode(asset, bytes),
        createRgbaFrame: (bytes, width, height) => resources.createRgbaFrame(bytes, width, height),
        instantiateCodec: (bytes, options) => resources.instantiateCodec(bytes, options),
        imagePixels: (resource) => resources.imagePixels(resource),
      },
      pictures: {
        framePictures: frames.backend,
        rasterize: (capture, width, height) => resources.rasterize(capture, width, height),
        rasterizeAsync: (capture, width, height) =>
          resources.rasterizeAsync(capture, width, height),
        retirePictures() {},
        rasterPlatformView: (frame, range, bounds) =>
          resources.rasterPlatformView(frame, range, bounds),
      },
      paths: resources.paths,
      wasmMemory: 'compatible',
      // Every service is the renderer's own. The view loads no module that could borrow one.
      borrowedServices: [],
      unavailableServices: [],
      diagnostics: {
        owner: request.owner,
        get text() {
          return text.stats;
        },
      },
      // wgpu's WebGL2 surface only takes canvases of the window that loaded its module, so a view
      // drawn with it shows dialogs inside the view. WebGPU draws into popup canvases.
      dialogWindows: api !== 'webgl2',
      openDisplay: ({ telemetry, recovered, lost }: WebDisplayHost) =>
        new EngineDisplay(engine, suppliers, request.owner, api, loadRuntime, options, {
          failure: (stage, error) => telemetry.failure(stage, error),
          frame: (result, encodedBytes, timing) => {
            telemetry.sample('encode', timing.encode);
            telemetry.sample('engineStage', timing.stage);
            telemetry.sample('enginePresent', timing.present);
            telemetry.paragraphRequests += result.paragraphs;
            telemetry.glyphs =
              telemetry.glyphs === undefined || result.glyphs === undefined
                ? undefined
                : telemetry.glyphs + result.glyphs;
            telemetry.encodedBytes += encodedBytes;
            telemetry.commands(result.drawn, 0, []);
            telemetry.framePasses = result.passes;
            const effects = telemetry.effects;
            for (const key of Object.keys(effects) as (keyof typeof effects)[])
              effects[key] += result.effects[key];
          },
          refused: ({ count, opcodes, reasons }) => telemetry.commands(0, count, opcodes, reasons),
          resources: (bytes, uploadBytes) => {
            telemetry.resourceBytes = bytes;
            telemetry.peakResourceBytes = Math.max(bytes, telemetry.peakResourceBytes);
            telemetry.resourceUploadBytes += uploadBytes;
          },
          textures: (stats) => {
            telemetry.textureBytes =
              stats.imageBytes + stats.glyphPictureBytes + (stats.glyphAtlasBytes ?? 0);
            telemetry.keptPictures = Object.freeze([
              stats.keptPictures,
              stats.keptPictureBytes,
              stats.keptPicturesDrawn,
              stats.keptPicturesMade,
              stats.keptPicturesShifted,
              stats.clipsShifted,
            ]);
            telemetry.framePictures = Object.freeze([...stats.framePictures]);
          },
          pipelines: ({ declared, ahead, late, unseen }) => {
            telemetry.pipelines = Object.freeze({ declared, ahead, late, unseen });
          },
          recovered,
          lost,
        }),
    };
  };
}
