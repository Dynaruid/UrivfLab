// SPDX-License-Identifier: BSD-3-Clause
import type { RendererCapabilities } from '@urivf/core/ui/types';
import type { WebBackendFactory, WebDisplayHost, WebRenderBackend } from '../render-backend.ts';
import type { WebRenderChoice } from '../render-selection.ts';
import type { FemtovgApi, FemtovgRuntime } from '@urivf/femtovg-web/loader';
import { loadFemtovgRuntime, FemtovgDisplay } from './display.ts';
import type { FemtovgResourceSuppliers } from './display.ts';
import { FemtovgPictureFrames } from './pictures.ts';
import { FemtovgViewResources } from './resources.ts';
import { FemtovgTextService } from './text.ts';

function femtovgOf(choice: WebRenderChoice) {
  if (!choice.femtovg) throw new Error('A femtovg profile needs the femtovg runtime of its build');
  return choice.femtovg;
}

/**
 * Starts the runtime a femtovg view uses before it asks. A view shares it; a femtovg runtime that
 * fails is reported by the display of the view, with the stage that failed. CanvasKit is not
 * started, whether the build supplies it or not.
 */
export async function prepare(choice: WebRenderChoice): Promise<void> {
  await loadFemtovgRuntime(femtovgOf(choice).supply).catch(() => undefined);
}

const capabilities: RendererCapabilities = Object.freeze({
  admission: 'bounded',
  completion: 'gpu-retired',
  present: 'unobserved',
  textRanges: true,
  nativeIdentity: true,
  notifications: 'submitted-and-retired',
});

/**
 * Resolves with the way to open a femtovg view's backend. The femtovg module starts here, as a
 * view keeps its fonts, paragraphs and images and answers its text and path queries in the
 * module before any surface opens. A module that fails is reported by the display of the view,
 * with the stage that failed.
 */
export async function load(choice: WebRenderChoice): Promise<WebBackendFactory> {
  const { api, supply } = femtovgOf(choice);
  const runtime = await loadFemtovgRuntime(supply).catch(() => undefined);
  return femtovgBackend(
    choice.profile.id,
    api,
    () => loadFemtovgRuntime(supply),
    runtime ? { runtime } : {},
  );
}

export interface FemtovgBackendOptions {
  /** The started femtovg module, whose store keeps the fonts, paragraphs and images of a view. */
  readonly runtime?: Pick<FemtovgRuntime, 'openResources'>;
  /** False decodes every image in the module, whatever decoders the browser has. */
  readonly browserDecoders?: boolean;
}

/**
 * The femtovg backend of `profile`. Every service is femtovg's own: the display, pictures, images,
 * captures, path queries, and text, which Parley lays out in the module and the surface draws
 * as glyphs. Nothing of it reaches CanvasKit.
 */
export function femtovgBackend(
  profile: string,
  api: FemtovgApi,
  loadRuntime: () => Promise<Pick<FemtovgRuntime, 'open'>>,
  { runtime, browserDecoders }: FemtovgBackendOptions = {},
): WebBackendFactory {
  return (request): WebRenderBackend => {
    const frames = new FemtovgPictureFrames();
    const resources = new FemtovgViewResources(
      request.owner,
      runtime && (() => runtime.openResources()),
      browserDecoders === undefined ? {} : { browserDecoders },
    );
    // Fonts and paragraphs live in the same store as the images.
    const text = new FemtovgTextService(request.owner, resources.shared);
    const suppliers: FemtovgResourceSuppliers = {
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
        // The foreground of a native platform view goes to its host as pixels within the
        // frame that shows it. femtovg draws on the GPU and reads back later, and no CPU
        // renderer stands in, so the host keeps the foreground it can draw from shapes.
        rasterPlatformView() {
          throw new Error(
            `Urivf render profile ${profile} has no pixels for the foreground of a native ` +
              'platform view within the frame: it draws on the GPU and reads back later',
          );
        },
      },
      paths: resources.paths,
      wasmMemory: 'compatible',
      // Every service is femtovg's own. The view loads no module that could borrow one.
      borrowedServices: [],
      unavailableServices: [],
      diagnostics: {
        owner: request.owner,
        get text() {
          return text.stats;
        },
      },
      // femtovg's WebGL2 surface only takes canvases of the window that loaded its module, so a
      // view drawn with it shows dialogs inside the view. WebGPU draws into popup canvases.
      dialogWindows: api !== 'webgl2',
      openDisplay: ({ telemetry, recovered, lost }: WebDisplayHost) =>
        new FemtovgDisplay(suppliers, request.owner, api, loadRuntime, options, {
          failure: (stage, error) => telemetry.failure(stage, error),
          frame: (result, encodedBytes, timing) => {
            telemetry.sample('encode', timing.encode);
            telemetry.sample('femtovgStage', timing.stage);
            telemetry.sample('femtovgPresent', timing.present);
            telemetry.paragraphRequests += result.paragraphs;
            telemetry.glyphs += result.glyphs;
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
              stats.imageBytes + stats.glyphPictureBytes + stats.glyphAtlasBytes;
          },
          recovered,
          lost,
        }),
    };
  };
}
