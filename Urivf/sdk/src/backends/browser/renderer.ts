// SPDX-License-Identifier: BSD-3-Clause
import { RendererEvents } from '@urivf/core/hosting/renderer-events';
import type { ResourceLease } from '@urivf/core/hosting/resources';
import type { Renderer } from '@urivf/core/hosting/runtime';
import { isCurrent, paintFrameLimits } from '@urivf/core/ui/frame';
import type { FrameDiagnostics } from '@urivf/core/ui/frame';
import { frameWireVersion } from '@urivf/core/ui/frame-wire';
import { webFrameWireVersion } from '@urivf/core/ui/web-frame-wire';
import type {
  PaintFrame,
  RendererNotification,
  SubmitResult,
  ViewOwner,
} from '@urivf/core/ui/types';
import { webBackingSize, webGpuResourceCacheBytes } from '@urivf/skia-web/library';
import type {
  WebSkiaLibrary,
  WebSkiaSurfaceOptions,
  WebSurfaceMetrics,
} from '@urivf/skia-web/library';
import type { CanvasKitManifest } from './canvaskit-manifest.ts';
import { CanvasKitIntegrityError } from './canvaskit-loader.ts';
import { prepareCanvasKit } from './canvaskit.ts';
import {
  renderProtocolVersion,
  sharedBufferBytes,
  sharedProbeReply,
  sharedProbeRequest,
  workerBackingBytes,
  workerBackingPixelLimit,
  workerResourceBytes,
} from './render-protocol.ts';
import type { RenderFailureStage, WebRenderPath } from './render-protocol.ts';
import { sharedArrayBufferConstructor } from './render-shared-memory.ts';
import { RenderWorkerPort, RenderWorkerError } from './render-worker-port.ts';
import { RenderWorkerFrames } from './render-worker-frames.ts';
import { WebRenderTelemetry } from './render-telemetry.ts';
import { GaneshDisplay } from './direct-display.ts';
import type { DirectDisplay } from './direct-display.ts';
import { WebRenderProfileError } from './render-selection.ts';
import type { WebRenderChoice } from './render-selection.ts';
import { loadVelloRuntime, VelloDisplay, velloFailureStage } from './vello-display.ts';
import { readRetainedViewportLeft } from './environment.ts';
import type { DomPlatformViews } from './platform-views.ts';

interface BrowserRenderOptions extends WebSkiaSurfaceOptions {
  /** Profile and render mode resolved for this view. */
  readonly render: WebRenderChoice;
  readonly canvasViewport?: HTMLElement;
  readonly replaceCanvas?: (previous: HTMLCanvasElement) => HTMLCanvasElement;
  readonly assetsRoot: URL;
  readonly canvasKitRoot: URL;
  readonly canvasKitManifest: CanvasKitManifest;
  readonly signal?: AbortSignal;
  readonly onError?: (error: unknown) => void;
}
interface DisplaySurface {
  submitPrepared(): void;
  setPlatformViewComposition?(active: boolean): void;
  replace(create: NonNullable<BrowserRenderOptions['replaceCanvas']>): HTMLCanvasElement;
  publishGeneration(): void;
  closeFailedView(): void;
}

// The SDK realm shares the main Wasm instance, including with its dialog views.
// Limit additional instances and reserve the main readback cache and worker copies.
let workerReserved = false;

export class BrowserRenderer implements Renderer {
  readonly singleSubmissionPerTick = true;
  readonly capabilities: Renderer['capabilities'];
  private readonly telemetry: WebRenderTelemetry;
  private readonly lifetime = new AbortController();
  private readonly events: RendererEvents;
  private readonly surfaceOptions: WebSkiaSurfaceOptions;
  private readonly window: Window & typeof globalThis;
  private readonly directTimers = new Map<number, number>();
  private readonly directObservation: ReturnType<WebSkiaLibrary['observe']>;
  /** Draws on the display canvas from the main thread. */
  private readonly display: DirectDisplay;
  /** A Vello profile has no worker route and no CanvasKit display surface. */
  private readonly vello: boolean;
  private worker: RenderWorkerFrames | undefined;
  private workerReserved = false;
  private recovery: Promise<void> | undefined;
  private displaySurface: DisplaySurface | undefined;
  private platformViews: DomPlatformViews | undefined;
  private restartAvailable = true;
  private metrics: WebSurfaceMetrics | undefined;
  private visible = true;
  private epoch = 0;
  private transferred = false;
  private direct = false;
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly abort = () => this.lifetime.abort(this.options.signal?.reason);

  constructor(
    private readonly library: WebSkiaLibrary,
    private canvas: HTMLCanvasElement,
    private readonly owner: ViewOwner,
    private readonly options: BrowserRenderOptions,
    private readonly canOpen: () => boolean,
  ) {
    this.window = canvas.ownerDocument.defaultView!;
    this.capabilities = library.capabilities;
    this.events = new RendererEvents(owner);
    this.events.subscribe((event) => {
      if (event.kind === 'retired' && event.result === 'gpu-retired') this.markFrameReady();
    });
    const { render } = options;
    const requested = render.renderMode;
    if (!['direct', 'auto', 'worker-transfer', 'worker-shared'].includes(requested))
      throw new Error('Unknown Web render mode');
    this.telemetry = new WebRenderTelemetry(
      requested,
      this.window.isSecureContext === true,
      this.window.crossOriginIsolated === true,
      library.wasmMemory,
      {
        ...(render.requestedProfile === undefined
          ? {}
          : { requestedProfile: render.requestedProfile }),
        profile: render.profile.id,
        renderer: render.profile.identity.renderer,
        gpuBackend: render.profile.identity.gpuBackend,
        suppliedProfiles: render.suppliedProfiles,
        requestedMode: render.requestedMode,
      },
    );
    this.vello = !!render.vello;
    if (render.vello && requested !== 'direct')
      throw new Error('A Vello profile draws on the main thread');
    const vello = render.vello;
    this.display = vello
      ? new VelloDisplay(
          library,
          owner,
          vello.api,
          () => loadVelloRuntime(vello.supply),
          {
            ...(options.maxRasterScale === undefined
              ? {}
              : { maxRasterScale: options.maxRasterScale }),
            ...(options.retainedBackingPixelLimit === undefined
              ? {}
              : { retainedBackingPixelLimit: options.retainedBackingPixelLimit }),
          },
          {
            failure: (stage, error) => this.telemetry.failure(stage, error),
            frame: (result, encodedBytes, timing) => {
              this.telemetry.sample('encode', timing.encode);
              this.telemetry.sample('velloStage', timing.stage);
              this.telemetry.sample('velloPresent', timing.present);
              this.telemetry.paragraphRequests += result.paragraphs;
              this.telemetry.encodedBytes += encodedBytes;
              this.telemetry.commands(result.drawn, 0, []);
              this.telemetry.framePasses = result.passes;
              const effects = this.telemetry.effects;
              for (const key of Object.keys(effects) as (keyof typeof effects)[])
                effects[key] += result.effects[key];
            },
            refused: ({ count, opcodes, reasons }) =>
              this.telemetry.commands(0, count, opcodes, reasons),
            resources: (bytes, uploadBytes) => {
              this.telemetry.resourceBytes = bytes;
              this.telemetry.peakResourceBytes = Math.max(bytes, this.telemetry.peakResourceBytes);
              this.telemetry.resourceUploadBytes += uploadBytes;
            },
            textures: (stats, rasterized) => {
              this.telemetry.textureBytes = stats.imageBytes + stats.rasterBytes;
              this.telemetry.paragraphRasterizations += rasterized;
              this.telemetry.rasterUploadBytes += stats.uploadedRasterBytes;
            },
            recovered: () => {
              if (this.closed) return;
              this.telemetry.gpu = this.display.description;
              this.telemetry.surfaceGeneration++;
              this.displaySurface?.publishGeneration();
            },
            lost: (reason) => this.displayLost(reason),
          },
        )
      : new GaneshDisplay(library);
    this.surfaceOptions = {
      ...(options.maxRasterScale === undefined ? {} : { maxRasterScale: options.maxRasterScale }),
      ...(options.preserveDrawingBuffer === undefined
        ? {}
        : { preserveDrawingBuffer: options.preserveDrawingBuffer }),
      ...(options.retainedBackingPixelLimit === undefined
        ? {}
        : { retainedBackingPixelLimit: options.retainedBackingPixelLimit }),
    };
    this.directObservation = this.display.observe((event) => {
      if (event.kind === 'retired') {
        this.telemetry.retired(event.result);
        if (event.result === 'gpu-retired') this.markFrameReady();
        const started = this.directTimers.get(event.submission);
        if (event.result === 'gpu-retired' && started !== undefined)
          this.telemetry.sample('fence', performance.now() - started);
        this.directTimers.delete(event.submission);
      } else if (event.kind === 'failed') {
        this.telemetry.failure(this.display.failureStage, event.reason);
      }
    });
    options.signal?.addEventListener('abort', this.abort, { once: true });
    if (options.signal?.aborted) this.abort();
  }

  get diagnostics() {
    return this.telemetry.snapshot();
  }

  async open(): Promise<HTMLCanvasElement> {
    this.checkOpening();
    if (this.telemetry.requested !== 'direct') {
      if (!this.options.replaceCanvas) {
        this.telemetry.failure(
          'canvas-ownership',
          'Display canvas replacement permission is required for worker rendering',
        );
      } else if (this.reserveWorker() && (await this.tryWorker())) {
        return this.canvas;
      }
    }
    if (this.transferred) this.replaceCanvas();
    await this.openDirect();
    return this.canvas;
  }

  bindSurface(surface: DisplaySurface): void {
    this.displaySurface = surface;
  }

  bindPlatformViews(platformViews: DomPlatformViews): void {
    this.platformViews = platformViews;
  }

  parkPlatformViewCanvas(canvas: HTMLCanvasElement): boolean {
    return this.direct && this.display.parkCanvas(canvas);
  }

  releasePlatformViewCanvas(canvas: HTMLCanvasElement): void {
    if (this.direct) this.display.releaseCanvas(canvas);
    else this.worker?.releaseLayer(canvas);
  }

  private reserveWorker(): boolean {
    const { canvas, window } = this;
    const viewport = this.options.canvasViewport ?? canvas;
    const memory = (window.navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const scale = window.devicePixelRatio || 1;
    const { width, height } = webBackingSize(
      {
        scale,
        physicalWidth: Math.round(viewport.clientWidth * scale),
        physicalHeight: Math.round(viewport.clientHeight * scale),
        physicalRasterOffsetX: this.options.canvasViewport
          ? Math.round((readRetainedViewportLeft(canvas.ownerDocument) ?? 0) * scale)
          : 0,
      },
      this.options.maxRasterScale,
    );
    if (
      workerReserved ||
      (memory !== undefined && memory < 4) ||
      width * height > workerBackingPixelLimit
    ) {
      this.telemetry.failure(
        'worker-budget',
        'Web worker memory reservation unavailable for this view',
      );
      return false;
    }
    workerReserved = this.workerReserved = true;
    this.telemetry.reservedBytes =
      this.options.canvasKitManifest.initialMemoryBytes * 2 +
      workerBackingBytes +
      workerResourceBytes * 2 +
      sharedBufferBytes;
    return true;
  }

  private releaseWorkerReservation(): void {
    if (!this.workerReserved) return;
    workerReserved = this.workerReserved = false;
    this.telemetry.reservedBytes = 0;
  }

  private checkOpening(): void {
    this.lifetime.signal.throwIfAborted();
    if (this.closed || !this.canOpen() || this.window.closed || !this.canvas.isConnected)
      throw new Error('Web surface opening cancelled');
  }

  private async tryWorker(): Promise<boolean> {
    let stage: RenderFailureStage = 'worker-script';
    let port: RenderWorkerPort | undefined;
    const signal = this.lifetime.signal;
    try {
      this.checkOpening();
      const { assetsRoot, canvasKitRoot, canvasKitManifest } = this.options;
      if (typeof this.canvas.transferControlToOffscreen !== 'function')
        throw new RenderWorkerError('canvas-transfer', 'Offscreen canvas transfer unavailable');
      const assets = await prepareCanvasKit(canvasKitRoot, canvasKitManifest);
      port = await RenderWorkerPort.open(
        this.canvas,
        assetsRoot,
        {
          owner: this.owner,
          generation: ++this.epoch,
        },
        signal,
      );
      const ready = await port.request(
        {
          kind: 'probe',
          protocol: renderProtocolVersion,
          frameWire: frameWireVersion,
          webFrameWire: webFrameWireVersion,
          root: canvasKitRoot.href,
          manifest: canvasKitManifest,
          assets,
          options: this.surfaceOptions,
        },
        'ready',
        stage,
        [],
        signal,
      );
      this.checkOpening();
      this.telemetry.workerIsolated = ready.isolated;
      const shared = await this.checkShared(port, ready.isolated);
      this.checkOpening();
      stage = 'canvas-transfer';
      const canvas = this.canvas.transferControlToOffscreen();
      this.transferred = true;
      stage = 'worker-attach';
      const attached = await port.request(
        { kind: 'attach', canvas, useShared: !!shared },
        'attached',
        stage,
        [canvas],
        signal,
      );
      this.checkOpening();
      // The worker and main readback contexts use the same CanvasKit build.
      this.telemetry.reservedBytes += (attached.gpuCacheLimitBytes ?? webGpuResourceCacheBytes) * 2;
      port.post({ kind: 'visibility', visible: this.visible });
      const connection: RenderWorkerFrames = new RenderWorkerFrames(
        port,
        shared,
        this.library,
        this.events,
        this.telemetry,
        this.window.performance.timeOrigin,
        (error) => this.workerFailed(connection, error),
        () => this.displaySurface?.submitPrepared(),
      );
      this.worker = connection;
      this.library.setResourceRetirementListener((key) => this.worker?.retireResource(key));
      this.select(shared ? 'worker-shared' : 'worker-transfer');
      return true;
    } catch (error) {
      await port?.close(false);
      this.checkOpening();
      this.telemetry.failure(error instanceof RenderWorkerError ? error.stage : stage, error);
      if (error instanceof RenderWorkerError && error.integrity)
        throw new CanvasKitIntegrityError(error.message);
      if (error instanceof CanvasKitIntegrityError) throw error;
      return false;
    }
  }

  private async checkShared(
    port: RenderWorkerPort,
    workerIsolated: boolean,
  ): Promise<SharedArrayBuffer | undefined> {
    const { requested, secureContext, crossOriginIsolated } = this.telemetry;
    if (requested === 'worker-transfer') return;
    if (!secureContext || !crossOriginIsolated) {
      if (requested === 'worker-shared')
        this.telemetry.failure(
          'shared-memory',
          'The canvas document does not have secure cross-origin isolation',
        );
      return;
    }
    try {
      if (!workerIsolated) throw new Error('Render worker did not acquire cross-origin isolation');
      const SharedBuffer = sharedArrayBufferConstructor(this.window);
      const probe = new SharedBuffer(Int32Array.BYTES_PER_ELEMENT);
      const word = new Int32Array(probe);
      const buffer = new SharedBuffer(sharedBufferBytes);
      Atomics.store(word, 0, sharedProbeRequest);
      const checked = await port.request(
        { kind: 'check-shared', probe, buffer },
        'checked-shared',
        'shared-memory',
        [],
        this.lifetime.signal,
        1500,
      );
      if (!checked.shared || Atomics.load(word, 0) !== sharedProbeReply)
        throw new Error('Render worker shared memory round trip failed');
      return buffer;
    } catch (error) {
      this.telemetry.failure('shared-memory', error);
      return undefined;
    }
  }

  private select(path: WebRenderPath): void {
    // Only CanvasKit drawing on this thread needs a picture compiled here.
    this.library.setDeferredFramePictures(path === 'worker-shared' || this.vello);
    this.telemetry.path = path;
    this.canvas.dataset.urivfRenderPath = path;
    this.canvas.dataset.urivfRenderProfile = this.options.render.profile.id;
  }

  private markFrameReady(): void {
    if (!this.canvas.dataset.urivfFrameReady) this.canvas.dataset.urivfFrameReady = 'true';
  }

  private async openDirect(): Promise<void> {
    this.checkOpening();
    this.releaseWorkerReservation();
    this.library.setResourceRetirementListener(undefined);
    try {
      // Ganesh opens in this turn. Only a display that loads a runtime or a device waits.
      const opening = this.display.open(this.canvas);
      if (opening) {
        await opening;
        this.checkOpening();
      }
      this.telemetry.gpu = this.display.description;
      this.telemetry.surfaceGeneration = 1;
      this.direct = true;
      this.select('direct');
    } catch (error) {
      if (this.closed || this.lifetime.signal.aborted) throw error;
      this.telemetry.failure(this.display.stageOf?.(error) ?? this.display.failureStage, error);
      const { render } = this.options;
      if (render.vello)
        throw new WebRenderProfileError(
          render.profile.id,
          velloFailureStage(error) ?? this.display.failureStage,
          error instanceof Error ? error.message : String(error),
          render.alternatives,
          { cause: error },
        );
      const stages = this.telemetry
        .snapshot()
        .failures.map(({ stage, reason }) => stage + ' (' + reason + ')');
      throw new Error('Urivf WebGL2 initialization failed. ' + stages.join('. '), { cause: error });
    }
  }

  /** The display lost its device for good. Report it once; the view stops drawing. */
  private displayLost(reason: string): void {
    if (this.closed) return;
    this.platformViews?.invalidate(false);
    delete this.canvas.dataset.urivfFrameReady;
    const { render } = this.options;
    (this.options.onError ?? console.error)(
      new WebRenderProfileError(render.profile.id, 'surface-lost', reason, render.alternatives),
    );
  }

  private replaceCanvas(): void {
    this.checkOpening();
    const create = this.options.replaceCanvas!;
    const previous = this.canvas;
    const replacement = this.displaySurface
      ? this.displaySurface.replace(create)
      : create(previous);
    if (
      replacement === previous ||
      !replacement.isConnected ||
      replacement.ownerDocument !== previous.ownerDocument
    )
      throw new Error('Invalid Web display canvas replacement');
    this.canvas = replacement;
    this.transferred = false;
  }

  private workerFailed(worker: RenderWorkerFrames, error: RenderWorkerError): void {
    if (this.worker !== worker || this.closed) return;
    this.platformViews?.invalidate(true);
    this.worker = undefined;
    this.telemetry.failure(error.stage, error);
    // Let an in-progress submit finish publishing its synchronous acceptance.
    this.recovery = Promise.resolve()
      .then(async () => {
        await worker.close(false);
        if (this.closed || this.lifetime.signal.aborted) return;
        this.replaceCanvas();
        const restart = this.restartAvailable && error.stage === 'worker-context-loss';
        if (restart) {
          this.restartAvailable = false;
          if (await this.tryWorker()) {
            this.displaySurface?.publishGeneration();
            return;
          }
          if (this.transferred) this.replaceCanvas();
        }
        await this.openDirect();
        this.displaySurface?.publishGeneration();
      })
      .catch((failure) => {
        this.releaseWorkerReservation();
        if (!this.closed && !this.lifetime.signal.aborted)
          (this.options.onError ?? console.error)(failure);
      });
  }

  observe(listener: (event: RendererNotification) => void) {
    const direct = this.display.observe(listener),
      worker = this.events.subscribe(listener);
    return {
      dispose() {
        direct.dispose();
        worker.dispose();
      },
    };
  }

  updateMetrics(metrics: WebSurfaceMetrics): void {
    this.metrics = metrics;
    this.library.updateMetrics(metrics);
    this.display.updateMetrics(metrics);
    const worker = this.worker;
    if (!worker) return;
    const { width, height } = webBackingSize(metrics, this.options.maxRasterScale);
    if (width * height > workerBackingPixelLimit) {
      this.workerFailed(
        worker,
        new RenderWorkerError(
          'worker-budget',
          'Resized Web backing exceeds the worker memory reservation',
        ),
      );
      return;
    }
    worker.updateMetrics(metrics);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) this.platformViews?.invalidate(false);
    this.library.setVisible(visible);
    this.display.setVisible(visible);
    this.worker?.setVisible(visible);
  }

  lose(): void {
    if (this.direct) {
      this.platformViews?.invalidate(false);
      delete this.canvas.dataset.urivfFrameReady;
      this.display.lose();
    }
  }
  restore(): void {
    if (this.direct) this.display.restore();
  }
  pollCompletedFrames(): void {
    if (this.direct) this.display.pollCompletedFrames();
  }

  canBuildFrame(): boolean {
    if (this.closed || !this.visible) return false;
    return this.direct ? this.display.canBuildFrame() : (this.worker?.canBuildFrame() ?? false);
  }

  keepPendingFrame(frame: PaintFrame): boolean {
    return this.worker?.keepPendingFrame(frame) ?? false;
  }

  submit(frame: PaintFrame, lease: ResourceLease, diagnostics?: FrameDiagnostics): SubmitResult {
    if (this.closed) return { status: 'rejected', reason: 'closed' };
    const metrics = this.metrics;
    if (!metrics || !isCurrent(frame, this.owner, metrics))
      return { status: 'rejected', reason: 'stale' };
    if (!metrics.physicalWidth || !metrics.physicalHeight)
      return { status: 'rejected', reason: 'zero-size' };
    if (!this.visible) return { status: 'rejected', reason: 'busy' };
    if (frame.estimatedBytes > paintFrameLimits.bytes)
      return { status: 'rejected', reason: 'oversize' };
    const started = performance.now();
    const platformViews = this.platformViews;
    let prepared = platformViews?.prepare(frame, (range, bounds) =>
      this.library.rasterPlatformView(frame, range, bounds),
    );
    const commit =
      platformViews &&
      (() => {
        if (!this.visible || !this.metrics || !isCurrent(frame, this.owner, this.metrics)) return;
        const composed = platformViews.commit(frame.token, prepared);
        if (composed !== undefined) this.displaySurface?.setPlatformViewComposition?.(composed);
      });
    let result: SubmitResult;
    if (this.direct) {
      const { display } = this;
      if (prepared?.split && display.compositionUnsupported) {
        platformViews!.fail(frame, display.compositionUnsupported);
        prepared = undefined;
      }
      if (prepared?.split) {
        try {
          result = display.submit(frame, lease, diagnostics, prepared);
        } catch (error) {
          // A display that may have given part of the frame to the GPU keeps its lease.
          if (display.compositionFailed && !display.compositionFailed(error)) throw error;
          platformViews!.fail(
            frame,
            display.compositionFailed
              ? (error as Error).message
              : 'The foreground drawing surface could not submit the frame',
          );
          prepared = undefined;
          result = display.submit(frame, lease, diagnostics);
        }
      } else result = display.submit(frame, lease, diagnostics);
      const partial = result.status === 'accepted' ? display.takeCompositionFailure?.() : undefined;
      if (partial) platformViews!.fail(frame, partial);
      else if (result.status === 'accepted') commit?.();
    } else
      result = this.worker?.submit(frame, lease, diagnostics, prepared, commit) ?? {
        status: 'rejected',
        reason: 'busy',
      };
    this.telemetry.sample('mainSubmit', performance.now() - started);
    if (this.direct && result.status === 'accepted') {
      this.telemetry.accepted++;
      this.directTimers.set(result.submission, performance.now());
      this.telemetry.maxPending = Math.max(this.telemetry.maxPending, this.directTimers.size);
      this.telemetry.inputSubmitted(
        frame.token,
        this.window.performance.timeOrigin,
        performance.timeOrigin + performance.now(),
      );
    }
    return result;
  }

  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.lifetime.abort();
    this.options.signal?.removeEventListener('abort', this.abort);
    this.events.stop();
    this.directObservation.dispose();
    const worker = this.worker;
    this.worker = undefined;
    return (this.closing = (async () => {
      try {
        await worker?.close(true);
        await this.recovery;
      } finally {
        this.library.setResourceRetirementListener(undefined);
        this.releaseWorkerReservation();
        try {
          await this.display.dispose();
        } finally {
          await this.library.dispose();
          this.events.drain();
        }
      }
    })());
  }
}
