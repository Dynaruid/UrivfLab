// SPDX-License-Identifier: BSD-3-Clause
import { webBackingSize } from '@urivf/core/hosting/web-surface';
import { frameWireVersion } from '@urivf/core/ui/frame-wire';
import { webFrameWireVersion } from '@urivf/core/ui/web-frame-wire';
import { webGpuResourceCacheBytes } from '@urivf/skia-web/library';
import type { WebSkiaLibrary, WebSkiaSurfaceOptions } from '@urivf/skia-web/library';
import { readRetainedViewportLeft } from '../environment.ts';
import type {
  WebWorkerFailure,
  WebWorkerHost,
  WebWorkerOpening,
  WebWorkerRoute,
} from '../render-backend.ts';
import type { RenderFailureStage } from '../render-common.ts';
import { sharedArrayBufferConstructor } from '../render-shared-memory.ts';
import { CanvasKitIntegrityError } from './canvaskit-loader.ts';
import type { CanvasKitManifest } from './canvaskit-manifest.ts';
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
import { RenderWorkerFrames } from './render-worker-frames.ts';
import { RenderWorkerError, RenderWorkerPort } from './render-worker-port.ts';

// The SDK realm shares the main Wasm instance, including with its dialog views.
// Limit additional instances and reserve the main readback cache and worker copies.
let workerReserved = false;

/**
 * Draws a Ganesh view in a dedicated worker that runs its own CanvasKit. The main-thread
 * library keeps laying out text and holding resources, and mirrors them to the worker.
 */
export class GaneshWorkerRoute implements WebWorkerRoute {
  private reserved = false;
  private restartAvailable = true;
  private frames: RenderWorkerFrames | undefined;

  constructor(
    private readonly library: WebSkiaLibrary,
    private readonly host: WebWorkerHost,
    private readonly canvasKitRoot: URL,
    private readonly canvasKitManifest: CanvasKitManifest,
    private readonly surfaceOptions: WebSkiaSurfaceOptions,
  ) {}

  reserve(canvas: HTMLCanvasElement): boolean {
    const { telemetry, canvasViewport } = this.host;
    const window = canvas.ownerDocument.defaultView!;
    const viewport = canvasViewport ?? canvas;
    const memory = (window.navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const scale = window.devicePixelRatio || 1;
    const { width, height } = webBackingSize(
      {
        scale,
        physicalWidth: Math.round(viewport.clientWidth * scale),
        physicalHeight: Math.round(viewport.clientHeight * scale),
        physicalRasterOffsetX: canvasViewport
          ? Math.round((readRetainedViewportLeft(canvas.ownerDocument) ?? 0) * scale)
          : 0,
      },
      this.surfaceOptions.maxRasterScale,
    );
    if (
      workerReserved ||
      (memory !== undefined && memory < 4) ||
      width * height > workerBackingPixelLimit
    ) {
      telemetry.failure('worker-budget', 'Web worker memory reservation unavailable for this view');
      return false;
    }
    workerReserved = this.reserved = true;
    telemetry.reservedBytes =
      this.canvasKitManifest.initialMemoryBytes * 2 +
      workerBackingBytes +
      workerResourceBytes * 2 +
      sharedBufferBytes;
    return true;
  }

  release(): void {
    // A view that draws directly, or closes, no longer mirrors resources to a worker.
    this.library.setResourceRetirementListener(undefined);
    this.frames = undefined;
    if (!this.reserved) return;
    workerReserved = this.reserved = false;
    this.host.telemetry.reservedBytes = 0;
  }

  async open(canvas: HTMLCanvasElement, generation: number): Promise<WebWorkerOpening> {
    const { host, canvasKitRoot, canvasKitManifest } = this;
    const { telemetry, signal } = host;
    let stage: RenderFailureStage = 'worker-script';
    let port: RenderWorkerPort | undefined;
    let transferred = false;
    try {
      host.checkOpening();
      if (typeof canvas.transferControlToOffscreen !== 'function')
        throw new RenderWorkerError('canvas-transfer', 'Offscreen canvas transfer unavailable');
      const assets = await prepareCanvasKit(canvasKitRoot, canvasKitManifest);
      port = await RenderWorkerPort.open(
        canvas,
        host.assetsRoot,
        { owner: host.owner, generation },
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
      host.checkOpening();
      telemetry.workerIsolated = ready.isolated;
      const shared = await this.checkShared(port, ready.isolated, canvas);
      host.checkOpening();
      stage = 'canvas-transfer';
      const offscreen = canvas.transferControlToOffscreen();
      transferred = true;
      stage = 'worker-attach';
      const attached = await port.request(
        { kind: 'attach', canvas: offscreen, useShared: !!shared },
        'attached',
        stage,
        [offscreen],
        signal,
      );
      host.checkOpening();
      // The worker and main readback contexts use the same CanvasKit build.
      telemetry.reservedBytes += (attached.gpuCacheLimitBytes ?? webGpuResourceCacheBytes) * 2;
      port.post({ kind: 'visibility', visible: host.visible });
      const frames: RenderWorkerFrames = new RenderWorkerFrames(
        port,
        shared,
        (resource) => this.library.resourceSource(resource),
        host.events,
        telemetry,
        canvas.ownerDocument.defaultView!.performance.timeOrigin,
        (error) => {
          if (this.frames === frames) this.frames = undefined;
          host.failed(frames, error);
        },
        () => host.submitPrepared(),
        this.surfaceOptions.maxRasterScale,
      );
      this.frames = frames;
      this.library.setResourceRetirementListener((key) => this.frames?.retireResource(key));
      // Only CanvasKit drawing on this thread needs a picture compiled here.
      this.library.setDeferredFramePictures(!!shared);
      return { frames, path: shared ? 'worker-shared' : 'worker-transfer', transferred };
    } catch (error) {
      await port?.close(false);
      host.checkOpening();
      telemetry.failure(error instanceof RenderWorkerError ? error.stage : stage, error);
      if (error instanceof RenderWorkerError && error.integrity)
        throw new CanvasKitIntegrityError(error.message);
      if (error instanceof CanvasKitIntegrityError) throw error;
      return { transferred };
    }
  }

  restarts(failure: WebWorkerFailure): boolean {
    if (!this.restartAvailable || failure.stage !== 'worker-context-loss') return false;
    this.restartAvailable = false;
    return true;
  }

  private async checkShared(
    port: RenderWorkerPort,
    workerIsolated: boolean,
    canvas: HTMLCanvasElement,
  ): Promise<SharedArrayBuffer | undefined> {
    const { telemetry, signal } = this.host;
    const { requested, secureContext, crossOriginIsolated } = telemetry;
    if (requested === 'worker-transfer') return;
    if (!secureContext || !crossOriginIsolated) {
      if (requested === 'worker-shared')
        telemetry.failure(
          'shared-memory',
          'The canvas document does not have secure cross-origin isolation',
        );
      return;
    }
    try {
      if (!workerIsolated) throw new Error('Render worker did not acquire cross-origin isolation');
      const SharedBuffer = sharedArrayBufferConstructor(canvas.ownerDocument.defaultView!);
      const probe = new SharedBuffer(Int32Array.BYTES_PER_ELEMENT);
      const word = new Int32Array(probe);
      const buffer = new SharedBuffer(sharedBufferBytes);
      Atomics.store(word, 0, sharedProbeRequest);
      const checked = await port.request(
        { kind: 'check-shared', probe, buffer },
        'checked-shared',
        'shared-memory',
        [],
        signal,
        1500,
      );
      if (!checked.shared || Atomics.load(word, 0) !== sharedProbeReply)
        throw new Error('Render worker shared memory round trip failed');
      return buffer;
    } catch (error) {
      telemetry.failure('shared-memory', error);
      return undefined;
    }
  }
}
