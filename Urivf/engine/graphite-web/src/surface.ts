// SPDX-License-Identifier: BSD-3-Clause
// One canvas of a view: the frames staged and drawn on it, and the textures, pictures and
// programs frames name on it.
//
// A frame is drawn in two steps. `stage` reads it against what the surface holds and records it;
// everything that can refuse a frame happens there, before the canvas gives a texture. `present`
// draws the recording on the canvas's texture and submits it. A frame with effects that read
// what is drawn is recorded too, without them, so that all it draws with is made and checked
// then; `present` draws its commands on the texture (`painter.ts`). The surface that Skia draws
// on lives from one submit of the frame to the next: Skia keeps its clip and transform across a
// submit and loads what the texture holds, so a pass of the page's own may read the texture in
// between (verified on Dawn with skia-wasm 0.3.0).
//
// What the GPU still draws with stays alive without the surface: Skia and the browser keep the
// textures of submitted work until it is done. So a release here is immediate, and a completion
// that arrives for a surface closed meanwhile is dropped.
import { EngineError } from '@urivf/core/hosting/engine-module';
import type {
  EngineEffectProgram,
  EngineFrameResult,
  EngineRegion,
  EngineResources,
  EngineSurface,
  EngineTarget,
  EngineTextureStats,
  FrameOwner,
} from '@urivf/core/hosting/engine-module';
import { pictureRecordingOwner } from '@urivf/core/ui/picture';
import type { PaintFrame, ResourceId } from '@urivf/core/ui/types';
import { decodeWebFrame } from '@urivf/core/ui/web-frame-wire';
import { bufferUsage, mapRead, textureUsage } from './gpu.ts';
import type { GpuBuffer, GpuCanvasContext, GpuTexture } from './gpu.ts';
import { Arena, imageFilter, nativePaint, PaintError } from './paint.ts';
import type { RuntimeProgram } from './paint.ts';
import {
  inspect,
  MissingResource,
  noStats,
  paintLive,
  paintRefusal,
  PictureBudget,
  record,
  Refusal,
} from './painter.ts';
import type {
  ImageEntry,
  Library,
  ParagraphEntry,
  PictureEntry,
  Placement,
  Stats,
} from './painter.ts';
import { Passes } from './passes.ts';
import { checkProgram, unnamedProgram } from './programs.ts';
import type { ProgramEntry } from './programs.ts';
import { GraphiteResources } from './resources.ts';
import type { StoredImage } from './resources.ts';
import type { Failure, GraphiteDevice } from './runtime.ts';
import { Scene } from './scene.ts';
import type { NativeText, Paragraph } from './text.ts';

/** Bytes of image textures one surface may hold. */
const imageBudget = 256 * 1024 * 1024;
/** Bytes of the frames all registered pictures may hold (`workerResourceBytes`). */
const pictureBudget = 96 * 1024 * 1024;
const maxPrograms = 256;
/** Bytes of the parameter block of a program, which is what a frame may carry for one. */
const maxParameterBytes = 16384;
/** `COPY_BYTES_PER_ROW_ALIGNMENT`: the rows of a texture copied into a buffer are this apart. */
const rowAlignment = 256;

interface SurfaceImage extends ImageEntry {
  readonly bytes: number;
  /**
   * The rows the texture is made of when a frame first draws the image. A capture has none:
   * its recording was drawn into its texture.
   */
  pixels: Uint8Array | undefined;
  texture: GpuTexture | undefined;
  /** Skia's handle of the texture, zero until it is made. */
  native: number;
  /** Drawn here by `renderImage`, so it can be read back. */
  readonly capture: boolean;
}

interface SurfacePicture extends PictureEntry {
  /** Bytes of the frame it was registered with. */
  readonly bytes: number;
}

interface SurfaceParagraph extends ParagraphEntry {
  readonly paragraph: Paragraph;
  /** The paragraph with its paints on this surface's device, made when it is first drawn. */
  inked?: { readonly text: NativeText; readonly paints: Arena };
  /** The images its paints sample, as this surface holds them. */
  readonly images: string[];
}

/** A frame read against the surface, ready to draw. */
interface Built {
  /**
   * Skia's recording of the frame, the surface's to give up. Zero for a frame with effects
   * that read the drawing, which no recording holds.
   */
  readonly picture: number;
  /** The commands of such a frame, drawn on the texture itself. */
  readonly frame: PaintFrame | undefined;
  readonly stats: Stats;
}

interface Staged extends Built {
  readonly sequence: number;
  readonly target: EngineTarget;
}

const key = (kind: string, id: number): string => kind + ':' + id;

export class GraphiteSurface implements EngineSurface, Library {
  readonly api = 'webgpu';
  readonly backend = 'webgpu';
  readonly description: string;
  readonly maxDimension: number;
  readonly skia;
  epoch = 0;

  private readonly images = new Map<string, SurfaceImage>();
  /**
   * Images the surface gave up that recordings of pictures still draw. Skia's recording holds
   * its image; the texture under it is kept here until the last such recording ends.
   */
  private readonly orphans = new Map<string, SurfaceImage>();
  private imageBytes = 0;
  private uploads = 0;
  private uploadBytes = 0;
  private readonly pictures = new Map<string, SurfacePicture>();
  private pictureBytes = 0;
  /** Captures being read back: the buffer of each, and how its promise is refused. */
  private readonly reads = new Set<{ readonly buffer: GpuBuffer; refuse(error: Error): void }>();
  /** Where `drawNow` draws, apart from the canvas the surface shows. */
  private reader: Reader | undefined;
  private readonly paragraphs = new Map<string, SurfaceParagraph>();
  private inkImages = 0;
  private readonly programs = new Map<number, ProgramEntry>();
  /** The programs by the text frames name them by once decoded. */
  private readonly programTexts = new Map<string, ProgramEntry>();
  /** The passes of effects of WGSL, made when a frame first draws one. */
  private passes: Passes | undefined;
  private staged: Staged | undefined;
  private done: number[] = [];
  private faulted: string | undefined;
  /** Why the surface draws no more although its device lives. */
  private failed: string | undefined;
  private open = true;

  constructor(
    private readonly device: GraphiteDevice,
    private readonly canvas: HTMLCanvasElement,
    private readonly context: GpuCanvasContext,
    private readonly owner: FrameOwner,
    private readonly Failure: Failure,
  ) {
    this.skia = device.skia;
    this.description = device.description;
    this.maxDimension = device.maxDimension;
    device.surfaces.add(this);
    // A lost device answers no read: each ends here, whatever its buffer does.
    void device.gpu.lost.then((info) => {
      this.endReads(`${info.reason ?? 'unknown'}: ${info.message}`);
    });
  }

  // ---- What the painter reads.

  image(resource: ResourceId, kept = false): ImageEntry | undefined {
    const entry =
      this.images.get(resource.id) ?? (kept ? this.orphans.get(resource.id) : undefined);
    return entry?.generation === resource.generation ? entry : undefined;
  }

  picture(resource: ResourceId): PictureEntry | undefined {
    const entry = this.pictures.get(resource.id);
    return entry?.generation === resource.generation ? entry : undefined;
  }

  effect(source: string, internal?: boolean): RuntimeProgram {
    return this.device.effect(source, internal);
  }

  program(text: string): ProgramEntry | undefined {
    return this.programTexts.get(text);
  }

  // ---- State.

  fault(message: string): void {
    this.faulted ??= message;
  }

  takeFault(): string | undefined {
    const fault = this.faulted;
    this.faulted = undefined;
    return fault;
  }

  lost(): string | undefined {
    return this.device.lost ?? this.failed;
  }

  /** Fails once the surface can no longer draw. */
  private alive(): void {
    if (!this.open) throw new this.Failure('surface-lost', 'the surface is disposed');
    const reason = this.lost();
    if (reason !== undefined) throw new this.Failure('surface-lost', reason);
  }

  private dropStaged(): void {
    const staged = this.staged;
    if (!staged) return;
    this.staged = undefined;
    if (staged.picture) this.skia.drop(staged.picture);
  }

  /**
   * Ends what was recorded with resource `name`: the staged frame, and the recordings of the
   * pictures that draw it. Skia's object of the resource is then held by submitted work alone.
   */
  private forget(name: string): void {
    this.epoch++;
    this.dropStaged();
    for (const entry of this.pictures.values()) {
      if (!entry.recorded || !entry.uses?.has(name)) continue;
      const recorded = entry.recorded;
      delete entry.recorded;
      delete entry.uses;
      delete entry.deep;
      delete entry.shadowed;
      delete entry.linear;
      delete entry.checked;
      this.skia.drop(recorded);
    }
    this.sweep();
  }

  /** Whether the recording of a picture draws image `name`. */
  private recorded(name: string): boolean {
    for (const entry of this.pictures.values())
      if (entry.recorded && entry.uses?.has(name)) return true;
    return false;
  }

  /** Frees the images given up that no recording draws any more. */
  private sweep(): void {
    for (const [name, entry] of this.orphans) {
      if (this.recorded(name)) continue;
      this.orphans.delete(name);
      this.free(entry);
    }
  }

  private free(entry: SurfaceImage): void {
    this.imageBytes -= entry.bytes;
    entry.pixels = undefined;
    if (entry.native) this.skia.release(entry.native);
    entry.native = 0;
    // Nothing recorded draws it now, and the GPU keeps what submitted work still reads.
    entry.texture?.destroy();
    entry.texture = undefined;
  }

  /**
   * Runs GPU work of this surface and tells the surface, not every surface of the device, of
   * a validation error in it. The device reports such an error after the call returned.
   */
  private scoped<T>(work: () => T): T {
    const { gpu } = this.device;
    gpu.pushErrorScope('validation');
    try {
      return work();
    } finally {
      void gpu.popErrorScope().then(
        (error) => {
          if (error && this.open) this.fault(error.message);
        },
        // A lost device answers no scope; the loss itself is told by `lost`.
        () => {},
      );
    }
  }

  // ---- Frames.

  /**
   * The frame of a recording drawn apart from the canvas: that of the view, or one of a
   * picture recorder, which names no view.
   */
  private recording(bytes: Uint8Array): PaintFrame {
    const generation =
      bytes.byteLength >= 24
        ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(16, true)
        : Number.NaN;
    return this.decode(
      bytes,
      generation === this.owner.generation ? this.owner : pictureRecordingOwner,
    );
  }

  private decode(bytes: Uint8Array, owner: FrameOwner): PaintFrame {
    // A program the surface lacks is no fault of the frame's bytes.
    let missing: number | undefined;
    let frame: PaintFrame;
    try {
      frame = decodeWebFrame(
        bytes,
        owner,
        (id, generation, kind) => ({ id: key(kind, id), generation }),
        (id) => {
          const entry = this.programs.get(id);
          if (!entry) missing ??= id;
          // The WGSL is what this renderer runs of a program a frame names.
          return { source: '', gpu: entry?.text ?? unnamedProgram };
        },
      );
    } catch (error) {
      throw new this.Failure('frame-decode', message(error), { cause: error });
    }
    if (missing !== undefined)
      throw new this.Failure('frame-scene', `effect program ${missing} is not registered`);
    return frame;
  }

  /**
   * Reads a frame against what the surface holds, and records it. `linear` is what the
   * transform it is drawn under does besides moving.
   */
  private build(frame: PaintFrame, linear: readonly number[]): Built {
    const { Failure } = this;
    const stats = noStats();
    try {
      const refusal = new Refusal();
      inspect(frame, this, refusal, stats);
      if (refusal.count) {
        const reasons = [...refusal.reasons];
        throw new Failure(
          'frame-unsupported',
          `${refusal.count} command${refusal.count === 1 ? '' : 's'} Graphite does not draw: ${reasons.join(', ')}`,
          undefined,
          {
            count: refusal.count,
            opcodes: [...refusal.opcodes].sort((a, b) => a - b),
            pictures: refusal.pictures ?? [],
            reasons,
          },
        );
      }
      const live = stats.scene > 0;
      const { picture } = record(this, frame, 0, linear, live);
      if (!live) return { picture, frame: undefined, stats };
      // Made to have and check what the frame draws with: its commands are drawn instead.
      this.skia.drop(picture);
      return { picture: 0, frame, stats };
    } catch (error) {
      if (error instanceof EngineError) throw error;
      if (error instanceof MissingResource || error instanceof PaintError)
        throw new Failure('frame-scene', error.message);
      if (error instanceof PictureBudget) throw new Failure('picture-budget', error.message);
      throw new Failure('frame-render', message(error), { cause: error });
    }
  }

  private result(sequence: number, stats: Stats): EngineFrameResult {
    return {
      sequence,
      drawn: stats.drawn,
      paragraphs: stats.paragraphs,
      // Skia draws a paragraph whole and tells no count of its glyphs.
      glyphs: undefined,
      // Those of the effects of WGSL: Skia plans its own and tells none of them.
      passes: stats.passes,
      effects: {
        backdrops: stats.backdrops,
        filteredLayers: stats.filteredLayers,
        isolatedLayers: stats.isolatedLayers,
        appPrograms: stats.appPrograms,
        counterparts: stats.counterparts,
        builtins: stats.builtins,
        engineBlurs: 0,
        shaderPaints: stats.shaderPaints,
      },
    };
  }

  stage(bytes: Uint8Array, target: EngineTarget): EngineFrameResult {
    // A failed replacement must never leave the frame before available to present.
    this.dropStaged();
    this.alive();
    const frame = this.decode(bytes, this.owner);
    const { width, height, left, right, bottom, scale } = target;
    const max = this.maxDimension;
    const whole = (value: number) => Number.isInteger(value) && value >= 0;
    if (!whole(width) || !whole(height) || !width || !height || width > max || height > max)
      throw new this.Failure(
        'frame-size',
        `a ${width}x${height} target is outside 1..=${max} pixels`,
      );
    if (
      !(Number.isFinite(scale) && scale > 0) ||
      !whole(left) ||
      !whole(right) ||
      !whole(bottom) ||
      left >= right ||
      right > width ||
      bottom > height
    )
      throw new this.Failure(
        'frame-size',
        `content ${left}..${right} x 0..${bottom} at scale ${scale} does not fit ${width}x${height}`,
      );
    const built = this.build(frame, [scale, 0, 0, scale]);
    const sequence = frame.token.sequence;
    this.staged = { ...built, sequence, target };
    return this.result(sequence, built.stats);
  }

  present(): void {
    const staged = this.staged;
    if (!staged) throw new this.Failure('frame-scene', 'no staged frame to present');
    this.staged = undefined;
    const { skia, device, canvas } = this;
    try {
      this.alive();
      const { width, height, left, right, bottom, scale } = staged.target;
      // The size of the backing store is that of the canvas's next texture.
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      let texture: GpuTexture;
      try {
        texture = this.context.getCurrentTexture();
      } catch (error) {
        this.failed = 'canvas texture: ' + message(error);
        throw new this.Failure('surface-lost', this.failed, { cause: error });
      }
      const problem = this.paint(texture, width, height, staged, {
        base: [scale, 0, left, 0, scale, 0, 0, 0, 1],
        clip: { left, top: 0, right, bottom },
      });
      if (problem) {
        this.failed = problem;
        throw new this.Failure('surface-lost', problem);
      }
      // The frame is done when the queue has run what was submitted last for it. What Skia's
      // `tick` reports is the work of every surface, so it completes no frame.
      const { sequence } = staged;
      void device.gpu.queue.onSubmittedWorkDone().then(
        () => {
          if (this.open && this.lost() === undefined) this.done.push(sequence);
        },
        () => {},
      );
    } finally {
      if (staged.picture) skia.drop(staged.picture);
    }
  }

  /** Submits what Skia has drawn so far. */
  private flush(): void {
    if (this.skia.m._sk_submit()) return;
    // What Skia holds after a failure is no frame's, so the surface ends with one.
    this.failed = 'Skia submitted no drawing: ' + this.skia.error();
    throw new this.Failure('surface-lost', this.failed);
  }

  /**
   * Draws a frame on a `width` by `height` texture of the page, cleared first, and submits the
   * drawing. `place` is the clip and the transform it is drawn under. Returns why Skia draws
   * nothing on the texture, if it does not.
   */
  private paint(
    texture: GpuTexture,
    width: number,
    height: number,
    built: Pick<Built, 'picture' | 'frame'>,
    place: Placement,
  ): string | undefined {
    const { skia, device } = this,
      { m } = skia;
    return this.scoped(() => {
      // Skia takes over the reference the import makes, drawn or not.
      const surface = m._sk_surface_from_texture(m.WebGPU.importJsTexture(texture));
      if (!surface) return 'Skia cannot draw on the texture: ' + skia.error();
      skia.own('ref', surface, 'surface');
      // What a frame drawn command by command makes besides: layers drawn apart, copies of
      // the drawing, and the textures of passes. All of it is given up once, drawn or not.
      const { frame } = built;
      const passes = frame ? (this.passes ??= new Passes(device.gpu, device.format)) : undefined;
      const scene = passes && new Scene(skia, passes, () => this.flush());
      const arena = new Arena(skia);
      const errors: unknown[] = [];
      const attempt = (action: () => void) => {
        try {
          action();
        } catch (error) {
          errors.push(error);
        }
      };
      attempt(() => {
        const canvas = m._sk_offscreen_canvas(surface);
        const count = m._sk_canvas_save(canvas);
        m._sk_canvas_clear(canvas, 0, 0, 0, 0);
        const { clip, base } = place;
        if (clip.left !== 0 || clip.top !== 0 || clip.right !== width || clip.bottom !== height)
          m._sk_canvas_clip_rect(
            canvas,
            clip.left,
            clip.top,
            clip.right - clip.left,
            clip.bottom - clip.top,
            1,
            0,
          );
        m._sk_canvas_set_matrix(
          canvas,
          ...(base as [number, number, number, number, number, number, number, number, number]),
        );
        try {
          if (frame && scene)
            paintLive(
              this,
              arena,
              scene,
              { surface, canvas, texture, width, height },
              frame,
              place,
            );
          else m._sk_canvas_draw_picture(canvas, built.picture, 0);
        } catch (error) {
          // What was drawn before the failure is the texture's alone: Skia keeps none of it
          // for the frame that follows.
          m._sk_canvas_restore_to_count(canvas, count);
          m._sk_submit();
          throw error;
        }
        m._sk_canvas_restore_to_count(canvas, count);
        // Every surface of the device records on Skia's one recorder, and each submits all
        // of its own drawing here before another draws: nothing of two surfaces is mixed.
        this.flush();
      });
      // What was submitted keeps what it draws with.
      attempt(() => arena.dispose());
      if (scene) attempt(() => scene.finish());
      attempt(() => skia.drop(surface));
      if (passes) attempt(() => passes.endFrame());
      if (errors.length) {
        const error = errors[0];
        if (error instanceof EngineError) throw error;
        if (error instanceof MissingResource || error instanceof PaintError)
          throw new this.Failure('frame-scene', error.message);
        throw new this.Failure('frame-render', message(error), { cause: error });
      }
      return undefined;
    });
  }

  paragraph(resource: ResourceId): ParagraphEntry | undefined {
    const entry = this.paragraphs.get(resource.id);
    return entry?.generation === resource.generation ? entry : undefined;
  }

  submit(frame: Uint8Array, target: EngineTarget): EngineFrameResult {
    const result = this.stage(frame, target);
    this.present();
    return result;
  }

  discard(): void {
    this.dropStaged();
  }

  poll(): readonly number[] {
    if (this.lost() !== undefined) {
      this.done = [];
      return [];
    }
    this.device.tick();
    if (!this.done.length) return this.done;
    const done = this.done;
    this.done = [];
    return done;
  }

  // ---- Pictures.

  /**
   * Keeps the commands of a picture. They are read here, once: a frame that draws the picture
   * decodes nothing, and Skia's recording of it is made when one first does.
   */
  registerPicture(id: number, generation: number, frame: Uint8Array): void {
    this.alive();
    const name = key('picture', id);
    // An identity is registered once; a new generation of a resource gets a new identity.
    if (this.pictures.has(name))
      throw new this.Failure('picture-budget', 'picture identity is already registered');
    const bytes = this.pictureBytes + frame.byteLength;
    if (bytes > pictureBudget)
      throw new this.Failure(
        'picture-budget',
        `registered pictures would hold ${bytes} bytes, more than ${pictureBudget}`,
      );
    const decoded = this.decode(frame, pictureRecordingOwner);
    this.pictures.set(name, { generation, frame: decoded, bytes: frame.byteLength });
    this.pictureBytes = bytes;
    this.epoch++;
  }

  releasePicture(id: number): void {
    const name = key('picture', id);
    const entry = this.pictures.get(name);
    if (!entry) return;
    this.pictures.delete(name);
    this.pictureBytes -= entry.bytes;
    if (entry.recorded) this.skia.drop(entry.recorded);
    delete entry.recorded;
    this.forget(name);
  }

  // ---- Images.

  registerImage(
    id: number,
    generation: number,
    width: number,
    height: number,
    pixels: Uint8Array,
  ): void {
    // The rows are read when a frame first draws the image, so they are kept apart from the
    // caller's.
    this.hold(key('image', id), generation, width, height, new Uint8Array(pixels));
  }

  /** How many bytes a `width` by `height` image `name` adds, which the surface must have room for. */
  private fits(name: string, width: number, height: number): number {
    this.alive();
    const { Failure } = this;
    if (this.images.has(name) || this.orphans.has(name))
      throw new Failure('image-budget', 'image identity is already registered');
    const max = this.maxDimension;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > max ||
      height > max
    )
      throw new Failure('image-size', `a ${width}x${height} texture is outside 1..=${max} pixels`);
    const bytes = width * height * 4;
    if (this.imageBytes + bytes > imageBudget)
      throw new Failure(
        'image-budget',
        `image textures would hold ${this.imageBytes + bytes} bytes, more than ${imageBudget}`,
      );
    return bytes;
  }

  /**
   * Holds RGBA rows as image `name`. Nothing reaches the GPU yet: the texture is made when a
   * frame first draws the image, and an image no frame draws costs no upload.
   */
  private hold(
    name: string,
    generation: number,
    width: number,
    height: number,
    pixels: Uint8Array,
  ): SurfaceImage {
    const bytes = this.fits(name, width, height);
    if (pixels.byteLength !== bytes)
      throw new this.Failure(
        'image-size',
        `${pixels.byteLength} bytes are not the RGBA rows of a ${width}x${height} image`,
      );
    const textured = (): number => this.textured(entry);
    const entry: SurfaceImage = {
      generation,
      width,
      height,
      bytes,
      pixels,
      texture: undefined,
      native: 0,
      capture: false,
      get handle() {
        return textured();
      },
    };
    this.images.set(name, entry);
    this.epoch++;
    this.imageBytes += bytes;
    return entry;
  }

  /** Skia's handle of an image, whose texture is made of its rows the first time. */
  private textured(entry: SurfaceImage): number {
    if (entry.native) return entry.native;
    const { pixels, width, height } = entry;
    if (!pixels) throw new this.Failure('image-read', 'the image is released');
    this.alive();
    const { skia, device } = this,
      { m } = skia;
    const texture = this.scoped(() => {
      const texture = device.gpu.createTexture({
        label: 'Urivf Graphite image',
        size: { width, height },
        format: 'rgba8unorm',
        usage: textureUsage.textureBinding | textureUsage.copyDst | textureUsage.copySrc,
      });
      device.gpu.queue.writeTexture(
        { texture },
        pixels,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height },
      );
      return texture;
    });
    // Skia takes over the reference the import makes.
    const handle = m._sk_image_from_texture(m.WebGPU.importJsTexture(texture), 0);
    if (!handle) {
      texture.destroy();
      throw new this.Failure(
        'image-budget',
        `Skia could not make a texture of a ${width}x${height} image: ${skia.error()}`,
      );
    }
    skia.hold(handle, 'image');
    entry.native = handle;
    entry.texture = texture;
    // The view's store gives the rows again to the surface that follows a loss.
    entry.pixels = undefined;
    this.uploads++;
    this.uploadBytes += entry.bytes;
    return handle;
  }

  registerStoredImage(
    id: number,
    generation: number,
    resources: EngineResources,
    stored: number,
  ): void {
    if (!(resources instanceof GraphiteResources))
      throw new this.Failure('image-read', 'The image is of another renderer’s resource store');
    // The store never writes the rows of an image again, so they are shared, and they stay
    // this surface's when the store lets go of the image.
    const image = resources.stored(stored);
    this.hold(key('image', id), generation, image.width, image.height, image.pixels);
  }

  renderImage(
    id: number,
    generation: number,
    bytes: Uint8Array,
    width: number,
    height: number,
  ): EngineFrameResult {
    const { Failure, skia, device } = this,
      { m } = skia;
    const name = key('image', id);
    const size = this.fits(name, width, height);
    const frame = this.recording(bytes);
    const built = this.build(frame, [1, 0, 0, 1]);
    const { picture, stats } = built;
    try {
      // RGBA, so that its rows are read back in the order they are returned in.
      const texture = this.scoped(() =>
        device.gpu.createTexture({
          label: 'Urivf Graphite capture',
          size: { width, height },
          format: 'rgba8unorm',
          usage: textureUsage.renderAttachment | textureUsage.textureBinding | textureUsage.copySrc,
        }),
      );
      let handle = 0;
      try {
        // One pixel a frame unit, from the corner of the recording.
        const problem = this.paint(texture, width, height, built, {
          base: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          clip: { left: 0, top: 0, right: width, bottom: height },
        });
        if (problem) throw new Failure('frame-render', problem);
        // What draws the capture samples the texture: nothing of it is read to memory.
        handle = m._sk_image_from_texture(m.WebGPU.importJsTexture(texture), 0);
        if (!handle)
          throw new Failure(
            'image-budget',
            `Skia could not make an image of a ${width}x${height} capture: ${skia.error()}`,
          );
        skia.hold(handle, 'image');
      } catch (error) {
        texture.destroy();
        throw error;
      }
      this.images.set(name, {
        generation,
        width,
        height,
        bytes: size,
        pixels: undefined,
        texture,
        native: handle,
        capture: true,
        handle,
      });
      this.epoch++;
      this.imageBytes += size;
    } finally {
      if (picture) skia.drop(picture);
    }
    return this.result(frame.token.sequence, stats);
  }

  readImage(id: number): Promise<Uint8Array> {
    const { Failure } = this;
    const entry = this.images.get(key('image', id));
    let buffer: GpuBuffer;
    const { width = 0, height = 0 } = entry ?? {};
    const row = width * 4;
    const padded = Math.ceil(row / rowAlignment) * rowAlignment;
    try {
      this.alive();
      const texture = entry?.capture ? entry.texture : undefined;
      if (!texture) throw new Failure('image-read', `the surface drew no image ${id}`);
      const { gpu } = this.device;
      // The drawing of the capture was submitted before this copy, which so reads all of it.
      buffer = this.scoped(() => {
        const buffer = gpu.createBuffer({
          label: 'Urivf Graphite readback',
          size: padded * height,
          usage: bufferUsage.copyDst | bufferUsage.mapRead,
        });
        const encoder = gpu.createCommandEncoder({ label: 'Urivf Graphite readback' });
        encoder.copyTextureToBuffer(
          { texture },
          { buffer, bytesPerRow: padded, rowsPerImage: height },
          { width, height },
        );
        gpu.queue.submit([encoder.finish()]);
        return buffer;
      });
    } catch (error) {
      return Promise.reject(
        error instanceof EngineError
          ? error
          : new Failure('image-read', message(error), { cause: error }),
      );
    }
    return new Promise((resolve, reject) => {
      const read = { buffer, refuse: reject };
      this.reads.add(read);
      // False once the surface ended the read itself, which then settled it and freed its buffer.
      const mine = (): boolean => this.reads.delete(read);
      buffer.mapAsync(mapRead).then(
        () => {
          if (!mine()) return;
          try {
            const mapped = new Uint8Array(buffer.getMappedRange());
            // The copy pads each row to the alignment of a buffer; the rows leave without it.
            const rows = new Uint8Array(row * height);
            for (let y = 0; y < height; y++)
              rows.set(mapped.subarray(y * padded, y * padded + row), y * row);
            resolve(rows);
          } catch (error) {
            reject(new Failure('image-read', message(error), { cause: error }));
          } finally {
            buffer.destroy();
          }
        },
        (error: unknown) => {
          if (!mine()) return;
          buffer.destroy();
          reject(
            new Failure('image-read', 'the GPU gave no pixels: ' + message(error), {
              cause: error,
            }),
          );
        },
      );
    });
  }

  /** Ends every read in flight: its promise is refused and its buffer freed. */
  private endReads(reason: string): void {
    const reads = [...this.reads];
    this.reads.clear();
    for (const read of reads) {
      try {
        read.buffer.destroy();
      } catch {
        // The buffer of a lost device is gone already.
      }
      read.refuse(new this.Failure('surface-lost', reason));
    }
  }

  /** The canvas `drawNow` draws on, configured on the surface's device. */
  private openReader(): Reader {
    const { Failure, device } = this;
    if (typeof OffscreenCanvas !== 'function')
      throw new Failure('image-read', 'this browser has no OffscreenCanvas to draw a region on');
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext('webgpu') as unknown as GpuCanvasContext | null;
    // Read many times over: the browser keeps its pixels in memory.
    const copy = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    if (!context || !copy)
      throw new Failure('image-read', 'the browser gives no canvas to draw a region on');
    try {
      context.configure({
        device: device.gpu,
        format: device.format,
        alphaMode: 'premultiplied',
        usage: textureUsage.renderAttachment | textureUsage.copySrc | textureUsage.textureBinding,
      });
    } catch (error) {
      throw new Failure('image-read', 'The adapter cannot draw a region: ' + message(error), {
        cause: error,
      });
    }
    return { canvas, context, copy };
  }

  private closeReader(): void {
    const reader = this.reader;
    this.reader = undefined;
    reader?.context.unconfigure();
  }

  /**
   * Draws the region on a canvas of its own and reads that canvas through a 2D one, which the
   * browser answers at once. The canvas the surface shows is not touched.
   */
  drawNow(bytes: Uint8Array, region: EngineRegion): Uint8Array {
    this.alive();
    const { Failure, skia } = this;
    const frame = this.decode(bytes, this.owner);
    const { x, y, width, height, scale } = region;
    const max = this.maxDimension;
    const whole = (value: number): boolean => Number.isInteger(value) && value >= 0;
    if (!whole(width) || !whole(height) || !width || !height || width > max || height > max)
      throw new Failure('frame-size', `a ${width}x${height} target is outside 1..=${max} pixels`);
    if (!whole(x) || !whole(y))
      throw new Failure('frame-size', `a region from ${x}, ${y} starts at no pixel`);
    if (!(Number.isFinite(scale) && scale > 0))
      throw new Failure('frame-size', `a frame at scale ${scale}`);
    const built = this.build(frame, [scale, 0, 0, scale]);
    const { picture } = built;
    try {
      const reader = (this.reader ??= this.openReader());
      const { canvas, copy } = reader;
      // The size of the backing store is that of the canvas's next texture.
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      if (copy.canvas.width !== width) copy.canvas.width = width;
      if (copy.canvas.height !== height) copy.canvas.height = height;
      let texture: GpuTexture;
      try {
        texture = reader.context.getCurrentTexture();
      } catch (error) {
        throw new Failure('image-read', 'canvas texture: ' + message(error), { cause: error });
      }
      const problem = this.paint(texture, width, height, built, {
        base: [scale, 0, -x, 0, scale, -y, 0, 0, 1],
        clip: { left: 0, top: 0, right: width, bottom: height },
      });
      if (problem) throw new Failure('image-read', problem);
      let rows: Uint8Array;
      try {
        // The picture replaces what the canvas held, its transparent pixels too.
        copy.globalCompositeOperation = 'copy';
        copy.drawImage(canvas, 0, 0);
        const { data } = copy.getImageData(0, 0, width, height);
        rows = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      } catch (error) {
        throw new Failure('image-read', message(error), { cause: error });
      }
      // Image data has straight alpha. Its rounding is finer than that of the premultiplied
      // pixels it came from, so these come out as they were.
      premultiply(rows);
      return rows;
    } catch (error) {
      // After a failure the next call draws on a canvas made anew.
      try {
        this.closeReader();
      } catch {
        // The failure that ended the drawing is the one to tell.
      }
      throw error;
    } finally {
      if (picture) skia.drop(picture);
    }
  }

  releaseImage(id: number): void {
    this.dropImage(key('image', id));
  }

  private dropImage(name: string): void {
    const entry = this.images.get(name);
    if (!entry) return;
    this.images.delete(name);
    // A staged frame may draw it; frames from now on do not find it.
    this.epoch++;
    this.dropStaged();
    // The recording of a picture holds Skia's image, and stays good to draw: the texture
    // lives until the last such recording ends.
    if (this.recorded(name)) this.orphans.set(name, entry);
    else this.free(entry);
  }

  // ---- Paragraphs.

  /**
   * Holds paragraph `stored` of a view's store as paragraph `id`, which frames name. The
   * layout stays the store's. A text whose styles draw with paints of their own is built
   * again here with them, on this surface's device, the first time a frame draws it: the
   * store lays text out without a GPU, and such a paint may sample an image.
   */
  registerStoredParagraph(
    id: number,
    generation: number,
    resources: EngineResources,
    stored: number,
  ): void {
    this.alive();
    if (!(resources instanceof GraphiteResources))
      throw new this.Failure('text-stale', 'The paragraph is of another renderer’s resource store');
    const paragraph = resources.paragraph(stored);
    this.releaseParagraph(id);
    let refusal: string | undefined;
    for (const paint of paragraph.shaped.paints ?? []) {
      const reason = paintRefusal(paint);
      if (reason) refusal ??= reason + ' in the paint of a text';
    }
    const entry: SurfaceParagraph = {
      generation,
      paragraph: paragraph.retain(),
      refusal,
      images: [],
      draw: (canvas, x, y) => {
        const text = paragraph.shaped.paints
          ? (entry.inked ??= this.ink(entry)).text
          : paragraph.shaped.native(this.skia);
        paragraph.draw(text, canvas, x, y);
      },
    };
    this.paragraphs.set(key('paragraph', id), entry);
    this.epoch++;
  }

  /** The paragraph of `entry` with the paints of its styles. */
  private ink(entry: SurfaceParagraph): { readonly text: NativeText; readonly paints: Arena } {
    const { skia } = this,
      { m } = skia;
    const { shaped } = entry.paragraph;
    const paints = new Arena(skia);
    try {
      const sources = {
        // A paint names an image as the view's store does, and the text keeps the rows it
        // had when it was shaped: this surface draws its own texture of them, kept as long as
        // the paragraph.
        image: (resource: ResourceId): number => {
          const image: StoredImage | undefined = shaped.images.get(resource.id);
          if (!image) throw new PaintError(`a text paint names image ${resource.id}`);
          const name = key('ink', ++this.inkImages);
          const held = this.hold(name, 1, image.width, image.height, image.pixels);
          entry.images.push(name);
          return held.handle;
        },
        effect: (source: string) => this.device.effect(source),
      };
      const natives = (shaped.paints ?? []).map((value) => {
        const paint = nativePaint(paints, value, sources);
        if (value.imageFilter)
          m._sk_paint_set_image_filter(paint, imageFilter(paints, value.imageFilter));
        return paint;
      });
      const pairs: [number, number][] = [];
      for (let at = 0; at + 1 < natives.length; at += 2)
        pairs.push([natives[at]!, natives[at + 1]!]);
      // The hyphens of the text are built with the same paints later, so they are kept.
      return { text: shaped.inked(skia, pairs), paints };
    } catch (error) {
      paints.dispose();
      throw error;
    }
  }

  releaseParagraph(id: number): void {
    const name = key('paragraph', id);
    const entry = this.paragraphs.get(name);
    if (!entry) return;
    this.paragraphs.delete(name);
    this.forget(name);
    this.dropParagraph(entry);
  }

  private dropParagraph(entry: SurfaceParagraph): void {
    const { inked } = entry;
    delete entry.inked;
    try {
      inked?.text.dispose();
      inked?.paints.dispose();
      for (const name of entry.images.splice(0)) this.dropImage(name);
    } finally {
      entry.paragraph.release();
    }
  }

  // ---- Programs.

  /**
   * Checks a program and keeps it as `id`. Its pipeline is made when a frame first runs it,
   * so what only the device finds wrong with its WGSL is told by `takeFault` after that frame.
   */
  registerProgram(id: number, program: EngineEffectProgram, gpu?: string): void {
    const invalid = (detail: string) =>
      new this.Failure('program-invalid', `effect program ${id}: ${detail}`);
    if (!Number.isInteger(id) || id <= 0) throw invalid('identity 0 names no program');
    const before = this.programs.get(id);
    if (!before && this.programs.size >= maxPrograms)
      throw new this.Failure(
        'program-budget',
        `a surface holds at most ${maxPrograms} effect programs`,
      );
    if (!program || typeof program !== 'object') throw invalid('no program');
    const problem = checkProgram(program, maxParameterBytes);
    if (problem) throw invalid(problem);
    // The text the SDK read the program from, which is what it names it by in its own frames.
    const entry: ProgramEntry = { id, program, text: gpu ?? JSON.stringify(program) };
    if (before) {
      // A staged frame was read with the program before.
      this.dropStaged();
      if (this.programTexts.get(before.text) === before) this.programTexts.delete(before.text);
      this.passes?.forget(id);
    }
    this.programs.set(id, entry);
    this.programTexts.set(entry.text, entry);
    this.epoch++;
  }

  takeTextureStats(): EngineTextureStats {
    const stats: EngineTextureStats = {
      images: this.images.size,
      // What the surface answers for, drawn yet or not, with what recordings keep.
      imageBytes: this.imageBytes,
      paragraphs: this.paragraphs.size,
      glyphPictures: 0,
      glyphPictureBytes: 0,
      // Skia keeps its glyph textures to itself and tells no size of them.
      glyphAtlasBytes: undefined,
      shapePictures: 0,
      shapePictureBytes: 0,
      shapePicturesDrawn: 0,
      shapePicturesMade: 0,
      shapesBlurred: 0,
      uploads: this.uploads,
      uploadBytes: this.uploadBytes,
      keptPictures: 0,
      keptPictureBytes: 0,
      keptPicturesDrawn: 0,
      keptPicturesMade: 0,
      keptPicturesShifted: 0,
      clipsShifted: 0,
      framePictures: [],
    };
    return stats;
  }

  dispose(): void {
    if (!this.open) return;
    this.open = false;
    this.device.surfaces.delete(this);
    this.done = [];
    const errors: unknown[] = [];
    const attempt = (action: () => void) => {
      try {
        action();
      } catch (error) {
        errors.push(error);
      }
    };
    attempt(() => this.endReads('the surface is disposed'));
    attempt(() => this.dropStaged());
    for (const entry of this.pictures.values())
      if (entry.recorded) attempt(() => this.skia.drop(entry.recorded!));
    this.pictures.clear();
    this.pictureBytes = 0;
    for (const entry of [...this.paragraphs.values()]) attempt(() => this.dropParagraph(entry));
    this.paragraphs.clear();
    for (const entry of [...this.images.values(), ...this.orphans.values()])
      attempt(() => this.free(entry));
    this.images.clear();
    this.orphans.clear();
    this.imageBytes = 0;
    this.programs.clear();
    this.programTexts.clear();
    attempt(() => this.passes?.dispose());
    this.passes = undefined;
    attempt(() => this.closeReader());
    attempt(() => this.context.unconfigure());
    if (errors.length) throw errors[0];
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A canvas of its own on the device, and the 2D canvas its pixels are read through. */
interface Reader {
  readonly canvas: OffscreenCanvas;
  readonly context: GpuCanvasContext;
  readonly copy: OffscreenCanvasRenderingContext2D;
}

/** Multiplies the color of each straight RGBA pixel by its alpha, rounding to nearest. */
function premultiply(pixels: Uint8Array): void {
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3]!;
    if (alpha === 255) continue;
    pixels[at] = ((pixels[at]! * alpha + 127) / 255) | 0;
    pixels[at + 1] = ((pixels[at + 1]! * alpha + 127) / 255) | 0;
    pixels[at + 2] = ((pixels[at + 2]! * alpha + 127) / 255) | 0;
  }
}
