// SPDX-License-Identifier: BSD-3-Clause
import { RendererEvents } from '@urivf/core/hosting/renderer-events';
import type { ResourceLease } from '@urivf/core/hosting/resources';
import type { Renderer } from '@urivf/core/hosting/runtime';
import { isCurrent, paintFrameLimits } from '@urivf/core/ui/frame';
import type { FrameDiagnostics } from '@urivf/core/ui/frame';
import type {
  PaintFrame,
  RendererNotification,
  SubmitResult,
  ViewOwner,
} from '@urivf/core/ui/types';
import type { WebSurfaceMetrics, WebSurfaceOptions } from '@urivf/core/hosting/web-surface';
import type { DirectDisplay } from './direct-display.ts';
import type { DomPlatformViews } from './platform-views.ts';
import type {
  WebRenderBackend,
  WebWorkerFailure,
  WebWorkerFrames,
  WebWorkerRoute,
} from './render-backend.ts';
import type { WebRenderPath } from './render-common.ts';
import { WebRenderProfileError } from './render-selection.ts';
import type { WebRenderChoice } from './render-selection.ts';
import { WebRenderTelemetry } from './render-telemetry.ts';

interface BrowserRenderOptions extends WebSurfaceOptions {
  /** Profile and render mode resolved for this view. */
  readonly render: WebRenderChoice;
  readonly canvasViewport?: HTMLElement;
  readonly replaceCanvas?: (previous: HTMLCanvasElement) => HTMLCanvasElement;
  readonly assetsRoot: URL;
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

/**
 * One view's renderer, whatever backend draws it. It keeps the view's lifetime, the checks
 * every frame passes before submission, platform-view composition and telemetry; the backend
 * supplies the display and, when it has one, a route that draws off the main thread.
 */
export class BrowserRenderer implements Renderer {
  readonly singleSubmissionPerTick = true;
  readonly capabilities: Renderer['capabilities'];
  private readonly telemetry: WebRenderTelemetry;
  private readonly lifetime = new AbortController();
  private readonly events: RendererEvents;
  private readonly window: Window & typeof globalThis;
  private readonly directTimers = new Map<number, number>();
  private readonly directObservation: ReturnType<DirectDisplay['observe']>;
  /** Draws on the display canvas from the main thread. */
  private readonly display: DirectDisplay;
  /** Draws off the main thread, for a backend that can and a render mode that asks. */
  private readonly route: WebWorkerRoute | undefined;
  private worker: WebWorkerFrames | undefined;
  private recovery: Promise<void> | undefined;
  private displaySurface: DisplaySurface | undefined;
  private platformViews: DomPlatformViews | undefined;
  private metrics: WebSurfaceMetrics | undefined;
  private visible = true;
  private epoch = 0;
  private transferred = false;
  private direct = false;
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly abort = () => this.lifetime.abort(this.options.signal?.reason);

  constructor(
    private readonly backend: WebRenderBackend,
    private canvas: HTMLCanvasElement,
    private readonly owner: ViewOwner,
    private readonly options: BrowserRenderOptions,
    private readonly canOpen: () => boolean,
  ) {
    this.window = canvas.ownerDocument.defaultView!;
    this.capabilities = backend.capabilities;
    this.events = new RendererEvents(owner);
    this.events.subscribe((event) => {
      if (event.kind === 'retired' && event.result === 'gpu-retired') this.markFrameReady();
    });
    const { render } = options;
    const requested = render.renderMode;
    if (!['direct', 'auto', 'worker-transfer', 'worker-shared'].includes(requested))
      throw new Error('Unknown Web render mode');
    const telemetry = (this.telemetry = new WebRenderTelemetry(
      requested,
      this.window.isSecureContext === true,
      this.window.crossOriginIsolated === true,
      backend.wasmMemory,
      {
        ...(render.requestedProfile === undefined
          ? {}
          : { requestedProfile: render.requestedProfile }),
        profile: render.profile.id,
        renderer: render.profile.identity.renderer,
        gpuBackend: render.profile.identity.gpuBackend,
        suppliedProfiles: render.suppliedProfiles,
        requestedMode: render.requestedMode,
        borrowedServices: backend.borrowedServices,
        unavailableServices: backend.unavailableServices,
      },
    ));
    this.display = backend.openDisplay({
      telemetry,
      recovered: () => {
        if (this.closed) return;
        telemetry.gpu = this.display.description;
        telemetry.surfaceGeneration++;
        this.displaySurface?.publishGeneration();
      },
      lost: (reason) => this.displayLost(reason),
    });
    // A backend without a worker route draws directly, whatever mode was asked for.
    if (requested !== 'direct' && backend.workerRoute) {
      const visible = () => this.visible;
      this.route = backend.workerRoute({
        owner,
        telemetry,
        events: this.events,
        signal: this.lifetime.signal,
        assetsRoot: options.assetsRoot,
        canvasViewport: options.canvasViewport,
        get visible() {
          return visible();
        },
        checkOpening: () => this.checkOpening(),
        submitPrepared: () => this.displaySurface?.submitPrepared(),
        failed: (frames, failure) => this.workerFailed(frames, failure),
      });
    }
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
    if (this.route) {
      if (!this.options.replaceCanvas) {
        this.telemetry.failure(
          'canvas-ownership',
          'Display canvas replacement permission is required for worker rendering',
        );
      } else if (this.route.reserve(this.canvas) && (await this.tryWorker())) {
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

  private checkOpening(): void {
    this.lifetime.signal.throwIfAborted();
    if (this.closed || !this.canOpen() || this.window.closed || !this.canvas.isConnected)
      throw new Error('Web surface opening cancelled');
  }

  /** Whether the route took the view. Its reasons not to are in telemetry by then. */
  private async tryWorker(): Promise<boolean> {
    const opening = await this.route!.open(this.canvas, ++this.epoch);
    if (opening.transferred) this.transferred = true;
    if (!opening.frames) return false;
    this.worker = opening.frames;
    this.select(opening.path!);
    return true;
  }

  private select(path: WebRenderPath): void {
    this.telemetry.path = path;
    this.canvas.dataset.urivfRenderPath = path;
    this.canvas.dataset.urivfRenderProfile = this.options.render.profile.id;
  }

  private markFrameReady(): void {
    if (!this.canvas.dataset.urivfFrameReady) this.canvas.dataset.urivfFrameReady = 'true';
  }

  private async openDirect(): Promise<void> {
    this.checkOpening();
    this.route?.release();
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
      if (this.display.profileFailureStage)
        throw new WebRenderProfileError(
          render.profile.id,
          this.display.profileFailureStage(error),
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

  private workerFailed(worker: WebWorkerFrames, error: WebWorkerFailure): void {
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
        if (this.route!.restarts(error)) {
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
        this.route?.release();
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
    this.backend.updateMetrics(metrics);
    this.display.updateMetrics(metrics);
    // Frames that outgrow what their route reserved report a failure, and the view recovers.
    this.worker?.updateMetrics(metrics);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) this.platformViews?.invalidate(false);
    this.backend.setVisible(visible);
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
      this.backend.pictures.rasterPlatformView(frame, range, bounds),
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
        this.route?.release();
        try {
          await this.display.dispose();
        } finally {
          await this.backend.dispose();
          this.events.drain();
        }
      }
    })());
  }
}
