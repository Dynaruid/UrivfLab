// SPDX-License-Identifier: BSD-3-Clause
import type { Disposable } from '@urivf/core/foundation/disposable';
import { RendererEvents } from '@urivf/core/hosting/renderer-events';
import type { ResourceLease } from '@urivf/core/hosting/resources';
import { isCurrent, resourceKey } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import type {
  PaintFrame,
  RendererNotification,
  ResourceId,
  SubmitResult,
  ViewOwner,
} from '@urivf/core/ui/types';
import { webBackingSize } from '@urivf/skia-web/library';
import type { WebSkiaLibrary, WebSurfaceMetrics } from '@urivf/skia-web/library';
import type {
  VelloApi,
  VelloFrameResult,
  VelloRuntime,
  VelloRuntimeManifest,
  VelloSurface,
} from '@urivf/vello-web/loader';
import type { DirectDisplay } from './direct-display.ts';
import type { RenderFailureStage } from './render-protocol.ts';

/** Where a build serves the Vello runtime and the manifest that pins its files. */
export interface VelloSupply {
  readonly root: URL;
  readonly manifest: VelloRuntimeManifest;
}

/**
 * Starts the Vello module, or returns the one already started. The loader keeps one module per
 * page, so preparing graphics at startup and opening a view later share it.
 */
export async function loadVelloRuntime(supply: VelloSupply): Promise<VelloRuntime> {
  // Apps that supply no Vello profile never fetch the loader.
  const { loadVello } = await import('@urivf/vello-web/loader');
  return loadVello(supply.root, supply.manifest);
}

const manifests = new Map<string, Promise<VelloRuntimeManifest>>();

/** Fetch the manifest a build serves next to its Vello runtime. Callers share one request. */
export function readVelloManifest(root: URL): Promise<VelloRuntimeManifest> {
  const url = new URL('manifest.json', root).href;
  let manifest = manifests.get(url);
  if (!manifest) {
    manifest = fetch(url, { redirect: 'error' }).then((response) => {
      if (!response.ok) throw new Error('Vello runtime manifest: HTTP ' + response.status);
      return response.json() as Promise<VelloRuntimeManifest>;
    });
    manifests.set(url, manifest);
    // A later view may try again, for example after the network returns.
    void manifest.catch(() => manifests.delete(url));
  }
  return manifest;
}

/** The loader's failure stage, when `error` came from the Vello loader or its module. */
export function velloFailureStage(error: unknown): string | undefined {
  const stage = (error as { name?: unknown; stage?: unknown } | null)?.stage;
  return error instanceof Error && error.name === 'VelloError' && typeof stage === 'string'
    ? stage
    : undefined;
}

const runtimeStages = ['manifest', 'missing-file', 'integrity', 'module'];
const fenceTimeoutMs = 5000;

interface Entry {
  readonly id: number;
  readonly generation: number;
  /** The surface holds this picture's commands. */
  picture: boolean;
}

export interface VelloDisplayReport {
  failure(stage: RenderFailureStage, error: unknown): void;
  frame(result: VelloFrameResult, encodedBytes: number): void;
  /** The surface draws again after a context loss; the view needs a new frame. */
  recovered(): void;
  /** The surface is gone and this display cannot bring it back. */
  lost(reason: string): void;
}

/**
 * Vello on WebGPU or WebGL2. Frames go to the module in the Web frame wire; CanvasKit keeps
 * laying out text and holding resources.
 */
export class VelloDisplay implements DirectDisplay {
  readonly failureStage: RenderFailureStage;
  readonly compositionUnsupported = 'This render profile does not draw platform-view layers yet';
  description: string | undefined;
  private readonly events: RendererEvents;
  private readonly pending = new Map<number, { lease: ResourceLease; started: number }>();
  private readonly resources = new Map<string, Entry>();
  private resourceSequence = 0;
  private runtime: VelloRuntime | undefined;
  private surface: VelloSurface | undefined;
  private canvas: HTMLCanvasElement | undefined;
  private metrics: WebSurfaceMetrics | undefined;
  private visible = true;
  private lost = false;
  private failed = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly library: WebSkiaLibrary,
    private readonly owner: ViewOwner,
    private readonly api: VelloApi,
    private readonly supply: VelloSupply,
    private readonly maxRasterScale: number | undefined,
    private readonly report: VelloDisplayReport,
  ) {
    this.failureStage = api === 'webgpu' ? 'vello-webgpu' : 'vello-webgl2';
    this.events = new RendererEvents(owner);
  }

  stageOf(error: unknown): RenderFailureStage {
    return runtimeStages.includes(velloFailureStage(error) ?? '')
      ? 'vello-runtime'
      : this.failureStage;
  }

  async open(canvas: HTMLCanvasElement): Promise<void> {
    this.runtime = await loadVelloRuntime(this.supply);
    if (this.closed) throw new Error('Web surface opening cancelled');
    const surface = await this.runtime.open(canvas, this.api);
    if (this.closed) {
      surface.dispose();
      throw new Error('Web surface opening cancelled');
    }
    this.surface = surface;
    this.canvas = canvas;
    this.description = surface.description;
    this.library.setResourceRetirementListener((key) => this.retire(key));
  }

  observe(listener: (event: RendererNotification) => void): Disposable {
    return this.events.subscribe(listener);
  }

  updateMetrics(metrics: WebSurfaceMetrics): void {
    this.metrics = metrics;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
  }

  canBuildFrame(): boolean {
    return (
      !!this.surface &&
      !this.closed &&
      !this.lost &&
      !this.failed &&
      this.visible &&
      this.pending.size < this.events.capacity
    );
  }

  private readonly resolve = (resource: ResourceId): Entry => {
    const key = resourceKey(resource);
    let entry = this.resources.get(key);
    if (!entry) {
      if (this.resourceSequence >= 0xffffffff) throw new Error('Vello resource identity budget');
      entry = { id: ++this.resourceSequence, generation: resource.generation, picture: false };
      this.resources.set(key, entry);
    }
    return entry;
  };

  /** Give the surface every picture the frame draws, dependencies first. */
  private register(frame: PaintFrame, surface: VelloSurface, depth = 0): void {
    if (depth > 32) throw new Error('Vello picture nesting budget');
    for (const command of frame.commands) {
      if (command.op !== 'drawPicture') continue;
      const entry = this.resolve(command.resource);
      if (entry.picture) continue;
      const source = this.library.resourceSource(command.resource);
      if (source.kind !== 'picture') throw new Error('Vello picture has no recorded commands');
      this.register(source.frame, surface, depth + 1);
      surface.registerPicture(
        entry.id,
        entry.generation,
        encodeFrame(source.frame, this.resolve, { format: 'web' }),
      );
      entry.picture = true;
    }
  }

  private retire(key: string): void {
    const entry = this.resources.get(key);
    if (!entry) return;
    this.resources.delete(key);
    if (!entry.picture || !this.surface) return;
    try {
      this.surface.releasePicture(entry.id);
    } catch (error) {
      this.report.failure('vello-frame', error);
    }
  }

  submit(frame: PaintFrame, lease: ResourceLease): SubmitResult {
    if (this.closed) return { status: 'rejected', reason: 'closed' };
    const metrics = this.metrics;
    if (!metrics || !isCurrent(frame, this.owner, metrics))
      return { status: 'rejected', reason: 'stale' };
    if (!metrics.physicalWidth || !metrics.physicalHeight)
      return { status: 'rejected', reason: 'zero-size' };
    const surface = this.surface,
      sequence = frame.token.sequence;
    if (!surface || !this.canBuildFrame() || this.pending.has(sequence))
      return { status: 'rejected', reason: 'busy' };
    let result: VelloFrameResult, encodedBytes: number;
    try {
      this.register(frame, surface);
      const bytes = encodeFrame(frame, this.resolve, { format: 'web' });
      encodedBytes = bytes.byteLength;
      result = surface.submit(bytes, webBackingSize(metrics, this.maxRasterScale));
    } catch (error) {
      this.report.failure('vello-frame', error);
      if (this.readLost()) return { status: 'rejected', reason: 'busy' };
      throw error;
    }
    lease.transfer();
    this.pending.set(sequence, { lease, started: performance.now() });
    this.events.accepted(sequence, frame.token);
    this.report.frame(result, encodedBytes);
    this.schedule();
    return { status: 'accepted', submission: sequence };
  }

  /** Notices a lost device or context that no canvas event announced. */
  private readLost(): boolean {
    if (this.lost) return true;
    let reason: string | undefined;
    try {
      reason = this.surface?.lost();
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    if (reason === undefined) return false;
    this.lose();
    // WebGL2 announces a restored context on the canvas. Nothing brings a WebGPU device back.
    if (this.api === 'webgpu') this.report.lost(reason);
    return true;
  }

  private schedule(): void {
    if (this.timer !== undefined || this.closed || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pollCompletedFrames();
    }, 5);
  }

  private clearTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  pollCompletedFrames(): void {
    const surface = this.surface;
    if (this.closed || this.lost || this.failed || !surface || !this.pending.size) return;
    let done: readonly number[];
    try {
      done = surface.poll();
      const fault = surface.takeFault();
      if (fault !== undefined) this.report.failure('vello-frame', fault);
    } catch (error) {
      this.failed = true;
      this.report.failure('vello-frame', error);
      return;
    }
    for (const sequence of done) {
      const pending = this.pending.get(sequence);
      if (!pending) continue;
      this.pending.delete(sequence);
      try {
        pending.lease.returnBy('renderer');
      } finally {
        this.events.retired(sequence, 'gpu-retired');
      }
    }
    if (this.readLost()) return;
    const now = performance.now();
    for (const [sequence, pending] of this.pending)
      if (now - pending.started > fenceTimeoutMs) {
        this.failed = true;
        this.events.failed(sequence, 'GPU completion timeout; lease retained until owned drain');
      }
    if (this.failed) this.clearTimer();
    else this.schedule();
  }

  private releasePending(result: 'discarded' | 'drained'): void {
    for (const [sequence, pending] of this.pending) {
      this.pending.delete(sequence);
      try {
        pending.lease.returnBy('renderer');
      } finally {
        this.events.retired(sequence, result);
      }
    }
  }

  lose(): void {
    if (this.closed || this.lost) return;
    this.lost = true;
    this.clearTimer();
    this.releasePending('discarded');
    // Pictures live in the surface. Its replacement starts empty and receives them again.
    this.resources.clear();
  }

  restore(): void {
    const { canvas, runtime } = this;
    if (this.closed || !this.lost || this.api !== 'webgl2' || !canvas || !runtime) return;
    const previous = this.surface;
    this.surface = undefined;
    void (async () => {
      try {
        previous?.dispose();
        const surface = await runtime.open(canvas, this.api);
        if (this.closed) return surface.dispose();
        this.surface = surface;
        this.lost = false;
        this.failed = false;
        this.report.recovered();
      } catch (error) {
        this.report.failure(this.stageOf(error), error);
        if (!this.closed) this.report.lost(error instanceof Error ? error.message : String(error));
      }
    })();
  }

  parkCanvas(): boolean {
    return false;
  }
  releaseCanvas(): void {}

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    this.events.stop();
    try {
      this.releasePending('drained');
    } finally {
      const surface = this.surface;
      this.surface = undefined;
      this.resources.clear();
      this.events.drain();
      surface?.dispose();
    }
  }
}
