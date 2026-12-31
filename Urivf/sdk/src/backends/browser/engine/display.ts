// SPDX-License-Identifier: BSD-3-Clause
import type { Disposable } from '@urivf/core/foundation/disposable';
import { RendererEvents } from '@urivf/core/hosting/renderer-events';
import type { ResourceLease } from '@urivf/core/hosting/resources';
import { isCurrent, paintFrameLimits, resourceKey } from '@urivf/core/ui/frame';
import {
  builtinEffectPrograms,
  firstAppEffectProgram,
} from '@urivf/core/internal/ui/builtin-effects';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import type { NativeFrameResource } from '@urivf/core/ui/frame-wire';
import type { PlatformViewDrawRange } from '@urivf/core/hosting/platform-views';
import { platformViewDrawCommands } from '@urivf/core/ui/platform-view-scene';
import type {
  PaintFrame,
  RendererNotification,
  ResourceId,
  SubmitResult,
  ViewOwner,
} from '@urivf/core/ui/types';
import { retainedBackingSize, webBackingSize } from '@urivf/core/hosting/web-surface';
import type { WebBackingSize, WebSurfaceMetrics } from '@urivf/core/hosting/web-surface';
import type {
  EngineApi,
  EngineEffectProgram,
  EngineFrameResult,
  EnginePipelineCounts,
  EngineRuntime,
  EngineSurface,
  EngineTarget,
  EngineTextureStats,
  EngineUnsupported,
} from '@urivf/core/hosting/engine-module';
import type { DirectDisplay, DisplayComposition } from '../direct-display.ts';
import type { RenderFailureStage } from '../render-common.ts';
import { stageResources } from '../render-resources.ts';
import type { WebEngine } from './engine.ts';
import type { EngineCaptureTarget, EngineImageSource } from './resources.ts';
import type { EngineParagraphSource } from './text.ts';

/** The errors of each renderer's loader and module. */
const engineErrors = ['PalettevError', 'GraphiteError'];

/** The loader's failure stage, when `error` came from a renderer's loader or its module. */
export function engineFailureStage(error: unknown): string | undefined {
  const stage = (error as { name?: unknown; stage?: unknown } | null)?.stage;
  return error instanceof Error && engineErrors.includes(error.name) && typeof stage === 'string'
    ? stage
    : undefined;
}

function unsupportedOf(error: unknown): EngineUnsupported | undefined {
  return engineFailureStage(error) === 'frame-unsupported'
    ? (error as { unsupported?: EngineUnsupported }).unsupported
    : undefined;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One report for a frame drawn on several surfaces. */
function combined(results: readonly EngineFrameResult[]): EngineFrameResult {
  const [first, ...rest] = results;
  if (!rest.length) return first!;
  const effects = { ...first!.effects } as Record<keyof EngineFrameResult['effects'], number>;
  let { drawn, paragraphs, glyphs, passes } = first!;
  for (const result of rest) {
    drawn += result.drawn;
    paragraphs += result.paragraphs;
    glyphs =
      glyphs === undefined || result.glyphs === undefined ? undefined : glyphs + result.glyphs;
    passes += result.passes;
    for (const key of Object.keys(effects) as (keyof typeof effects)[])
      effects[key] += result.effects[key];
  }
  return { sequence: first!.sequence, drawn, paragraphs, glyphs, passes, effects };
}
const runtimeStages = ['manifest', 'missing-file', 'integrity', 'module'];
/** Stages after which the GPU may hold the frame, so its lease cannot return yet. */
const uncertainStages = ['panic'];
/** A frame the GPU reports no completion of for this long has failed. */
const completionTimeoutMs = 5000;
/** Frames the GPU holds at once before the display stops taking more. */
const framesInFlight = 2;
/** The display intervals a view's frames are told apart by: 240 Hz to 30 Hz. */
const shortestIntervalMs = 1000 / 240;
const longestIntervalMs = 1000 / 30;
/** A device or context lost more often than this in the window is not opened again. */
const recoveryLimit = 3;
const recoveryWindowMs = 60_000;
/** Wire bytes of the pictures one display keeps on its surface. */
const pictureBytes = 96 * 1024 * 1024;

/** Names the effect program a frame uses by its encoded form. */
type EffectProgramResolver = (gpu: string) => number;

/** A platform-view foreground canvas and the surface that draws its part of each frame. */
interface Foreground {
  readonly canvas: HTMLCanvasElement;
  surface: EngineSurface | undefined;
  /** Why the surface could not open; frames that need it are drawn whole instead. */
  failure: string | undefined;
  /** Identities of the entries the surface holds. */
  readonly held: Set<number>;
  /** Programs the surface holds. */
  readonly programs: Set<number>;
}

/** An error that only drawing the frame in platform-view parts met; the whole frame may draw. */
class CompositionError extends Error {}

interface Entry extends NativeFrameResource {
  readonly kind: EngineResourceKind;
  readonly resource: ResourceId;
  /** Wire bytes the surface holds for a picture; zero for other kinds. */
  readonly bytes: number;
}

/** What a frame can name. Only images, paragraphs and pictures reach the surface. */
export type EngineResourceKind = 'image' | 'font' | 'paragraph' | 'picture';

/**
 * Where a display reads what its frames name, one supplier per kind. Each belongs to
 * the service that holds that kind, so a service can change hands without the others.
 */
export interface EngineResourceSuppliers {
  /** The kind of a resource the view holds. Throws for one it does not hold. */
  kindOf(resource: ResourceId): EngineResourceKind;
  readonly pictures: {
    /** The frame recorded for a picture. */
    frame(resource: ResourceId): PaintFrame;
  };
  readonly images: {
    /**
     * What a surface registers an image from: pixels of the view's store, decoded at the
     * size the image draws at, or the recording of a capture.
     */
    source(resource: ResourceId): EngineImageSource;
    /** The display draws and reads the view's captures while it is open. */
    setCaptureTarget(target: EngineCaptureTarget | undefined): void;
  };
  readonly paragraphs: {
    /**
     * What a surface registers a paragraph from: the layout the view's store holds. The
     * surface takes it by identity, so no glyph is copied through JavaScript.
     */
    source(resource: ResourceId): EngineParagraphSource;
  };
  /** Called with the key of each resource the view lets go of. */
  setRetirementListener(listener: ((key: string) => void) | undefined): void;
}

/**
 * What staging reads about one resource: its kind, the frame of a picture, and where an image
 * or a paragraph comes from.
 */
type Staged =
  | { readonly kind: 'picture'; readonly frame: PaintFrame }
  | { readonly kind: 'image'; readonly image: EngineImageSource }
  | { readonly kind: 'paragraph'; readonly paragraph: EngineParagraphSource }
  | { readonly kind: 'font' };

export interface EngineDisplayOptions {
  readonly maxRasterScale?: number;
  /** Keep a larger backing across resizes, as the Ganesh surface does in a retained WebView. */
  readonly retainedBackingPixelLimit?: number;
  /** Milliseconds as `performance.now` gives them, which a test moves by itself. */
  readonly now?: () => number;
}

export interface EngineDisplayReport {
  failure(stage: RenderFailureStage, error: unknown): void;
  frame(
    result: EngineFrameResult,
    encodedBytes: number,
    timing: { encode: number; stage: number; present: number },
  ): void;
  /** A frame was refused for commands the renderer cannot draw yet. */
  refused(unsupported: EngineUnsupported): void;
  /** Picture bytes the surface holds, and bytes uploaded for the last frame. */
  resources(bytes: number, uploadBytes: number): void;
  /** Textures the surface holds after a frame. */
  textures(stats: EngineTextureStats): void;
  /** What the page asked of the pipelines compiled ahead, where a surface compiles any. */
  pipelines(counts: EnginePipelineCounts): void;
  /** The surface draws again after a device or context loss; the view needs a new frame. */
  recovered(): void;
  /** The surface is gone and this display cannot bring it back. */
  lost(reason: string): void;
}

/**
 * A renderer's module on WebGPU or WebGL2, through wgpu either way. Frames go to the module in the
 * Web frame wire; the suppliers give the pictures, images and paragraph layouts the frames name.
 *
 * `submit` checks a frame before anything reaches the GPU and keeps its lease only once the
 * GPU has the frame. The lease returns when every surface that drew the frame reports it
 * complete, which is the one thing that tells on either API. Two frames wait for that at once;
 * where the renderer says the report comes late, a third is taken while the oldest is younger
 * than two display intervals, and a GPU that is behind gets no more than two. A loss discards the frames in
 * flight, opens a new surface of the same API on the same canvas and registers resources
 * again; completions of an earlier surface never reach the view, because each surface reports
 * only the frames it received.
 */
export class EngineDisplay implements DirectDisplay {
  readonly failureStage: RenderFailureStage;
  description: string | undefined;
  private readonly events: RendererEvents;
  /** Frames the GPU holds, and the surfaces that have not finished each yet. */
  private readonly pending = new Map<
    number,
    { lease: ResourceLease; started: number; waiting: Set<EngineSurface> }
  >();
  /** Rejects each capture read the GPU has not answered yet. */
  private readonly reads = new Map<(error: unknown) => void, { error: unknown } | undefined>();
  /** Platform-view foregrounds by canvas, each with a surface of its own. */
  private readonly foregrounds = new Map<HTMLCanvasElement, Foreground>();
  /** Surfaces of foregrounds let go, kept until the GPU is done with the frames they drew. */
  private readonly retiring = new Set<EngineSurface>();
  /** The frame that was staged last and waits for pipelines still being compiled. */
  private held: number | undefined;
  /** Why the last accepted frame did not reach every platform-view layer. */
  private compositionFailure: string | undefined;
  private readonly entries = new Map<string, Entry>();
  /** The last resource identity given out. Identities stay unique for the display's life. */
  private sequence = 0;
  private bytes = 0;
  /** Effect programs by their encoded form; identities stay for the display's life. */
  private readonly programIds = new Map<string, number>();
  /** Programs the current surface holds. */
  private readonly registeredPrograms = new Set<number>();
  private runtime: Pick<EngineRuntime, 'open'> | undefined;
  private surface: EngineSurface | undefined;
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
  private readonly now: () => number;
  /** When the frame clock last asked for completions, and the times between the last of those. */
  private asked: number | undefined;
  private readonly gaps: number[] = [];
  /** The display's interval as those times tell it, 60 Hz until they do. */
  private interval = 1000 / 60;

  constructor(
    private readonly engine: Omit<WebEngine, 'textInks'>,
    private readonly suppliers: EngineResourceSuppliers,
    private readonly owner: ViewOwner,
    private readonly api: EngineApi,
    private readonly loadRuntime: () => Promise<Pick<EngineRuntime, 'open'>>,
    private readonly options: EngineDisplayOptions,
    private readonly report: EngineDisplayReport,
  ) {
    const stage = engine.stages.surface[api];
    if (!stage) throw new Error(`${engine.name} does not draw with ${api}`);
    this.failureStage = stage;
    this.now = options.now ?? (() => performance.now());
    this.events = new RendererEvents(
      owner,
      framesInFlight + (engine.lateCompletion?.includes(api) ? 1 : 0),
    );
  }

  /** The stage a profile error names when this display could not open. */
  profileFailureStage(error: unknown): string {
    return engineFailureStage(error) ?? this.failureStage;
  }

  private readonly staged = (resource: ResourceId): Staged => {
    const kind = this.suppliers.kindOf(resource);
    if (kind === 'picture') return { kind, frame: this.suppliers.pictures.frame(resource) };
    if (kind === 'image') return { kind, image: this.suppliers.images.source(resource) };
    if (kind === 'paragraph')
      return { kind, paragraph: this.suppliers.paragraphs.source(resource) };
    return { kind };
  };

  stageOf(error: unknown): RenderFailureStage {
    return runtimeStages.includes(engineFailureStage(error) ?? '')
      ? this.engine.stages.runtime
      : this.failureStage;
  }

  /** Surfaces this display opened, counting replacements after a loss. */
  get surfaceGeneration(): number {
    return this.generation;
  }

  async open(canvas: HTMLCanvasElement): Promise<void> {
    this.runtime = await this.loadRuntime();
    if (this.closed) throw new Error('Web surface opening cancelled');
    const surface = await this.runtime.open(canvas, this.api, this.owner);
    if (this.closed) {
      surface.dispose();
      throw new Error('Web surface opening cancelled');
    }
    this.canvas = canvas;
    this.install(surface);
    this.suppliers.setRetirementListener((key) => this.retire(key));
    this.suppliers.images.setCaptureTarget(this.captures);
  }

  /** The surface a capture may draw on now. */
  private drawable(): EngineSurface | undefined {
    return this.closed || this.lost || this.failed ? undefined : this.surface;
  }

  /** Whether `error` is a device or context loss, which the next surface recovers from. */
  private lostBy(error: unknown): boolean {
    if (engineFailureStage(error) !== 'surface-lost' && !this.readLost()) return false;
    this.lose();
    this.recover();
    return true;
  }

  /**
   * Captures draw on the display's own surface, like any image a frame names: the surface
   * keeps the texture under the capture's identity, and only a read copies pixels back.
   */
  private readonly captures: EngineCaptureTarget = {
    draw: (resource) => {
      const surface = this.drawable();
      if (!surface) return;
      try {
        this.register([resource], surface);
      } catch (error) {
        // The surface that follows a loss draws the capture when a frame shows it.
        if (!this.lostBy(error)) throw error;
      }
    },
    read: (resource) => {
      const surface = this.drawable();
      if (!surface)
        return Promise.reject(
          new Error(`${this.failureStage} has no surface to read the capture from`),
        );
      let read: Promise<Uint8Array>;
      try {
        this.register([resource], surface);
        read = surface.readImage(this.resolve(resource).id);
      } catch (error) {
        this.lostBy(error);
        return Promise.reject(error);
      }
      return new Promise((resolve, reject) => {
        const fail = (error: unknown) => {
          if (this.reads.delete(fail)) reject(error);
        };
        this.reads.set(fail, undefined);
        read.then(
          (pixels) => {
            if (this.reads.delete(fail)) resolve(pixels);
          },
          (error: unknown) => {
            // A pending map can reject before the browser reports device loss. Settle
            // failures on the next scheduled poll, after checking the owning surface.
            if (this.reads.has(fail)) this.reads.set(fail, { error });
          },
        );
        // WebGL2 answers a read from a later poll.
        this.schedule();
      });
    },
    drawNow: (frame, range, { x, y, width, height }) => {
      const surface = this.drawable();
      if (!surface)
        throw new Error(`${this.failureStage} has no surface to draw a native foreground on`);
      const { scale } = frame.token.metrics;
      try {
        this.register(frame.resources, surface);
        const bytes = this.encodePart(frame, range, this.programs, { encode: 0 });
        return surface.drawNow(bytes, { x, y, width, height, scale });
      } catch (error) {
        // The host keeps the foreground it can draw from shapes, and the frame goes on.
        this.lostBy(error);
        throw error;
      }
    },
  };

  /** No surface answers the capture reads in flight any more. */
  private failReads(reason: string): void {
    for (const fail of this.reads.keys()) fail(new Error(reason));
  }

  private install(surface: EngineSurface): void {
    this.registeredPrograms.clear();
    for (const [id, program] of builtinEffectPrograms) {
      surface.registerProgram(id, JSON.parse(program) as EngineEffectProgram, program);
      this.registeredPrograms.add(id);
    }
    this.surface = surface;
    this.generation++;
    this.description = surface.description;
  }

  /**
   * The identity frames name an effect program by. The surface receives the program the first
   * time a frame names it, so frames carry only its inputs.
   */
  private readonly programs = (gpu: string): number => {
    const surface = this.surface;
    if (!surface) throw new Error(`${this.engine.name} effect program without a surface`);
    return this.program(gpu, surface, this.registeredPrograms);
  };

  private program(gpu: string, surface: EngineSurface, registered: Set<number>): number {
    let id = this.programIds.get(gpu);
    if (id === undefined) {
      id = firstAppEffectProgram + this.programIds.size;
      this.programIds.set(gpu, id);
    }
    if (!registered.has(id)) {
      surface.registerProgram(id, JSON.parse(gpu) as EngineEffectProgram, gpu);
      registered.add(id);
    }
    return id;
  }

  /** The program resolver of a foreground's surface. */
  private programsOn(foreground: Foreground): EffectProgramResolver {
    return (gpu) => this.program(gpu, foreground.surface!, foreground.programs);
  }

  /**
   * The foreground drawing on `canvas`. Its surface opens on first use; until it has, frames
   * that need it wait.
   */
  private foreground(canvas: HTMLCanvasElement): Foreground {
    let foreground = this.foregrounds.get(canvas);
    if (foreground) return foreground;
    const opening: Foreground = {
      canvas,
      surface: undefined,
      failure: undefined,
      held: new Set(),
      programs: new Set(),
    };
    this.foregrounds.set(canvas, (foreground = opening));
    const runtime = this.runtime;
    if (!runtime) {
      opening.failure = `The ${this.engine.name} runtime is not loaded`;
      return opening;
    }
    void runtime.open(canvas, this.api, this.owner).then(
      (surface) => {
        // A foreground released or lost while it opened never draws with it.
        if (this.closed || this.foregrounds.get(canvas) !== opening) return surface.dispose();
        for (const [id, program] of builtinEffectPrograms) {
          surface.registerProgram(id, JSON.parse(program) as EngineEffectProgram, program);
          opening.programs.add(id);
        }
        opening.surface = surface;
      },
      (error: unknown) => {
        opening.failure = message(error);
        this.report.failure(this.stageOf(error), error);
      },
    );
    return opening;
  }

  /**
   * Lets a foreground go. Its surface stays until the GPU reports the frames it drew complete,
   * so their leases return no sooner than for a surface still in use.
   */
  private dropForeground(foreground: Foreground): void {
    if (this.foregrounds.get(foreground.canvas) === foreground)
      this.foregrounds.delete(foreground.canvas);
    const surface = foreground.surface;
    foreground.surface = undefined;
    if (!surface) return;
    for (const pending of this.pending.values())
      if (pending.waiting.has(surface)) {
        this.retiring.add(surface);
        this.schedule();
        return;
      }
    this.disposeSurface(surface);
  }

  private disposeSurface(surface: EngineSurface): void {
    try {
      surface.dispose();
    } catch (error) {
      this.report.failure(this.engine.stages.frame, error);
    }
  }

  /** Disposes a retiring surface, done or not: no frame waits for it any longer. */
  private abandon(surface: EngineSurface): void {
    this.retiring.delete(surface);
    for (const pending of this.pending.values()) pending.waiting.delete(surface);
    this.disposeSurface(surface);
  }

  /**
   * Gives a foreground's surface every resource a frame names that it does not hold yet,
   * pictures after what they draw. The display's own surface registered them first.
   */
  private registerOn(foreground: Foreground, resources: readonly ResourceId[]): number {
    const surface = foreground.surface!;
    let uploaded = 0;
    const visit = (resource: ResourceId): void => {
      const entry = this.resolve(resource);
      if (foreground.held.has(entry.id)) return;
      if (entry.kind === 'picture') {
        const frame = this.suppliers.pictures.frame(resource);
        frame.resources.forEach(visit);
        const bytes = encodeFrame(frame, this.resolve, {
          format: 'web',
          programs: this.programsOn(foreground),
          sksl: this.engine.sksl,
        });
        surface.registerPicture(entry.id, entry.generation, bytes);
        uploaded += bytes.byteLength;
      } else if (entry.kind === 'image') {
        const image = this.suppliers.images.source(entry.resource);
        if (image.kind === 'stored') {
          surface.registerStoredImage(entry.id, entry.generation, image.resources, image.stored);
          uploaded += image.bytes;
        } else {
          // Each surface has its own device, so a capture is drawn again from its recording.
          image.frame.resources.forEach(visit);
          const bytes = encodeFrame(image.frame, this.resolve, {
            format: 'web',
            programs: this.programsOn(foreground),
            sksl: this.engine.sksl,
          });
          surface.renderImage(entry.id, entry.generation, bytes, image.width, image.height);
          uploaded += bytes.byteLength;
        }
      } else if (entry.kind === 'paragraph') {
        // The layout stays in the view's store; this surface draws its glyphs itself.
        const { resources, stored } = this.suppliers.paragraphs.source(entry.resource);
        surface.registerStoredParagraph(entry.id, entry.generation, resources, stored);
      }
      foreground.held.add(entry.id);
    };
    resources.forEach(visit);
    return uploaded;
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
    // Also while the pipelines a frame waits for are compiled: the page builds its widgets
    // beside that, and `submit` holds the frame back.
    return this.draws() && this.hasRoom();
  }

  private draws(): boolean {
    return !!this.surface && !this.closed && !this.lost && !this.failed && this.visible;
  }

  /** Whether the GPU may be given another frame beside the ones it holds. */
  private hasRoom(): boolean {
    if (this.pending.size < framesInFlight) return true;
    if (this.pending.size >= this.events.capacity) return false;
    // A frame this young has likely left the GPU already: only the report of it is late.
    const [oldest] = this.pending.values();
    return this.now() - oldest!.started < 2 * this.interval;
  }

  private readonly resolve = (resource: ResourceId): Entry => {
    const entry = this.entries.get(resourceKey(resource));
    if (!entry) throw new Error(`${this.engine.name} resource has not been registered`);
    return entry;
  };

  /**
   * Gives every resource named an identity and the surface every picture, image and paragraph
   * it draws, dependencies first. Each entry is kept as soon as the surface holds it, so a failure part
   * way leaves nothing the surface does not know.
   */
  private register(resources: readonly ResourceId[], surface: EngineSurface): number {
    if (resources.every((resource) => this.entries.has(resourceKey(resource)))) return 0;
    const encoded = new Map<Entry, Uint8Array>(),
      images = new Map<Entry, EngineImageSource>(),
      paragraphs = new Map<Entry, EngineParagraphSource>();
    let staged = 0;
    const entries = stageResources<Entry, Staged>(
      resources,
      this.staged,
      { entries: this.entries, count: this.entries.size, sequence: this.sequence },
      (resource, source, stage, identity) => {
        if (source.kind === 'image') {
          // A capture draws a recording, whose resources the surface needs first.
          let recording: Uint8Array | undefined;
          if (source.image.kind === 'capture') {
            source.image.frame.resources.forEach(stage);
            recording = encodeFrame(source.image.frame, stage, {
              format: 'web',
              programs: this.programs,
              sksl: this.engine.sksl,
            });
          }
          const entry = { ...identity(), kind: 'image' as const, resource, bytes: 0 };
          images.set(entry, source.image);
          if (recording) encoded.set(entry, recording);
          return entry;
        }
        if (source.kind === 'paragraph') {
          const entry = { ...identity(), kind: 'paragraph' as const, resource, bytes: 0 };
          paragraphs.set(entry, source.paragraph);
          return entry;
        }
        if (source.kind !== 'picture')
          return { ...identity(), kind: source.kind, resource, bytes: 0 };
        source.frame.resources.forEach(stage);
        const bytes = encodeFrame(source.frame, stage, {
          format: 'web',
          programs: this.programs,
          sksl: this.engine.sksl,
          allocate: (size) => {
            if (this.bytes + staged + size > pictureBytes)
              throw new Error(`${this.engine.name} picture byte budget`);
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
      const bytes = encoded.get(entry),
        image = images.get(entry),
        paragraph = paragraphs.get(entry);
      if (paragraph)
        // The surface takes the layout from the store and keeps it until it is released.
        surface.registerStoredParagraph(
          entry.id,
          entry.generation,
          paragraph.resources,
          paragraph.stored,
        );
      else if (image?.kind === 'stored') {
        // Encoded assets and codec frames alike were decoded at their target size.
        surface.registerStoredImage(entry.id, entry.generation, image.resources, image.stored);
        uploaded += image.bytes;
      } else if (image) {
        // What the recording draws is committed by now.
        surface.renderImage(entry.id, entry.generation, bytes!, image.width, image.height);
        uploaded += bytes!.byteLength;
      } else if (bytes) surface.registerPicture(entry.id, entry.generation, bytes);
      this.entries.set(key, entry);
      this.sequence = entry.id;
      this.bytes += entry.bytes;
    }
    return uploaded;
  }

  private retire(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
    const surfaces = [this.surface];
    for (const foreground of this.foregrounds.values())
      if (foreground.held.delete(entry.id)) surfaces.push(foreground.surface);
    for (const surface of surfaces) {
      if (!surface) continue;
      try {
        if (entry.kind === 'picture') surface.releasePicture(entry.id);
        else if (entry.kind === 'image') surface.releaseImage(entry.id);
        else if (entry.kind === 'paragraph') surface.releaseParagraph(entry.id);
      } catch (error) {
        this.report.failure(this.engine.stages.frame, error);
      }
    }
  }

  /**
   * The backing to draw into and where the frame lands in it, or `undefined` when the view
   * needs more pixels than the GPU accepts.
   */
  private target(metrics: WebSurfaceMetrics, surface: EngineSurface): EngineTarget | undefined {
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

  submit(
    frame: PaintFrame,
    lease: ResourceLease,
    _diagnostics?: unknown,
    composition?: DisplayComposition,
  ): SubmitResult {
    if (this.closed) return { status: 'rejected', reason: 'closed' };
    const metrics = this.metrics;
    if (!metrics || !isCurrent(frame, this.owner, metrics))
      return { status: 'rejected', reason: 'stale' };
    if (!metrics.physicalWidth || !metrics.physicalHeight)
      return { status: 'rejected', reason: 'zero-size' };
    const surface = this.surface,
      sequence = frame.token.sequence;
    // A frame that was built while there was room is taken, however long building it took.
    const full = this.pending.size >= this.events.capacity;
    if (!surface || !this.draws() || full || this.pending.has(sequence))
      return { status: 'rejected', reason: 'busy' };
    if (frame.estimatedBytes > paintFrameLimits.bytes)
      return { status: 'rejected', reason: 'oversize' };
    const target = this.target(metrics, surface);
    if (!target) {
      // The frame waits for a smaller view; the lease stays with the caller.
      this.report.failure(
        this.engine.stages.frame,
        `The view needs a ${metrics.physicalWidth}x${metrics.physicalHeight} backing; ` +
          `this GPU accepts at most ${surface.maxDimension} pixels on each side`,
      );
      return { status: 'rejected', reason: 'oversize' };
    }
    const layers = (composition?.layers ?? []).map(({ canvas, range }) => ({
      foreground: this.foreground(canvas as HTMLCanvasElement),
      range,
    }));
    for (const { foreground } of layers)
      if (foreground.failure)
        throw new CompositionError(
          'A platform-view foreground surface could not open: ' + foreground.failure,
        );
    // Nothing is staged yet; the frame waits for the surfaces still opening.
    if (layers.some(({ foreground }) => !foreground.surface))
      return { status: 'rejected', reason: 'busy' };
    const surfaces = [surface, ...layers.map(({ foreground }) => foreground.surface!)];
    // Each surface is asked, so that each starts what it waits for.
    const compiling = () => surfaces.map((each) => each.compiling?.()).some(Boolean);
    // This frame was staged before, and its pipelines are not done yet.
    if (this.held === sequence && compiling()) return { status: 'rejected', reason: 'busy' };
    // A rejected stage invalidates the entire split frame, including any plan left
    // on a surface we have not reached yet. Keep their last presented contents.
    const discard = () => {
      for (const each of surfaces) {
        try {
          each.discard();
        } catch (error) {
          // A trapped module must not mask the original failure or skip the other surfaces.
          this.report.failure(this.engine.stages.frame, error);
        }
      }
    };
    const timing = { encode: 0, stage: 0, present: 0 };
    let result: EngineFrameResult, encodedBytes: number, uploadBytes: number;
    try {
      uploadBytes = this.register(frame.resources, surface);
      const bytes = this.encodePart(frame, composition?.background, this.programs, timing);
      encodedBytes = bytes.byteLength;
      result = this.stage(surface, bytes, target, timing);
    } catch (error) {
      discard();
      return this.refuse(error);
    }
    const results = [result];
    for (const { foreground, range } of layers) {
      const layer = foreground.surface!;
      try {
        uploadBytes += this.registerOn(foreground, frame.resources);
        const bytes = this.encodePart(frame, range, this.programsOn(foreground), timing);
        encodedBytes += bytes.byteLength;
        results.push(this.stage(layer, bytes, target, timing));
      } catch (error) {
        discard();
        // A stage failure is a frame failure. CompositionError would retry the
        // frame without its platform views and overwrite the previous background.
        return this.refuse(error);
      }
    }
    // Every surface knows by now which effects its part of the frame runs. Where a pipeline of
    // the frame is still being compiled the GPU would compile it again where the frame is, and
    // show nothing until then. So the frame is held: it comes again on the next tick, and is
    // staged again when its pipelines are done. A newer frame that takes its place is staged
    // once as well, since the pipelines of its effects start to compile with that.
    if (compiling()) {
      discard();
      this.held = sequence;
      return { status: 'rejected', reason: 'busy' };
    }
    const presenting = performance.now();
    // The display's own surface draws first: when it fails, no surface has the frame.
    try {
      surface.present();
    } catch (error) {
      discard();
      return this.refuse(error);
    }
    const waiting = new Set([surface]);
    for (const { foreground } of layers) {
      const layer = foreground.surface!;
      try {
        layer.present();
        waiting.add(layer);
      } catch (error) {
        // Other surfaces hold the frame now: it is accepted, and the platform views fail so
        // the next frames draw whole.
        this.compositionFailure ??=
          'A platform-view foreground could not draw the frame: ' + message(error);
        this.report.failure(this.engine.stages.frame, error);
        this.dropForeground(foreground);
      }
    }
    timing.present = performance.now() - presenting;
    this.backing = { width: target.width, height: target.height, scale: target.scale };
    lease.transfer();
    this.pending.set(sequence, { lease, started: this.now(), waiting });
    this.events.accepted(sequence, frame.token);
    this.report.frame(combined(results), encodedBytes, timing);
    this.report.resources(this.bytes, uploadBytes);
    try {
      this.report.textures(surface.takeTextureStats());
    } catch (error) {
      this.report.failure(this.engine.stages.frame, error);
    }
    const counts = surface.pipelineCounts?.();
    if (counts) this.report.pipelines(counts);
    this.schedule();
    return { status: 'accepted', submission: sequence };
  }

  /** Whether `submit` threw because only drawing in platform-view parts failed. */
  compositionFailed(error: unknown): boolean {
    return error instanceof CompositionError;
  }

  /** Why the last accepted frame did not reach every platform-view layer, once. */
  takeCompositionFailure(): string | undefined {
    const failure = this.compositionFailure;
    this.compositionFailure = undefined;
    return failure;
  }

  /** The Web frame of `range` of the frame, or the whole frame. */
  private encodePart(
    frame: PaintFrame,
    range: PlatformViewDrawRange | undefined,
    programs: EffectProgramResolver,
    timing: { encode: number },
  ): Uint8Array {
    const start = performance.now();
    const part = range
      ? { ...frame, commands: platformViewDrawCommands(frame.commands, range) }
      : frame;
    const bytes = encodeFrame(part, this.resolve, {
      format: 'web',
      programs,
      sksl: this.engine.sksl,
    });
    timing.encode += performance.now() - start;
    return bytes;
  }

  /**
   * Stages a frame once. Every paragraph it names is on the surface already, so nothing is
   * asked for and staged again.
   */
  private stage(
    surface: EngineSurface,
    bytes: Uint8Array,
    target: EngineTarget,
    timing: { stage: number },
  ): EngineFrameResult {
    const start = performance.now();
    try {
      return surface.stage(bytes, target);
    } finally {
      timing.stage += performance.now() - start;
    }
  }

  /**
   * A frame the surface did not take. A loss waits for the next surface; a frame the GPU
   * may hold is `unknown`; any other failure happened before the GPU saw the frame and is
   * thrown, so the view stops instead of building the same frame again.
   */
  private refuse(error: unknown): SubmitResult {
    const stage = engineFailureStage(error);
    this.report.failure(this.engine.stages.frame, error);
    const unsupported = unsupportedOf(error);
    if (unsupported) this.report.refused(unsupported);
    if (stage === 'surface-lost' || this.readLost()) {
      this.lose();
      this.recover();
      return { status: 'rejected', reason: 'busy' };
    }
    this.failed = true;
    this.failReads('The display stopped before the capture was read');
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
      // A lost foreground loses the frames it drew too; the display starts over.
      for (const { surface } of this.foregrounds.values()) reason ??= surface?.lost();
    } catch (error) {
      reason = message(error);
    }
    return reason !== undefined;
  }

  private schedule(): void {
    if (this.timer !== undefined || this.closed || !(this.pending.size || this.reads.size)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.poll();
    }, 5);
  }

  private clearTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The frame clock asks before each frame, which also tells how often the display shows one. */
  pollCompletedFrames(): void {
    const now = this.now();
    if (this.asked !== undefined && now - this.asked < 4 * longestIntervalMs) {
      // The middle one of the last few: a callback that came late shortens the next.
      if (this.gaps.push(now - this.asked) > 9) this.gaps.shift();
      const middle = [...this.gaps].sort((a, b) => a - b)[this.gaps.length >> 1]!;
      this.interval = Math.min(longestIntervalMs, Math.max(shortestIntervalMs, middle));
    }
    this.asked = now;
    this.poll();
  }

  private poll(): void {
    const surface = this.surface;
    if (this.closed || this.lost || this.failed || !surface) return;
    if (!this.pending.size && !this.reads.size) return;
    const surfaces = [surface];
    for (const { surface: layer } of this.foregrounds.values()) if (layer) surfaces.push(layer);
    const done: [EngineSurface, readonly number[]][] = [];
    for (const each of [...this.retiring])
      try {
        // A retiring surface that is lost has no completions to give; its frames are let go.
        if (each.lost() !== undefined) this.abandon(each);
        else done.push([each, each.poll()]);
      } catch (error) {
        this.report.failure(this.engine.stages.frame, error);
        this.abandon(each);
      }
    try {
      for (const each of surfaces) {
        done.push([each, each.poll()]);
        const fault = each.takeFault();
        if (fault !== undefined) this.report.failure(this.engine.stages.frame, fault);
      }
    } catch (error) {
      this.failed = true;
      this.clearTimer();
      this.failReads('The display stopped before the capture was read');
      this.report.failure(this.engine.stages.frame, error);
      return;
    }
    if (this.readLost()) {
      // Frames of a lost device were discarded, whatever their completions say.
      this.lose();
      this.recover();
      return;
    }
    for (const [fail, failure] of this.reads) {
      if (failure) fail(failure.error);
    }
    // The surface reports each frame once; one it did not receive is not ours to retire.
    for (const [each, sequences] of done)
      for (const sequence of sequences) this.pending.get(sequence)?.waiting.delete(each);
    for (const each of [...this.retiring]) {
      let waited = false;
      for (const pending of this.pending.values()) waited ||= pending.waiting.has(each);
      if (!waited) this.abandon(each);
    }
    for (const [sequence, pending] of this.pending) {
      // A frame retires once every surface that drew it is done with it.
      if (pending.waiting.size) continue;
      this.pending.delete(sequence);
      try {
        pending.lease.returnBy('renderer');
      } finally {
        this.events.retired(sequence, 'gpu-retired');
      }
    }
    const now = this.now();
    for (const [sequence, pending] of this.pending)
      if (now - pending.started > completionTimeoutMs) {
        this.failed = true;
        this.events.failed(sequence, 'GPU completion timeout; lease retained until owned drain');
      }
    if (this.failed) {
      this.clearTimer();
      this.failReads('The display stopped before the capture was read');
    } else this.schedule();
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
    // The textures went with the device; a capture is drawn again by the next surface.
    this.failReads('The GPU surface was lost before the capture was read');
    // Their surfaces open again when a frame needs them.
    for (const foreground of [...this.foregrounds.values()]) this.disposeForeground(foreground);
    for (const surface of [...this.retiring]) this.abandon(surface);
    // Resources live in the surface. Its replacement starts empty and receives them again.
    this.entries.clear();
    this.bytes = 0;
    this.backing = undefined;
  }

  /**
   * The canvas announced a restored WebGL2 context. The new surface opens with WebGL2 again:
   * a loss never moves a view to the other API.
   */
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
      this.report.failure(this.engine.stages.frame, error);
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
    void runtime.open(canvas, this.api, this.owner).then(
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

  /** A platform-view foreground canvas is gone; its surface goes once its frames are done. */
  releaseCanvas(canvas: HTMLCanvasElement): void {
    const foreground = this.foregrounds.get(canvas);
    if (foreground) this.dropForeground(foreground);
  }

  /** Disposes a foreground's surface without waiting: its frames were let go. */
  private disposeForeground(foreground: Foreground): void {
    this.foregrounds.delete(foreground.canvas);
    const surface = foreground.surface;
    foreground.surface = undefined;
    try {
      surface?.dispose();
    } catch (error) {
      this.report.failure(this.engine.stages.frame, error);
    }
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.suppliers.setRetirementListener(undefined);
    this.suppliers.images.setCaptureTarget(undefined);
    this.failReads('The view closed before the capture was read');
    this.clearTimer();
    this.events.stop();
    const surface = this.surface;
    this.surface = undefined;
    // Nothing waits for the frames in flight. The GPU keeps what they read until it has
    // drawn them: the surface holds its own copies of every resource, so the leases return.
    try {
      this.releasePending('drained');
    } finally {
      this.entries.clear();
      this.bytes = 0;
      this.events.drain();
      for (const foreground of [...this.foregrounds.values()]) this.disposeForeground(foreground);
      for (const retiring of [...this.retiring]) this.abandon(retiring);
      surface?.dispose();
    }
  }
}
