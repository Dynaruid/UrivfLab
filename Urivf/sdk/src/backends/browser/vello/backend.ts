// SPDX-License-Identifier: BSD-3-Clause
import type { RendererCapabilities } from '@urivf/core/ui/types';
import { WebBackendServiceError, webBackendServices } from '../render-backend.ts';
import type {
  WebBackendFactory,
  WebBackendRequest,
  WebBackendService,
  WebDisplayHost,
  WebRenderBackend,
} from '../render-backend.ts';
import type { CanvasKitSupply, WebRenderChoice } from '../render-selection.ts';
import type { VelloApi, VelloRuntime } from '@urivf/vello-web/loader';
import type { BorrowedFactory } from './borrowed.ts';
import { loadVelloRuntime, VelloDisplay } from './display.ts';
import type { VelloResourceSuppliers } from './display.ts';
import { VelloPictureFrames } from './pictures.ts';

/** Everything of the contract but the display, which is Vello's own in every build. */
type Services = Omit<WebRenderBackend, 'openDisplay' | 'dialogWindows'>;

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
 * The services of a view whose build supplies no CanvasKit. Shapes, gradients, effects and
 * recorded pictures draw, as Vello needs nothing else for them; a call that needs text,
 * fonts, image decoding, a capture or a path query fails with the name of its service.
 */
function standaloneServices(
  profile: string,
  request: WebBackendRequest,
): { readonly services: Services; readonly suppliers: VelloResourceSuppliers } {
  const fail = (service: WebBackendService, operation: string): never => {
    throw new WebBackendServiceError(service, profile, operation);
  };
  const frames = new VelloPictureFrames();
  return {
    services: {
      capabilities,
      bind() {},
      updateMetrics() {},
      setVisible() {},
      async dispose() {
        frames.clear();
      },
      text: {
        layout: () => fail('text-fonts', 'text layout'),
        range: () => fail('text-fonts', 'a text range query'),
        hit: () => fail('text-fonts', 'a text hit test'),
      },
      fonts: {
        registerFont: (family) => fail('text-fonts', `registering the font ${family}`),
        registerFallbackFont: () => fail('text-fonts', 'registering a fallback font'),
        onMissingGlyphs: undefined,
      },
      images: {
        decode: (asset) =>
          asset.kind === 'font'
            ? fail('text-fonts', `the font asset ${asset.id}`)
            : fail('images', `decoding the image asset ${asset.id}`),
        createRgbaFrame: () => fail('images', 'an image from pixels'),
        instantiateCodec: () => fail('images', 'decoding an image'),
        imagePixels: () => fail('images', 'reading image pixels'),
      },
      pictures: {
        framePictures: frames.backend,
        rasterize: () => fail('pictures-captures', 'a capture'),
        retirePictures() {},
        rasterPlatformView: () =>
          fail('pictures-captures', 'the foreground of a native platform view'),
      },
      paths: { contains: () => fail('path-queries', 'a path hit test') },
      wasmMemory: 'compatible',
      borrowedServices: [],
      unavailableServices: webBackendServices,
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
    },
    suppliers: {
      // Only pictures exist here: every other kind comes from a service that fails first.
      kindOf(resource) {
        if (!frames.has(resource)) throw new Error('Vello resource retired or unknown');
        return 'picture';
      },
      pictures: { frame: (resource) => frames.frame(resource) },
      images: { pixels: () => fail('images', 'reading image pixels') },
      paragraphs: { raster: () => fail('text-fonts', 'a paragraph raster') },
      setRetirementListener: (listener) => frames.setRetirementListener(listener),
    },
  };
}

/**
 * Resolves with the way to open a Vello view's backend. The Vello runtime itself starts when
 * the display opens, so the display reports a runtime that fails.
 */
export async function load(choice: WebRenderChoice): Promise<WebBackendFactory> {
  const { api, supply } = velloOf(choice);
  return velloBackend(
    choice.profile.id,
    api,
    () => loadVelloRuntime(supply),
    choice.canvasKit && (await borrow(choice.canvasKit)),
  );
}

/**
 * The Vello backend of `profile`. The display is Vello's own. The four services come from
 * CanvasKit through `borrowed` where the build supplies it, and fail by name where it does
 * not.
 */
export function velloBackend(
  profile: string,
  api: VelloApi,
  loadRuntime: () => Promise<Pick<VelloRuntime, 'open'>>,
  borrowed?: BorrowedFactory,
): WebBackendFactory {
  return (request): WebRenderBackend => {
    let services: Services, suppliers: VelloResourceSuppliers;
    if (borrowed) {
      const { suppliers: read, ...library } = borrowed(request);
      suppliers = read;
      services = { ...library, borrowedServices: webBackendServices, unavailableServices: [] };
    } else ({ services, suppliers } = standaloneServices(profile, request));
    const options = {
      ...(request.maxRasterScale === undefined ? {} : { maxRasterScale: request.maxRasterScale }),
      ...(request.retainedBackingPixelLimit === undefined
        ? {}
        : { retainedBackingPixelLimit: request.retainedBackingPixelLimit }),
    };
    return {
      ...services,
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
