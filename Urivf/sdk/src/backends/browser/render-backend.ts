// SPDX-License-Identifier: BSD-3-Clause
import type { AssetRef } from '@urivf/core/foundation/assets';
import type { ImageBackend } from '@urivf/core/hosting/images';
import type { FramePictureBackend } from '@urivf/core/hosting/pictures';
import type { PlatformViewDrawRange } from '@urivf/core/hosting/platform-views';
import type { RasterizationBackend } from '@urivf/core/hosting/rasterization';
import type { RendererEvents } from '@urivf/core/hosting/renderer-events';
import type { ResourceLease, ResourceRegistry } from '@urivf/core/hosting/resources';
import type { ResolvedAsset } from '@urivf/core/hosting/services';
import type { WebSurfaceMetrics } from '@urivf/core/hosting/web-surface';
import type { FrameDiagnostics } from '@urivf/core/ui/frame';
import type { PathQueryService } from '@urivf/core/ui/path';
import type {
  PaintFrame,
  Rect,
  RendererCapabilities,
  ResourceId,
  SubmitResult,
  TextLayoutService,
  ViewOwner,
} from '@urivf/core/ui/types';
import type { DirectDisplay } from './direct-display.ts';
import type { DomViewFrame } from './platform-views.ts';
import type { RenderFailureStage, WebRenderPath } from './render-common.ts';
import type { WebRenderChoice } from './render-selection.ts';
import type { WebRenderTelemetry } from './render-telemetry.ts';

/**
 * The services a renderer backend gives a view besides its display. A backend that has not
 * implemented one yet borrows it from CanvasKit or fails each call with the service's name.
 */
export const webBackendServices = Object.freeze([
  'text-fonts',
  'images',
  'pictures-captures',
  'path-queries',
] as const);
export type WebBackendService = (typeof webBackendServices)[number];

/** A backend was asked for a service it neither implements nor can borrow in this build. */
export class WebBackendServiceError extends Error {
  constructor(
    readonly service: WebBackendService,
    readonly profile: string,
    operation: string,
  ) {
    super(
      `Urivf render profile ${profile} has no ${service} service in this build: ${operation} ` +
        'needs CanvasKit, which the build does not supply',
    );
    this.name = 'WebBackendServiceError';
  }
}

/** Font registration and missing-glyph reports, which core's layout contract leaves out. */
export interface WebFontService {
  /** Register a face under `family` and return its font resource. */
  registerFont(family: string, bytes: Uint8Array): ResourceId;
  /** Register a face for glyphs no other font has. False when the face adds nothing. */
  registerFallbackFont(family: string | undefined, bytes: Uint8Array): boolean;
  /** Called with the code points a layout found no glyph for. */
  onMissingGlyphs: ((codePoints: readonly number[]) => void) | undefined;
}

/** Pixels of one image, premultiplied sRGB RGBA rows. */
export interface WebImagePixels {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

/** Decoding of declared assets and of the frames the image service of core asks for. */
export interface WebImageService extends Pick<ImageBackend, 'instantiateCodec'> {
  /** Decode a declared image or font asset into the resource its descriptor names. */
  decode(asset: AssetRef & { fontFamily?: string }, bytes: Uint8Array): ResolvedAsset;
  createRgbaFrame: NonNullable<ImageBackend['createRgbaFrame']>;
  imagePixels(resource: ResourceId): WebImagePixels;
}

/** Recorded pictures and the captures drawn from them. */
export interface WebPictureService {
  readonly framePictures: FramePictureBackend;
  rasterize: RasterizationBackend['rasterize'];
  /**
   * For a backend that draws captures on a GPU it cannot wait for. Its captures keep their
   * recordings until they retire, so the view keeps no cache of captures by recording.
   */
  rasterizeAsync?: NonNullable<RasterizationBackend['rasterizeAsync']>;
  /** Let go of the native pictures kept for captures. */
  retirePictures(): void;
  /**
   * Draw one range of a frame into premultiplied RGBA rows of `bounds`, for the foreground of
   * a native platform view.
   */
  rasterPlatformView(frame: PaintFrame, range: PlatformViewDrawRange, bounds: Rect): Uint8Array;
}

/** Text counters of one view. Only values the app owns; no native object. */
export interface WebTextDiagnostics {
  readonly paragraphs: number;
  readonly producers: number;
  readonly retainedOnly: number;
  readonly fontProviders: number;
  readonly fontProviderSourceBytes: number;
  readonly failed: boolean;
}

/** What a display reports to the view that owns it. */
export interface WebDisplayHost {
  readonly telemetry: WebRenderTelemetry;
  /** The surface draws again after a loss on a new GPU surface; the view needs a new frame. */
  recovered(): void;
  /** The surface is gone and the display cannot bring it back. */
  lost(reason: string): void;
}

/** Why frames drawn off the main thread stopped. */
export interface WebWorkerFailure extends Error {
  readonly stage: RenderFailureStage;
}

/** Frames of a view drawn off the main thread, on a canvas the view gave away. */
export interface WebWorkerFrames {
  canBuildFrame(): boolean;
  /** Whether a frame refused while its resources registered may be submitted again as it is. */
  keepPendingFrame(frame: PaintFrame): boolean;
  /** A rejected frame leaves its lease with the caller. `commit` runs once the frame is sent. */
  submit(
    frame: PaintFrame,
    lease: ResourceLease,
    diagnostics?: FrameDiagnostics,
    composition?: DomViewFrame,
    commit?: () => void,
  ): SubmitResult;
  updateMetrics(metrics: WebSurfaceMetrics): void;
  setVisible(visible: boolean): void;
  /** A platform-view foreground canvas given to these frames is gone. */
  releaseLayer(canvas: HTMLCanvasElement): void;
  /** Return every lease, drained when `graceful` and discarded otherwise. */
  close(graceful: boolean): Promise<void>;
}

/** What a worker route needs from the view it draws. */
export interface WebWorkerHost {
  readonly owner: ViewOwner;
  readonly telemetry: WebRenderTelemetry;
  /** Submission and retirement notifications of the view's worker frames. */
  readonly events: RendererEvents;
  /** Aborts when the view closes. */
  readonly signal: AbortSignal;
  readonly assetsRoot: URL;
  /** The clipping parent whose content box sizes the view, when it has one. */
  readonly canvasViewport: HTMLElement | undefined;
  readonly visible: boolean;
  /** Throws when the view stopped opening. */
  checkOpening(): void;
  /** A frame kept while its resources registered may be submitted now. */
  submitPrepared(): void;
  /** These frames stopped; the view closes them and draws another way. */
  failed(frames: WebWorkerFrames, failure: WebWorkerFailure): void;
}

export interface WebWorkerOpening {
  /** The frames, or `undefined` when the view must draw on the main thread. */
  readonly frames?: WebWorkerFrames;
  readonly path?: Exclude<WebRenderPath, 'direct'>;
  /** The canvas went to the worker, so drawing on the main thread needs a new one. */
  readonly transferred: boolean;
}

/**
 * An optional way to draw a view off the main thread. A backend without one draws directly,
 * whatever render mode was asked for.
 */
export interface WebWorkerRoute {
  /**
   * Reserve the memory a worker takes for the view on `canvas`. False, with the reason in
   * telemetry, when the view must draw on the main thread.
   */
  reserve(canvas: HTMLCanvasElement): boolean;
  /** Give the reservation back. */
  release(): void;
  /**
   * Move `canvas` to a worker. Reasons to draw directly instead go to telemetry; only a
   * runtime that failed its integrity check, or a view that stopped opening, throws.
   */
  open(canvas: HTMLCanvasElement, generation: number): Promise<WebWorkerOpening>;
  /**
   * Whether frames that stopped with `failure` may open once more on a new canvas. A route
   * allows this a bounded number of times, so asking counts.
   */
  restarts(failure: WebWorkerFailure): boolean;
}

/**
 * One renderer behind a view. The SDK opens the backend of the selected profile and reaches
 * the renderer only through these six parts:
 *
 * - display: `openDisplay` and the optional `workerRoute`
 * - text and fonts: `text`, `fonts`
 * - images: `images`
 * - pictures and captures: `pictures`
 * - path queries: `paths`
 * - lifetime: `capabilities`, `bind`, `updateMetrics`, `setVisible`, `dispose`
 *
 * How a display reads the resources its frames name is the backend's own business.
 */
export interface WebRenderBackend {
  readonly capabilities: RendererCapabilities;
  /** Attach the registry that owns the view's resources. Called once, before any service. */
  bind(resources: ResourceRegistry): void;
  updateMetrics(metrics: WebSurfaceMetrics): void;
  setVisible(visible: boolean): void;
  /** Release everything the services hold. The view disposes its display first. */
  dispose(): Promise<void>;

  /** The display that draws on the view's canvas from the main thread. Called once. */
  openDisplay(host: WebDisplayHost): DirectDisplay;
  /** The worker route of the view, for a backend that has one. Called once. */
  workerRoute?(host: WebWorkerHost): WebWorkerRoute;

  readonly text: TextLayoutService;
  readonly fonts: WebFontService;
  readonly images: WebImageService;
  readonly pictures: WebPictureService;
  readonly paths: PathQueryService;

  /** Whether the Wasm memory of the runtime that lays out text is shared with workers. */
  readonly wasmMemory: 'shared' | 'compatible';
  /** Whether a dialog of the view can draw in a window of its own. */
  readonly dialogWindows: boolean;
  /** Services this backend takes from CanvasKit for now. */
  readonly borrowedServices: readonly WebBackendService[];
  /** Services that fail when called: not implemented, and the build supplies no CanvasKit. */
  readonly unavailableServices: readonly WebBackendService[];
  readonly diagnostics: { readonly owner: ViewOwner; readonly text: WebTextDiagnostics };
}

/** What every backend is opened with. */
export interface WebBackendRequest {
  readonly owner: ViewOwner;
  /** A detached canvas of the view's document, for a renderer that draws off screen. */
  createCanvas(): HTMLCanvasElement;
  readonly maxRasterScale?: number;
  readonly retainedBackingPixelLimit?: number;
  /** Ganesh: keep the drawing buffer readable after presentation. */
  readonly preserveDrawingBuffer?: boolean;
}

/** Opens the backend of one view on a runtime its module already loaded. */
export type WebBackendFactory = (request: WebBackendRequest) => WebRenderBackend;

/**
 * What the module of a backend exports. App start imports the module of the selected profile
 * alone, so a view never fetches the code or the runtime of another renderer.
 */
export interface WebBackendModule {
  /** Start the runtimes of the profile before a view asks for them. */
  prepare(choice: WebRenderChoice): Promise<void>;
  /** Start what a view needs before it opens, and resolve with the way to open its backend. */
  load(choice: WebRenderChoice): Promise<WebBackendFactory>;
}
