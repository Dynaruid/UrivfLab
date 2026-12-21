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
  VelloApi,
  VelloEffectProgram,
  VelloFrameResult,
  VelloRasterNeed,
  VelloRuntime,
  VelloSurface,
  VelloTarget,
  VelloTextureStats,
  VelloUnsupported,
} from '@urivf/vello-web/loader';
import type { DirectDisplay, DisplayComposition } from '../direct-display.ts';
import type { RenderFailureStage } from '../render-common.ts';
import { stageResources } from '../render-resources.ts';
import type { VelloSupply } from '../render-selection.ts';
import type { VelloCaptureTarget, VelloImageSource } from './resources.ts';

/**
 * Starts the Vello module, or returns the one already started. The loader keeps one module per
 * page, so preparing graphics at startup and opening a view later share it.
 */
export async function loadVelloRuntime(supply: VelloSupply): Promise<VelloRuntime> {
  // Only a view on a Vello profile reaches this module, so no other view fetches the loader.
  const { loadVello } = await import('@urivf/vello-web/loader');
  return loadVello(supply.root, supply.manifest);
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

/** One report for a frame drawn on several surfaces. */
function combined(results: readonly VelloFrameResult[]): VelloFrameResult {
  const [first, ...rest] = results;
  if (!rest.length) return first!;
  const effects = { ...first!.effects } as Record<keyof VelloFrameResult['effects'], number>;
  let { drawn, paragraphs, passes } = first!;
  for (const result of rest) {
    drawn += result.drawn;
    paragraphs += result.paragraphs;
    passes += result.passes;
    for (const key of Object.keys(effects) as (keyof typeof effects)[])
      effects[key] += result.effects[key];
  }
  return { sequence: first!.sequence, drawn, paragraphs, passes, effects };
}
const runtimeStages = ['wasm-simd', 'manifest', 'missing-file', 'integrity', 'module'];
/** Stages after which the GPU may hold the frame, so its lease cannot return yet. */
const uncertainStages = ['panic'];
/** A frame the GPU reports no completion of for this long has failed. */
const completionTimeoutMs = 5000;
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
/** Wire bytes of the pictures one display keeps on its surface. */
const pictureBytes = 96 * 1024 * 1024;

/** Names the effect program a frame uses by its encoded form. */
type EffectProgramResolver = (gpu: string) => number;

/** A platform-view foreground canvas and the surface that draws its part of each frame. */
interface Foreground {
  readonly canvas: HTMLCanvasElement;
  surface: VelloSurface | undefined;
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
  readonly kind: VelloResourceKind;
  readonly resource: ResourceId;
  /** Wire bytes the surface holds for a picture; zero for other kinds. */
  readonly bytes: number;
}

/** What a frame can name. Only images, paragraphs and pictures reach the surface. */
export type VelloResourceKind = 'image' | 'font' | 'paragraph' | 'picture';

/** A paragraph drawn into CPU pixels, cut into tiles a GPU texture can hold. */
export interface VelloParagraphRaster {
  /** The paragraph-local point raster pixel (0, 0) shows. */
  readonly left: number;
  readonly top: number;
  /** The whole raster's pixels, and the square tiles of the grid it is cut into. */
  readonly width: number;
  readonly height: number;
  readonly tile: number;
  readonly tiles: readonly {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[];
  /** Premultiplied sRGB RGBA rows of each tile in turn. */
  readonly pixels: Uint8Array;
}

/**
 * The part of a long paragraph to rasterize: grid cells as `[column, row]`, or else the cells
 * a paragraph-local rectangle touches.
 */
export interface VelloParagraphRasterRegion {
  readonly visible?: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly cells?: readonly (readonly [number, number])[];
}

/**
 * Where a Vello display reads what its frames name, one supplier per kind. Each belongs to
 * the service that holds that kind, so a service can change hands without the others.
 */
export interface VelloResourceSuppliers {
  /** The kind of a resource the view holds. Throws for one it does not hold. */
  kindOf(resource: ResourceId): VelloResourceKind;
  readonly pictures: {
    /** The frame recorded for a picture. */
    frame(resource: ResourceId): PaintFrame;
  };
  readonly images: {
    /**
     * What a surface registers an image from: pixels of the view's store, decoded at the
     * size the image draws at, or the recording of a capture.
     */
    source(resource: ResourceId): VelloImageSource;
    /** The display draws and reads the view's captures while it is open. */
    setCaptureTarget(target: VelloCaptureTarget | undefined): void;
  };
  readonly paragraphs: {
    /**
     * A paragraph at `scale` pixels per unit and `phase` pixels right of the raster's grid,
     * in tiles of at most `maxTile` pixels on a side.
     */
    raster(
      resource: ResourceId,
      scale: number,
      maxTile: number,
      phase: number,
      region: VelloParagraphRasterRegion,
    ): VelloParagraphRaster;
  };
  /** Called with the key of each resource the view lets go of. */
  setRetirementListener(listener: ((key: string) => void) | undefined): void;
}

/** What staging reads about one resource: its kind, the frame of a picture, an image's source. */
type Staged =
  | { readonly kind: 'picture'; readonly frame: PaintFrame }
  | { readonly kind: 'image'; readonly image: VelloImageSource }
  | { readonly kind: Exclude<VelloResourceKind, 'picture' | 'image'> };

export interface VelloDisplayOptions {
  readonly maxRasterScale?: number;
  /** Keep a larger backing across resizes, as the Ganesh surface does in a retained WebView. */
  readonly retainedBackingPixelLimit?: number;
}

export interface VelloDisplayReport {
  failure(stage: RenderFailureStage, error: unknown): void;
  frame(
    result: VelloFrameResult,
    encodedBytes: number,
    timing: { encode: number; stage: number; present: number },
  ): void;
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
 * Vello on WebGPU or WebGL2, through wgpu either way. Frames go to the module in the Web frame
 * wire; the suppliers give the pictures, images and paragraph rasters the frames name.
 *
 * `submit` checks a frame before anything reaches the GPU and keeps its lease only once the
 * GPU has the frame. The lease returns when every surface that drew the frame reports it
 * complete, which is the one thing that tells on either API. A loss discards the frames in
 * flight, opens a new surface of the same API on the same canvas and registers resources
 * again; completions of an earlier surface never reach the view, because each surface reports
 * only the frames it received.
 */
export class VelloDisplay implements DirectDisplay {
  readonly failureStage: RenderFailureStage;
  description: string | undefined;
  private readonly events: RendererEvents;
  /** Frames the GPU holds, and the surfaces that have not finished each yet. */
  private readonly pending = new Map<
    number,
    { lease: ResourceLease; started: number; waiting: Set<VelloSurface> }
  >();
  /** Rejects each capture read the GPU has not answered yet. */
  private readonly reads = new Map<(error: unknown) => void, { error: unknown } | undefined>();
  /** Platform-view foregrounds by canvas, each with a surface of its own. */
  private readonly foregrounds = new Map<HTMLCanvasElement, Foreground>();
  /** Surfaces of foregrounds let go, kept until the GPU is done with the frames they drew. */
  private readonly retiring = new Set<VelloSurface>();
  /** Why the last accepted frame did not reach every platform-view layer. */
  private compositionFailure: string | undefined;
  private readonly entries = new Map<string, Entry>();
  /** Entries by wire identity, for the paragraphs a frame asks to rasterize. */
  private readonly identities = new Map<number, Entry>();
  /** The last resource identity given out. Identities stay unique for the display's life. */
  private sequence = 0;
  private bytes = 0;
  /** Effect programs by their encoded form; identities stay for the display's life. */
  private readonly programIds = new Map<string, number>();
  /** Programs the current surface holds. */
  private readonly registeredPrograms = new Set<number>();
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
    private readonly suppliers: VelloResourceSuppliers,
    private readonly owner: ViewOwner,
    private readonly api: VelloApi,
    private readonly loadRuntime: () => Promise<Pick<VelloRuntime, 'open'>>,
    private readonly options: VelloDisplayOptions,
    private readonly report: VelloDisplayReport,
  ) {
    this.failureStage = api === 'webgpu' ? 'vello-webgpu' : 'vello-webgl2';
    this.events = new RendererEvents(owner);
  }

  /** The stage a profile error names when this display could not open. */
  profileFailureStage(error: unknown): string {
    return velloFailureStage(error) ?? this.failureStage;
  }

  private readonly staged = (resource: ResourceId): Staged => {
    const kind = this.suppliers.kindOf(resource);
    if (kind === 'picture') return { kind, frame: this.suppliers.pictures.frame(resource) };
    if (kind === 'image') return { kind, image: this.suppliers.images.source(resource) };
    return { kind };
  };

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
    this.suppliers.setRetirementListener((key) => this.retire(key));
    this.suppliers.images.setCaptureTarget(this.captures);
  }

  /** The surface a capture may draw on now. */
  private drawable(): VelloSurface | undefined {
    return this.closed || this.lost || this.failed ? undefined : this.surface;
  }

  /** Whether `error` is a device or context loss, which the next surface recovers from. */
  private lostBy(error: unknown): boolean {
    if (velloFailureStage(error) !== 'surface-lost' && !this.readLost()) return false;
    this.lose();
    this.recover();
    return true;
  }

  /**
   * Captures draw on the display's own surface, like any image a frame names: the surface
   * keeps the texture under the capture's identity, and only a read copies pixels back.
   */
  private readonly captures: VelloCaptureTarget = {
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
  };

  /** No surface answers the capture reads in flight any more. */
  private failReads(reason: string): void {
    for (const fail of this.reads.keys()) fail(new Error(reason));
  }

  private install(surface: VelloSurface): void {
    this.registeredPrograms.clear();
    for (const [id, program] of builtinEffectPrograms) {
      surface.registerProgram(id, JSON.parse(program) as VelloEffectProgram);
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
    if (!surface) throw new Error('Vello effect program without a surface');
    return this.program(gpu, surface, this.registeredPrograms);
  };

  private program(gpu: string, surface: VelloSurface, registered: Set<number>): number {
    let id = this.programIds.get(gpu);
    if (id === undefined) {
      id = firstAppEffectProgram + this.programIds.size;
      this.programIds.set(gpu, id);
    }
    if (!registered.has(id)) {
      surface.registerProgram(id, JSON.parse(gpu) as VelloEffectProgram);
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
      opening.failure = 'The Vello runtime is not loaded';
      return opening;
    }
    void runtime.open(canvas, this.api).then(
      (surface) => {
        // A foreground released or lost while it opened never draws with it.
        if (this.closed || this.foregrounds.get(canvas) !== opening) return surface.dispose();
        for (const [id, program] of builtinEffectPrograms) {
          surface.registerProgram(id, JSON.parse(program) as VelloEffectProgram);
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

  private disposeSurface(surface: VelloSurface): void {
    try {
      surface.dispose();
    } catch (error) {
      this.report.failure('vello-frame', error);
    }
  }

  /** Disposes a retiring surface, done or not: no frame waits for it any longer. */
  private abandon(surface: VelloSurface): void {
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
          });
          this.renderCapture(surface, entry, bytes, image);
          uploaded += bytes.byteLength;
        }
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
   * Draws the recording of a capture into the texture of image `entry`, with the paragraph
   * rasters it asks for.
   */
  private renderCapture(
    surface: VelloSurface,
    entry: Entry,
    bytes: Uint8Array,
    image: { readonly width: number; readonly height: number },
  ): void {
    for (let attempt = 1; ; attempt++)
      try {
        surface.renderImage(entry.id, entry.generation, bytes, image.width, image.height);
        return;
      } catch (error) {
        const needs = rasterNeeds(error);
        if (!needs || attempt === rasterAttempts) throw error;
        this.rasterize(needs, surface);
      }
  }

  /**
   * Gives every resource named an identity and the surface every picture and image it draws,
   * dependencies first. Each entry is kept as soon as the surface holds it, so a failure part
   * way leaves nothing the surface does not know.
   */
  private register(resources: readonly ResourceId[], surface: VelloSurface): number {
    if (resources.every((resource) => this.entries.has(resourceKey(resource)))) return 0;
    const encoded = new Map<Entry, Uint8Array>(),
      images = new Map<Entry, VelloImageSource>();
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
            });
          }
          const entry = { ...identity(), kind: 'image' as const, resource, bytes: 0 };
          images.set(entry, source.image);
          if (recording) encoded.set(entry, recording);
          return entry;
        }
        if (source.kind !== 'picture')
          return { ...identity(), kind: source.kind, resource, bytes: 0 };
        source.frame.resources.forEach(stage);
        const bytes = encodeFrame(source.frame, stage, {
          format: 'web',
          programs: this.programs,
          allocate: (size) => {
            if (this.bytes + staged + size > pictureBytes)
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
      const bytes = encoded.get(entry),
        image = images.get(entry);
      if (image?.kind === 'stored') {
        // Encoded assets and codec frames alike were decoded at their target size.
        surface.registerStoredImage(entry.id, entry.generation, image.resources, image.stored);
        uploaded += image.bytes;
      } else if (image) {
        // What the recording draws is committed by now, so its paragraphs can be rasterized.
        this.renderCapture(surface, entry, bytes!, image);
        uploaded += bytes!.byteLength;
      } else if (bytes) surface.registerPicture(entry.id, entry.generation, bytes);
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
      // A long paragraph draws only the tiles the frame shows; later frames add others.
      const raster = this.suppliers.paragraphs.raster(
        entry.resource,
        need.scale,
        tile,
        need.phase,
        {
          visible: need.visible,
          cells: need.cells,
        },
      );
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
    const surfaces = [this.surface];
    for (const foreground of this.foregrounds.values()) {
      // Paragraph rasters arrive as frames ask, so any surface may hold one.
      if (foreground.held.delete(entry.id) || entry.kind === 'paragraph')
        surfaces.push(foreground.surface);
    }
    for (const surface of surfaces) {
      if (!surface) continue;
      try {
        if (entry.kind === 'picture') surface.releasePicture(entry.id);
        else if (entry.kind === 'image') surface.releaseImage(entry.id);
        else if (entry.kind === 'paragraph') surface.releaseParagraph(entry.id);
      } catch (error) {
        this.report.failure('vello-frame', error);
      }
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
    // A rejected stage invalidates the entire split frame, including any plan left
    // on a surface we have not reached yet. Keep their last presented contents.
    const discard = () => {
      for (const each of [surface, ...layers.map(({ foreground }) => foreground.surface!)]) {
        try {
          each.discard();
        } catch (error) {
          // A trapped module must not mask the original failure or skip the other surfaces.
          this.report.failure('vello-frame', error);
        }
      }
    };
    const timing = { encode: 0, stage: 0, present: 0 };
    let result: VelloFrameResult, encodedBytes: number, uploadBytes: number;
    let rasterized = 0;
    try {
      uploadBytes = this.register(frame.resources, surface);
      const bytes = this.encodePart(frame, composition?.background, this.programs, timing);
      encodedBytes = bytes.byteLength;
      [result, rasterized] = this.stage(surface, bytes, target, timing);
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
        const [part, count] = this.stage(layer, bytes, target, timing);
        results.push(part);
        rasterized += count;
      } catch (error) {
        discard();
        // A stage failure is a frame failure. CompositionError would retry the
        // frame without its platform views and overwrite the previous background.
        return this.refuse(error);
      }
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
        this.report.failure('vello-frame', error);
        this.dropForeground(foreground);
      }
    }
    timing.present = performance.now() - presenting;
    this.backing = { width: target.width, height: target.height, scale: target.scale };
    lease.transfer();
    this.pending.set(sequence, { lease, started: performance.now(), waiting });
    this.events.accepted(sequence, frame.token);
    this.report.frame(combined(results), encodedBytes, timing);
    this.report.resources(this.bytes, uploadBytes);
    try {
      this.report.textures(surface.takeTextureStats(), rasterized);
    } catch (error) {
      this.report.failure('vello-frame', error);
    }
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
    const bytes = encodeFrame(part, this.resolve, { format: 'web', programs });
    timing.encode += performance.now() - start;
    return bytes;
  }

  /** Stages a frame, rasterizing the paragraphs it asks for. Returns how many it rasterized. */
  private stage(
    surface: VelloSurface,
    bytes: Uint8Array,
    target: VelloTarget,
    timing: { stage: number },
  ): [VelloFrameResult, number] {
    let rasterized = 0;
    for (let attempt = 1; ; attempt++)
      try {
        // Sum all Rust scene attempts, excluding time spent rasterizing missing text.
        const start = performance.now();
        try {
          return [surface.stage(bytes, target), rasterized];
        } finally {
          timing.stage += performance.now() - start;
        }
      } catch (error) {
        const needs = rasterNeeds(error);
        if (!needs || attempt === rasterAttempts) throw error;
        rasterized += this.rasterize(needs, surface);
      }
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
    if (this.closed || this.lost || this.failed || !surface) return;
    if (!this.pending.size && !this.reads.size) return;
    const surfaces = [surface];
    for (const { surface: layer } of this.foregrounds.values()) if (layer) surfaces.push(layer);
    const done: [VelloSurface, readonly number[]][] = [];
    for (const each of [...this.retiring])
      try {
        // A retiring surface that is lost has no completions to give; its frames are let go.
        if (each.lost() !== undefined) this.abandon(each);
        else done.push([each, each.poll()]);
      } catch (error) {
        this.report.failure('vello-frame', error);
        this.abandon(each);
      }
    try {
      for (const each of surfaces) {
        done.push([each, each.poll()]);
        const fault = each.takeFault();
        if (fault !== undefined) this.report.failure('vello-frame', fault);
      }
    } catch (error) {
      this.failed = true;
      this.clearTimer();
      this.failReads('The display stopped before the capture was read');
      this.report.failure('vello-frame', error);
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
    const now = performance.now();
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
    this.identities.clear();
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
      this.report.failure('vello-frame', error);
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
      this.identities.clear();
      this.bytes = 0;
      this.events.drain();
      for (const foreground of [...this.foregrounds.values()]) this.disposeForeground(foreground);
      for (const retiring of [...this.retiring]) this.abandon(retiring);
      surface?.dispose();
    }
  }
}
