// SPDX-License-Identifier: BSD-3-Clause
import type { Disposable } from '@urivf/core/foundation/disposable';
import { RendererEvents } from '@urivf/core/hosting/renderer-events';
import type { ResourceLease } from '@urivf/core/hosting/resources';
import { isCurrent, paintFrameLimits, resourceKey } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import type { NativeFrameResource } from '@urivf/core/ui/frame-wire';
import type {
  PaintFrame,
  RendererNotification,
  ResourceId,
  SubmitResult,
  ViewOwner,
} from '@urivf/core/ui/types';
import { retainedBackingSize, webBackingSize } from '@urivf/skia-web/library';
import type {
  WebBackingSize,
  WebResourceService,
  WebSkiaResourceSource,
  WebSurfaceMetrics,
} from '@urivf/skia-web/library';
import type {
  VelloApi,
  VelloFrameResult,
  VelloRasterNeed,
  VelloRuntime,
  VelloRuntimeManifest,
  VelloSurface,
  VelloTarget,
  VelloTextureStats,
  VelloUnsupported,
} from '@urivf/vello-web/loader';
import type { DirectDisplay } from './direct-display.ts';
import { workerResourceBytes } from './render-protocol.ts';
import type { RenderFailureStage } from './render-protocol.ts';
import { stageResources } from './render-resources.ts';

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

function unsupportedOf(error: unknown): VelloUnsupported | undefined {
  return velloFailureStage(error) === 'frame-unsupported'
    ? (error as { unsupported?: VelloUnsupported }).unsupported
    : undefined;
}

function rasterNeeds(error: unknown): readonly VelloRasterNeed[] | undefined {
  return velloFailureStage(error) === 'frame-rasters'
    ? (error as { rasters?: readonly VelloRasterNeed[] }).rasters
    : undefined;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const runtimeStages = ['manifest', 'missing-file', 'integrity', 'module'];
/** Stages after which the GPU may hold the frame, so its lease cannot return yet. */
const uncertainStages = ['frame-fence', 'panic'];
const fenceTimeoutMs = 5000;
/** A device or context lost more often than this in the window is not opened again. */
const recoveryLimit = 3;
const recoveryWindowMs = 60_000;
/**
 * Submits of one frame: the first names the paragraph rasters missing, the second draws. A
 * third covers rasters the surface let go of in between.
 */
const rasterAttempts = 3;
/** The largest paragraph raster tile; larger rasters are cut, as GPUs bound texture sizes. */
const maxRasterTile = 2048;

interface Entry extends NativeFrameResource {
  readonly kind: WebSkiaResourceSource['kind'];
  readonly resource: ResourceId;
  /** Wire bytes the surface holds for a picture; zero for other kinds. */
  readonly bytes: number;
}

/** What a Vello display reads from the CanvasKit library that holds the view's resources. */
export type VelloResourceSource = Pick<
  WebResourceService,
  | 'resourceSource'
  | 'setResourceRetirementListener'
  | 'imagePixels'
  | 'paragraphRaster'
  | 'useCpuRasterization'
>;

export interface VelloDisplayOptions {
  readonly maxRasterScale?: number;
  /** Keep a larger backing across resizes, as the Ganesh surface does in a retained WebView. */
  readonly retainedBackingPixelLimit?: number;
}

export interface VelloDisplayReport {
  failure(stage: RenderFailureStage, error: unknown): void;
  frame(result: VelloFrameResult, encodedBytes: number): void;
  /** A frame was refused for commands the renderer cannot draw yet. */
  refused(unsupported: VelloUnsupported): void;
  /** Picture bytes the surface holds, and bytes uploaded for the last frame. */
  resources(bytes: number, uploadBytes: number): void;
  /** Textures the surface holds after a frame, and paragraphs rasterized for it. */
  textures(stats: VelloTextureStats, rasterized: number): void;
  /** The surface draws again after a device or context loss; the view needs a new frame. */
  recovered(): void;
  /** The surface is gone and this display cannot bring it back. */
  lost(reason: string): void;
}

/**
 * Vello on WebGPU or WebGL2. Frames go to the module in the Web frame wire; CanvasKit keeps
 * laying out text and holding resources.
 *
 * `submit` checks a frame before anything reaches the GPU and keeps its lease only once the
 * GPU has the frame. A loss discards the frames in flight, opens a new surface on the same
 * canvas and registers resources again; completions of an earlier surface never reach the
 * view, because each surface reports only the frames it received.
 */
export class VelloDisplay implements DirectDisplay {
  readonly failureStage: RenderFailureStage;
  readonly compositionUnsupported = 'This render profile does not draw platform-view layers yet';
  description: string | undefined;
  private readonly events: RendererEvents;
  private readonly pending = new Map<number, { lease: ResourceLease; started: number }>();
  private readonly entries = new Map<string, Entry>();
  /** Entries by wire identity, for the paragraphs a frame asks to rasterize. */
  private readonly identities = new Map<number, Entry>();
  /** The last resource identity given out. Identities stay unique for the display's life. */
  private sequence = 0;
  private bytes = 0;
  private runtime: Pick<VelloRuntime, 'open'> | undefined;
  private surface: VelloSurface | undefined;
  /** Counts the surfaces opened; a loss moves on to the next. */
  private generation = 0;
  private canvas: HTMLCanvasElement | undefined;
  private metrics: WebSurfaceMetrics | undefined;
  /** The backing the last accepted frame drew into, at its raster scale. */
  private backing: (WebBackingSize & { readonly scale: number }) | undefined;
  private readonly recoveries: number[] = [];
  private reopening = false;
  private visible = true;
  private lost = false;
  private failed = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly library: VelloResourceSource,
    private readonly owner: ViewOwner,
    private readonly api: VelloApi,
    private readonly loadRuntime: () => Promise<Pick<VelloRuntime, 'open'>>,
    private readonly options: VelloDisplayOptions,
    private readonly report: VelloDisplayReport,
  ) {
    this.failureStage = api === 'webgpu' ? 'vello-webgpu' : 'vello-webgl2';
    this.events = new RendererEvents(owner);
    // Captures must not open a WebGL2 context: under WebGPU the page may have none.
    library.useCpuRasterization();
  }

  stageOf(error: unknown): RenderFailureStage {
    return runtimeStages.includes(velloFailureStage(error) ?? '')
      ? 'vello-runtime'
      : this.failureStage;
  }

  /** Surfaces this display opened, counting replacements after a loss. */
  get surfaceGeneration(): number {
    return this.generation;
  }

  async open(canvas: HTMLCanvasElement): Promise<void> {
    this.runtime = await this.loadRuntime();
    if (this.closed) throw new Error('Web surface opening cancelled');
    const surface = await this.runtime.open(canvas, this.api);
    if (this.closed) {
      surface.dispose();
      throw new Error('Web surface opening cancelled');
    }
    this.canvas = canvas;
    this.install(surface);
    this.library.setResourceRetirementListener((key) => this.retire(key));
  }

  private install(surface: VelloSurface): void {
    this.surface = surface;
    this.generation++;
    this.description = surface.description;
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
    const entry = this.entries.get(resourceKey(resource));
    if (!entry) throw new Error('Vello resource has not been registered');
    return entry;
  };

  /**
   * Gives every resource the frame names an identity and the surface every picture it draws,
   * dependencies first. Each entry is kept as soon as the surface holds it, so a failure part
   * way leaves nothing the surface does not know.
   */
  private register(frame: PaintFrame, surface: VelloSurface): number {
    if (frame.resources.every((resource) => this.entries.has(resourceKey(resource)))) return 0;
    const encoded = new Map<Entry, Uint8Array>();
    let staged = 0;
    const entries = stageResources<Entry>(
      frame.resources,
      (resource) => this.library.resourceSource(resource),
      { entries: this.entries, count: this.entries.size, sequence: this.sequence },
      (resource, source, stage, identity) => {
        if (source.kind !== 'picture')
          return { ...identity(), kind: source.kind, resource, bytes: 0 };
        source.frame.resources.forEach(stage);
        const bytes = encodeFrame(source.frame, stage, {
          format: 'web',
          allocate: (size) => {
            if (this.bytes + staged + size > workerResourceBytes)
              throw new Error('Vello picture byte budget');
            return new Uint8Array(size);
          },
        });
        staged += bytes.byteLength;
        const entry = {
          ...identity(),
          kind: 'picture' as const,
          resource,
          bytes: bytes.byteLength,
        };
        encoded.set(entry, bytes);
        return entry;
      },
    );
    let uploaded = staged;
    for (const [key, entry] of entries) {
      const bytes = encoded.get(entry);
      if (bytes) surface.registerPicture(entry.id, entry.generation, bytes);
      else if (entry.kind === 'image') {
        // Encoded assets and codec frames alike arrive decoded at their target size.
        const image = this.library.imagePixels(entry.resource);
        surface.registerImage(entry.id, entry.generation, image.width, image.height, image.pixels);
        uploaded += image.pixels.byteLength;
      }
      this.entries.set(key, entry);
      this.identities.set(entry.id, entry);
      this.sequence = entry.id;
      this.bytes += entry.bytes;
    }
    return uploaded;
  }

  /** Rasterizes the paragraphs a frame needs and gives them to the surface. */
  private rasterize(needs: readonly VelloRasterNeed[], surface: VelloSurface): number {
    const tile = Math.min(maxRasterTile, surface.maxDimension);
    for (const need of needs) {
      const entry = this.identities.get(need.id);
      if (entry?.kind !== 'paragraph')
        throw new Error('Vello asked for a raster of an unknown paragraph ' + need.id);
      const raster = this.library.paragraphRaster(entry.resource, need.scale, tile, need.phase);
      surface.registerParagraph(entry.id, {
        generation: entry.generation,
        scale: need.scale,
        phase: need.phase,
        ...raster,
      });
    }
    return needs.length;
  }

  private retire(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.identities.delete(entry.id);
    this.bytes -= entry.bytes;
    const surface = this.surface;
    if (!surface) return;
    try {
      if (entry.kind === 'picture') surface.releasePicture(entry.id);
      else if (entry.kind === 'image') surface.releaseImage(entry.id);
      else if (entry.kind === 'paragraph') surface.releaseParagraph(entry.id);
    } catch (error) {
      this.report.failure('vello-frame', error);
    }
  }

  /**
   * The backing to draw into and where the frame lands in it, or `undefined` when the view
   * needs more pixels than the GPU accepts.
   */
  private target(metrics: WebSurfaceMetrics, surface: VelloSurface): VelloTarget | undefined {
    const { scale, left, width, height } = webBackingSize(metrics, this.options.maxRasterScale);
    const max = surface.maxDimension;
    if (width > max || height > max) return;
    const wanted = { width, height };
    const limit = this.options.retainedBackingPixelLimit;
    const backing = limit
      ? retainedBackingSize(
          wanted,
          this.backing?.scale === scale ? this.backing : undefined,
          { width: max, height: max },
          limit,
        )
      : wanted;
    return {
      width: backing.width,
      height: backing.height,
      scale,
      left,
      right: width,
      bottom: height,
    };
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
    if (frame.estimatedBytes > paintFrameLimits.bytes)
      return { status: 'rejected', reason: 'oversize' };
    const target = this.target(metrics, surface);
    if (!target) {
      // The frame waits for a smaller view; the lease stays with the caller.
      this.report.failure(
        'vello-frame',
        `The view needs a ${metrics.physicalWidth}x${metrics.physicalHeight} backing; ` +
          `this GPU accepts at most ${surface.maxDimension} pixels on each side`,
      );
      return { status: 'rejected', reason: 'oversize' };
    }
    let result: VelloFrameResult | undefined,
      encodedBytes: number,
      uploadBytes: number,
      rasterized = 0;
    try {
      uploadBytes = this.register(frame, surface);
      const bytes = encodeFrame(frame, this.resolve, { format: 'web' });
      encodedBytes = bytes.byteLength;
      for (let attempt = 1; !result; attempt++)
        try {
          result = surface.submit(bytes, target);
        } catch (error) {
          const needs = rasterNeeds(error);
          if (!needs || attempt === rasterAttempts) throw error;
          rasterized += this.rasterize(needs, surface);
        }
    } catch (error) {
      return this.refuse(error);
    }
    this.backing = { width: target.width, height: target.height, scale: target.scale };
    lease.transfer();
    this.pending.set(sequence, { lease, started: performance.now() });
    this.events.accepted(sequence, frame.token);
    this.report.frame(result, encodedBytes);
    this.report.resources(this.bytes, uploadBytes);
    try {
      this.report.textures(surface.takeTextureStats(), rasterized);
    } catch (error) {
      this.report.failure('vello-frame', error);
    }
    this.schedule();
    return { status: 'accepted', submission: sequence };
  }

  /**
   * A frame the surface did not take. A loss waits for the next surface; a frame the GPU
   * may hold is `unknown`; any other failure happened before the GPU saw the frame and is
   * thrown, so the view stops instead of building the same frame again.
   */
  private refuse(error: unknown): SubmitResult {
    const stage = velloFailureStage(error);
    this.report.failure('vello-frame', error);
    const unsupported = unsupportedOf(error);
    if (unsupported) this.report.refused(unsupported);
    if (stage === 'surface-lost' || this.readLost()) {
      this.lose();
      this.recover();
      return { status: 'rejected', reason: 'busy' };
    }
    this.failed = true;
    if (stage !== undefined && uncertainStages.includes(stage))
      return { status: 'unknown', reason: `${this.failureStage}: ${message(error)}` };
    throw new Error(`${this.failureStage} cannot draw this frame: ${message(error)}`, {
      cause: error,
    });
  }

  /** Notices a lost device or context that no canvas event announced. */
  private readLost(): boolean {
    if (this.lost) return true;
    let reason: string | undefined;
    try {
      reason = this.surface?.lost();
    } catch (error) {
      reason = message(error);
    }
    return reason !== undefined;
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
      this.clearTimer();
      this.report.failure('vello-frame', error);
      return;
    }
    if (this.readLost()) {
      // Frames of a lost device were discarded, whatever their completions say.
      this.lose();
      this.recover();
      return;
    }
    for (const sequence of done) {
      // The surface reports each frame once; one it did not receive is not ours to retire.
      const pending = this.pending.get(sequence);
      if (!pending) continue;
      this.pending.delete(sequence);
      try {
        pending.lease.returnBy('renderer');
      } finally {
        this.events.retired(sequence, 'gpu-retired');
      }
    }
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
    // Resources live in the surface. Its replacement starts empty and receives them again.
    this.entries.clear();
    this.identities.clear();
    this.bytes = 0;
    this.backing = undefined;
  }

  /** The canvas announced a restored WebGL2 context. */
  restore(): void {
    if (this.api === 'webgl2') this.reopen();
  }

  /** Nothing announces a new WebGPU device, so the display asks for one itself. */
  private recover(): void {
    if (this.api === 'webgpu') this.reopen();
  }

  private reopen(): void {
    const { canvas, runtime } = this;
    if (this.closed || !this.lost || this.reopening || !canvas || !runtime) return;
    const previous = this.surface;
    this.surface = undefined;
    try {
      previous?.dispose();
    } catch (error) {
      this.report.failure('vello-frame', error);
    }
    const now = performance.now();
    while (this.recoveries.length && now - this.recoveries[0]! > recoveryWindowMs)
      this.recoveries.shift();
    if (this.recoveries.length >= recoveryLimit) {
      this.report.lost(
        `The GPU surface was lost ${recoveryLimit + 1} times within ` +
          `${recoveryWindowMs / 1000} seconds; it is not opened again`,
      );
      return;
    }
    this.recoveries.push(now);
    const generation = this.generation;
    this.reopening = true;
    void runtime.open(canvas, this.api).then(
      (surface) => {
        this.reopening = false;
        // A display closed while the surface opened never draws with it.
        if (this.closed || generation !== this.generation) return surface.dispose();
        this.install(surface);
        this.lost = false;
        this.failed = false;
        this.report.recovered();
      },
      (error: unknown) => {
        this.reopening = false;
        if (this.closed) return;
        this.report.failure(this.stageOf(error), error);
        this.report.lost(message(error));
      },
    );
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
    const surface = this.surface;
    this.surface = undefined;
    try {
      // Let WebGL2 finish reading the frames in flight before their leases return.
      if (!this.lost) surface?.finish();
    } catch (error) {
      this.report.failure('vello-frame', error);
    }
    try {
      this.releasePending('drained');
    } finally {
      this.entries.clear();
      this.identities.clear();
      this.bytes = 0;
      this.events.drain();
      surface?.dispose();
    }
  }
}
