// SPDX-License-Identifier: BSD-3-Clause
import type { RendererCapabilities } from '@urivf/core/ui/types';
import { WebBackendServiceError } from '../render-backend.ts';
import type {
  WebBackendFactory,
  WebBackendRequest,
  WebDisplayHost,
  WebRenderBackend,
} from '../render-backend.ts';
import type { CanvasKitSupply, WebRenderChoice } from '../render-selection.ts';
import type { VelloApi, VelloRuntime } from '@urivf/vello-web/loader';
import type { BorrowedFactory, VelloText } from './borrowed.ts';
import { loadVelloRuntime, VelloDisplay } from './display.ts';
import type { VelloResourceSuppliers } from './display.ts';
import { VelloPictureFrames } from './pictures.ts';
import { VelloViewResources } from './resources.ts';

function velloOf(choice: WebRenderChoice) {
  if (!choice.vello) throw new Error('A Vello profile needs the Vello runtime of its build');
  return choice.vello;
}

/** The module that reaches CanvasKit. Fetched only by a build that supplies CanvasKit. */
async function borrow(supply: CanvasKitSupply) {
  const { loadBorrowedServices } = await import('./borrowed.ts');
  return loadBorrowedServices(supply);
}

/**
 * Starts the runtimes a Vello view uses before it asks. A view shares them; a Vello runtime
 * that fails is reported by the display of the view, with the stage that failed.
 */
export async function prepare(choice: WebRenderChoice): Promise<void> {
  const { supply } = velloOf(choice);
  await Promise.all([
    loadVelloRuntime(supply).catch(() => undefined),
    choice.canvasKit && borrow(choice.canvasKit),
  ]);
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
 * Text of a view whose build supplies no CanvasKit: every call fails with the name of the
 * service. Shapes, gradients, effects, pictures, images, captures and path queries need
 * nothing of it.
 */
function standaloneText(profile: string, request: WebBackendRequest): VelloText {
  const fail = (operation: string): never => {
    throw new WebBackendServiceError('text-fonts', profile, operation);
  };
  return {
    bind() {},
    updateMetrics() {},
    setVisible() {},
    async dispose() {},
    text: {
      layout: () => fail('text layout'),
      range: () => fail('a text range query'),
      hit: () => fail('a text hit test'),
    },
    fonts: {
      registerFont: (family) => fail(`registering the font ${family}`),
      registerFallbackFont: () => fail('registering a fallback font'),
      onMissingGlyphs: undefined,
    },
    wasmMemory: 'compatible',
    diagnostics: {
      owner: request.owner,
      text: Object.freeze({
        paragraphs: 0,
        producers: 0,
        retainedOnly: 0,
        fontProviders: 0,
        fontProviderSourceBytes: 0,
        failed: false,
      }),
    },
    decodeFont: (asset) => fail(`the font asset ${asset.id}`),
    kindOf() {
      throw new Error('Vello resource retired or unknown');
    },
    paragraphs: { raster: () => fail('a paragraph raster') },
    setRetirementListener() {},
  };
}

/**
 * Resolves with the way to open a Vello view's backend. The Vello module starts here, as a
 * view keeps its images and answers its path queries in the module before any surface opens.
 * A module that fails is reported by the display of the view, with the stage that failed.
 */
export async function load(choice: WebRenderChoice): Promise<WebBackendFactory> {
  const { api, supply } = velloOf(choice);
  const [runtime, borrowed] = await Promise.all([
    loadVelloRuntime(supply).catch(() => undefined),
    choice.canvasKit && borrow(choice.canvasKit),
  ]);
  return velloBackend(choice.profile.id, api, () => loadVelloRuntime(supply), {
    ...(runtime ? { runtime } : {}),
    ...(borrowed ? { borrowed } : {}),
  });
}

export interface VelloBackendOptions {
  /** The started Vello module, whose store keeps the images of a view. */
  readonly runtime?: Pick<VelloRuntime, 'openResources'>;
  /** Text and fonts from CanvasKit, where the build supplies it. */
  readonly borrowed?: BorrowedFactory;
  /** False decodes every image in the module, whatever decoders the browser has. */
  readonly browserDecoders?: boolean;
}

/**
 * The Vello backend of `profile`. The display, pictures, images, captures and path queries
 * are Vello's own. Text and fonts come from CanvasKit through `borrowed` where the build
 * supplies it, and fail by name where it does not.
 */
export function velloBackend(
  profile: string,
  api: VelloApi,
  loadRuntime: () => Promise<Pick<VelloRuntime, 'open'>>,
  { runtime, borrowed, browserDecoders }: VelloBackendOptions = {},
): WebBackendFactory {
  return (request): WebRenderBackend => {
    const text = borrowed ? borrowed(request) : standaloneText(profile, request);
    const frames = new VelloPictureFrames();
    const resources = new VelloViewResources(
      request.owner,
      runtime && (() => runtime.openResources()),
      browserDecoders === undefined ? {} : { browserDecoders },
    );
    const suppliers: VelloResourceSuppliers = {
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
      paragraphs: text.paragraphs,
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
      updateMetrics: (metrics) => text.updateMetrics(metrics),
      setVisible: (visible) => text.setVisible(visible),
      async dispose() {
        frames.clear();
        try {
          resources.dispose();
        } finally {
          await text.dispose();
        }
      },
      text: text.text,
      fonts: text.fonts,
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
        // frame that shows it. Vello draws on the GPU and reads back later, and no CPU
        // renderer stands in, so the host keeps the foreground it can draw from shapes.
        rasterPlatformView() {
          throw new Error(
            `Urivf render profile ${profile} has no pixels for the foreground of a native ` +
              'platform view within the frame: it draws on the GPU and reads back later',
          );
        },
      },
      paths: resources.paths,
      wasmMemory: text.wasmMemory,
      borrowedServices: borrowed ? ['text-fonts'] : [],
      unavailableServices: borrowed ? [] : ['text-fonts'],
      diagnostics: text.diagnostics,
      // Vello's WebGL2 surface only takes canvases of the window that loaded its module, so a
      // view drawn with it shows dialogs inside the view. WebGPU draws into popup canvases.
      dialogWindows: api !== 'webgl2',
      openDisplay: ({ telemetry, recovered, lost }: WebDisplayHost) =>
        new VelloDisplay(suppliers, request.owner, api, loadRuntime, options, {
          failure: (stage, error) => telemetry.failure(stage, error),
          frame: (result, encodedBytes, timing) => {
            telemetry.sample('encode', timing.encode);
            telemetry.sample('velloStage', timing.stage);
            telemetry.sample('velloPresent', timing.present);
            telemetry.paragraphRequests += result.paragraphs;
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
          textures: (stats, rasterized) => {
            telemetry.textureBytes = stats.imageBytes + stats.rasterBytes;
            telemetry.paragraphRasterizations += rasterized;
            telemetry.rasterUploadBytes += stats.uploadedRasterBytes;
          },
          recovered,
          lost,
        }),
    };
  };
}
