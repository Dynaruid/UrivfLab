// SPDX-License-Identifier: BSD-3-Clause
import type { AssetRef } from '@urivf/core/foundation/assets';
import { imageTargetSize } from '@urivf/core/hosting/images';
import type {
  ImageDecodeOptions,
  NativeImageCodec,
  NativeImageFrame,
} from '@urivf/core/hosting/images';
import type { PlatformViewDrawRange } from '@urivf/core/hosting/platform-views';
import type { ResourceLease, ResourceRegistry } from '@urivf/core/hosting/resources';
import type { ResolvedAsset } from '@urivf/core/hosting/services';
import { resourceKey } from '@urivf/core/ui/frame';
import type { ImageByteFormat } from '@urivf/core/ui/image';
import { pathOperationNames } from '@urivf/core/ui/path';
import type { PathQueryService, PathSnapshot } from '@urivf/core/ui/path';
import type { PictureCapture } from '@urivf/core/ui/picture';
import type { PaintFrame, Rect, ResourceId, ViewOwner } from '@urivf/core/ui/types';
import type { EngineResources } from '@urivf/core/hosting/engine-module';
import type { WebImagePixels } from '../render-backend.ts';
import { openBrowserImage } from './image-decoders.ts';
import type { BrowserImageFrames } from './image-decoders.ts';
import type { WebEngine } from './engine.ts';

/** Where a surface takes an image from. */
export type EngineImageSource =
  | {
      /** Pixels the view's store holds, which a surface copies into a texture. */
      readonly kind: 'stored';
      readonly resources: EngineResources;
      readonly stored: number;
      readonly bytes: number;
    }
  | {
      /** A recording a surface draws into a texture of its own. */
      readonly kind: 'capture';
      readonly frame: PaintFrame;
      readonly width: number;
      readonly height: number;
    };

/** What draws and reads the captures of a view: its display, while it has a surface. */
export interface EngineCaptureTarget {
  /**
   * Draw a capture on the display's surface now, so a recording the renderer cannot draw
   * fails here. Does nothing while the display has no surface to draw on.
   */
  draw(resource: ResourceId): void;
  /** Premultiplied RGBA rows of a capture, top row first, drawn first where it must be. */
  read(resource: ResourceId): Promise<Uint8Array>;
  /**
   * Premultiplied RGBA rows of `bounds`, in physical pixels, of one range of a frame. Waits for
   * the GPU, and throws while the display has no surface to draw on.
   */
  drawNow(frame: PaintFrame, range: PlatformViewDrawRange, bounds: Rect): Uint8Array;
}

/** Images one view may hold, and the bytes of their pixels and of its open codecs. */
const imageCount = 1024;
const imageBytes = 256 * 1024 * 1024;

type Held =
  | {
      readonly kind: 'stored';
      readonly stored: number;
      readonly width: number;
      readonly height: number;
      readonly cost: number;
    }
  | {
      readonly kind: 'capture';
      readonly frame: PaintFrame;
      readonly width: number;
      readonly height: number;
      readonly cost: number;
    };

/** Premultiplied RGBA rows in the form an image reader asked for. */
function converted(format: ImageByteFormat, pixels: Uint8Array, png: () => Uint8Array): Uint8Array {
  switch (format) {
    case 'png':
      return png();
    case 'rawStraightRgba':
      for (let at = 0; at < pixels.length; at += 4) {
        const alpha = pixels[at + 3]!;
        if (alpha === 255 || alpha === 0) continue;
        for (let channel = at; channel < at + 3; channel++)
          pixels[channel] = Math.min(255, Math.round((pixels[channel]! * 255) / alpha));
      }
      return pixels;
    case 'rawExtendedRgba128': {
      const floats = new Float32Array(pixels.length);
      for (let at = 0; at < pixels.length; at += 4) {
        const alpha = pixels[at + 3]!;
        for (let channel = at; channel < at + 3; channel++)
          floats[channel] = alpha ? Math.min(1, pixels[channel]! / alpha) : 0;
        floats[at + 3] = alpha / 255;
      }
      return new Uint8Array(floats.buffer);
    }
    default:
      // The store keeps premultiplied sRGB, which is also all it knows of the image.
      return pixels;
  }
}

/** The rows a frame would carry for a path, as the module's path queries read them. */
function pathRows(path: PathSnapshot): { codes: Uint8Array; values: Float64Array } {
  let rows = 0;
  for (const { verb } of path.operations) rows += verb === 'addRRect' ? 2 : 1;
  const codes = new Uint8Array(rows),
    values = new Float64Array(rows * 6);
  let row = 0;
  for (const { verb, values: numbers } of path.operations) {
    codes[row] = pathOperationNames.indexOf(verb) + 1;
    values.set(numbers.slice(0, 6), row * 6);
    row++;
    // The corner radii of a rounded rectangle fill a row of their own, whose code is zero.
    if (verb === 'addRRect') values.set(numbers.slice(6, 12), row++ * 6);
  }
  return { codes, values };
}

function failed(errors: unknown[], message: string): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, message);
}

/**
 * What a view holds apart from its surfaces: decoded images, image codecs, captures and
 * path queries, and the store its text keeps fonts and paragraphs in. Pixels live in the
 * module's resource store, which no surface owns, so a view
 * decodes images and answers path queries before a surface opens and keeps every image when a
 * device is lost. A capture holds its recording and is drawn by the surface that first shows
 * or reads it.
 */
export class EngineViewResources {
  private store: EngineResources | undefined;
  private readonly images = new Map<string, Held>();
  private readonly codecs = new Set<() => void>();
  private registry: ResourceRegistry | undefined;
  private retired: ((key: string) => void) | undefined;
  private target: EngineCaptureTarget | undefined;
  /** The last identity given to an image of the store. */
  private stored = 0;
  private sequence = 0;
  private bytes = 0;
  private codecBytes = 0;
  private closed = false;

  /**
   * `open` opens the store of the renderer's module, and is absent when the module did not start.
   * Frames decode in the browser where it has a decoder, unless `browserDecoders` is false.
   */
  constructor(
    private readonly engine: Pick<WebEngine, 'name'>,
    private readonly owner: ViewOwner,
    private readonly open: (() => EngineResources) | undefined,
    private readonly options: { readonly browserDecoders?: boolean } = {},
  ) {}

  bind(registry: ResourceRegistry): void {
    this.registry = registry;
  }

  /** Images held, the bytes of their pixels, and the bytes reserved for open codecs. */
  get stats(): { readonly images: number; readonly bytes: number; readonly codecBytes: number } {
    return { images: this.images.size, bytes: this.bytes, codecBytes: this.codecBytes };
  }

  private get held(): EngineResources {
    if (this.closed) throw new Error(`The resources of the ${this.engine.name} view are closed`);
    if (!this.open)
      throw new Error(
        `The ${this.engine.name} runtime did not start, so the view lays out no text, decodes no image and ` +
          'answers no path query',
      );
    return (this.store ??= this.open());
  }

  /** The store of the view, which its text shares. Throws where the module did not start. */
  readonly shared = (): EngineResources => this.held;

  private allocate(kind: string): ResourceId {
    const prefix = `${this.owner.id}:${this.owner.generation}:${kind}`;
    let resource: ResourceId;
    do
      resource = this.registry?.allocateId(prefix) ?? {
        id: `${prefix}:${++this.sequence}`,
        generation: 1,
      };
    while (this.images.has(resourceKey(resource)) || this.registry?.isRetained(resource));
    return resource;
  }

  private identity(): number {
    if (this.stored >= 0xffffffff) throw new Error(`${this.engine.name} image identity budget`);
    return ++this.stored;
  }

  private reserve(cost: number): void {
    if (this.images.size >= imageCount || this.bytes + this.codecBytes + cost > imageBytes)
      throw new Error(`${this.engine.name} image count or byte budget`);
  }

  /** Lets go of an image of the store and tells the display, whose surfaces hold copies. */
  private forget(key: string, stored: number, cost: number): void {
    if (this.images.delete(key)) this.bytes -= cost;
    const errors: unknown[] = [];
    for (const step of [
      () => {
        if (!this.closed) this.store?.releaseImage(stored);
      },
      () => this.retired?.(key),
    ])
      try {
        step();
      } catch (error) {
        errors.push(error);
      }
    failed(errors, `${this.engine.name} image retirement failed`);
  }

  private bytesOf(stored: number, format: ImageByteFormat): Uint8Array {
    const store = this.held;
    return converted(
      format,
      // A PNG is encoded from the store's own pixels.
      format === 'png' ? new Uint8Array() : store.imagePixels(stored),
      () => store.imagePng(stored),
    );
  }

  /** The frame of image `stored` of the store, which the frame now owns. */
  private admit(stored: number, width: number, height: number, duration: number): NativeImageFrame {
    const cost = width * height * 4;
    let resource: ResourceId;
    try {
      resource = this.allocate('image');
    } catch (error) {
      this.store?.releaseImage(stored);
      throw error;
    }
    const key = resourceKey(resource);
    this.images.set(key, { kind: 'stored', stored, width, height, cost });
    this.bytes += cost;
    let retired = false;
    return {
      descriptor: { ...resource, kind: 'image' },
      width,
      height,
      duration,
      readBytes: async (format) => {
        if (retired) throw new Error(`${this.engine.name} image retired`);
        return this.bytesOf(stored, format);
      },
      retire: () => {
        if (retired) return;
        retired = true;
        this.forget(key, stored, cost);
      },
    };
  }

  /** Decodes a declared image asset at once, into the resource its descriptor names. */
  decode(asset: AssetRef, bytes: Uint8Array): ResolvedAsset {
    const store = this.held,
      resource = { id: asset.id, generation: 1 },
      key = resourceKey(resource);
    if (this.images.has(key)) throw new Error('Duplicate web resource');
    this.reserve(0);
    const stored = this.identity(),
      { width, height } = store.decodeImage(stored, bytes),
      cost = width * height * 4;
    try {
      this.reserve(cost);
    } catch (error) {
      store.releaseImage(stored);
      throw error;
    }
    this.images.set(key, { kind: 'stored', stored, width, height, cost });
    this.bytes += cost;
    let retired = false;
    return {
      descriptor: {
        ...resource,
        kind: 'image',
        asset: Object.freeze({ id: asset.id, kind: asset.kind, sha256: asset.sha256 }),
      },
      retire: () => {
        if (retired) return;
        retired = true;
        this.forget(key, stored, cost);
      },
    };
  }

  /** An image from sRGB RGBA rows with straight alpha. */
  createRgbaFrame(bytes: Uint8Array, width: number, height: number): NativeImageFrame {
    const store = this.held;
    this.reserve(width * height * 4);
    const stored = this.identity();
    store.addImage(stored, width, height, bytes, { straight: true });
    return this.admit(stored, width, height, 0);
  }

  /**
   * Opens an encoded image. The module reads its header at once, so a file it cannot read or
   * one past the limits fails here; frames decode as they are asked for, in the browser's
   * decoder where it has one for the image and in the module's codec otherwise. Either way a
   * frame is resized to the target with a linear filter and kept as premultiplied sRGB.
   */
  instantiateCodec(
    bytes: Uint8Array,
    options: ImageDecodeOptions = {},
  ): NativeImageCodec | Promise<NativeImageCodec> {
    const store = this.held,
      header = store.openCodec(bytes),
      { width, height, frameCount, repetitionCount } = header,
      cost = width * height * 4 * (frameCount > 1 ? 3 : 1);
    let target: { readonly width: number; readonly height: number };
    try {
      target = imageTargetSize(width, height, options);
      if (this.bytes + this.codecBytes + cost > imageBytes)
        throw new Error(`${this.engine.name} image codec memory budget`);
    } catch (error) {
      header.dispose();
      throw error;
    }
    this.codecBytes += cost;
    const frameCost = target.width * target.height * 4,
      resized = target.width === width && target.height === height ? undefined : target;
    let dead = false,
      browser: BrowserImageFrames | undefined,
      given = 0;
    const dispose = () => {
      if (dead) return;
      dead = true;
      this.codecs.delete(dispose);
      this.codecBytes -= cost;
      browser?.close();
      header.dispose();
    };
    this.codecs.add(dispose);
    const live = () => {
      if (dead) throw new Error(`${this.engine.name} image codec disposed`);
    };
    const module: NativeImageCodec = {
      frameCount,
      repetitionCount,
      getNextFrame: () => {
        live();
        this.reserve(frameCost);
        const stored = this.identity(),
          duration = header.nextFrame(stored, resized);
        return this.admit(stored, target.width, target.height, frameCount === 1 ? 0 : duration);
      },
      dispose,
    };
    if (
      this.options.browserDecoders === false ||
      typeof ImageDecoder !== 'function' ||
      header.oriented
    )
      return module;
    return openBrowserImage(bytes, header).then((frames) => {
      if (!frames) return module;
      if (dead) {
        frames.close();
        return module;
      }
      browser = frames;
      return {
        frameCount,
        repetitionCount,
        getNextFrame: async () => {
          live();
          this.reserve(frameCost);
          // After the last frame the first follows, as with the module's codec.
          const index = given++ % frameCount,
            duration = frameCount === 1 ? 0 : header.duration(index),
            pixels = await frames.decode(index);
          // A codec disposed meanwhile was cancelled: nothing of the frame is kept.
          live();
          this.reserve(frameCost);
          const stored = this.identity();
          store.addImage(stored, width, height, pixels, {
            straight: true,
            ...(resized ? { target: resized } : {}),
          });
          return this.admit(stored, target.width, target.height, duration);
        },
        dispose,
      };
    });
  }

  /** Pixels of an image the store holds. A capture has none until it is read from the GPU. */
  imagePixels(resource: ResourceId): WebImagePixels {
    const image = this.images.get(resourceKey(resource));
    if (!image) throw new Error(`${this.engine.name} image retired`);
    if (image.kind === 'capture')
      throw new Error(`A ${this.engine.name} capture is a GPU texture; read it with toByteData`);
    return {
      width: image.width,
      height: image.height,
      pixels: this.held.imagePixels(image.stored),
    };
  }

  /**
   * The image of a recording, returned at once and drawn later: the image keeps the recording
   * and what it draws, and the surface that first shows or reads the image draws it into a
   * texture. The size and the budgets are checked here; a recording the renderer cannot draw
   * fails the frame that first shows the image, or the read that first asks for its bytes.
   */
  rasterize(capture: PictureCapture, width: number, height: number): NativeImageFrame {
    if (this.closed) throw new Error(`The resources of the ${this.engine.name} view are closed`);
    const registry = this.registry;
    if (!registry)
      throw new Error(`${this.engine.name} captures need the resource registry of their view`);
    imageTargetSize(width, height);
    const cost = width * height * 4;
    this.reserve(cost);
    const lease: ResourceLease = registry.acquire([...capture.frame.resources]);
    let recording: PictureCapture, resource: ResourceId;
    try {
      recording = capture.retain();
      try {
        resource = this.allocate('raster');
      } catch (error) {
        recording.dispose();
        throw error;
      }
    } catch (error) {
      lease.returnBy('caller');
      throw error;
    }
    const key = resourceKey(resource);
    this.images.set(key, { kind: 'capture', frame: recording.frame, width, height, cost });
    this.bytes += cost;
    let retired = false;
    return {
      descriptor: { ...resource, kind: 'image' },
      width,
      height,
      duration: 0,
      readBytes: async (format) => {
        if (retired) throw new Error(`${this.engine.name} capture retired`);
        const target = this.target;
        if (!target)
          throw new Error(
            `A ${this.engine.name} capture is read from the GPU surface of its view, not open`,
          );
        const pixels = await target.read(resource);
        return converted(format, pixels, () => this.held.encodePng(width, height, pixels));
      },
      retire: () => {
        if (retired) return;
        retired = true;
        if (this.images.delete(key)) this.bytes -= cost;
        const errors: unknown[] = [];
        // Each reference goes once, whatever the others do.
        for (const step of [
          () => this.retired?.(key),
          () => lease.returnBy('caller'),
          () => recording.dispose(),
        ])
          try {
            step();
          } catch (error) {
            errors.push(error);
          }
        failed(errors, `${this.engine.name} capture retirement failed`);
      },
    };
  }

  /**
   * The image of a recording, drawn before the promise resolves where the view has a surface,
   * so a recording the renderer cannot draw rejects and keeps nothing.
   */
  async rasterizeAsync(
    capture: PictureCapture,
    width: number,
    height: number,
  ): Promise<NativeImageFrame> {
    const frame = this.rasterize(capture, width, height);
    try {
      this.target?.draw(frame.descriptor);
    } catch (error) {
      try {
        frame.retire();
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          `${this.engine.name} capture drawing and retirement failed`,
        );
      }
      throw error;
    }
    return frame;
  }

  /**
   * The foreground of a native platform view, which its host shows with the frame it belongs to.
   */
  rasterPlatformView(frame: PaintFrame, range: PlatformViewDrawRange, bounds: Rect): Uint8Array {
    const target = this.target;
    if (!target)
      throw new Error(
        `${this.engine.name} draws a native foreground on the GPU surface of its view, not open`,
      );
    return target.drawNow(frame, range, bounds);
  }

  readonly paths: PathQueryService = {
    contains: (path, point) => {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
        throw new Error('Path query point must be finite');
      const { codes, values } = pathRows(path);
      return this.held.contains(codes, values, path.fillType === 'evenOdd', point.x, point.y);
    },
  };

  has(resource: ResourceId): boolean {
    return this.images.has(resourceKey(resource));
  }

  /** The identity in the store of an image it holds the pixels of. */
  storedImage(resource: ResourceId): number {
    const image = this.images.get(resourceKey(resource));
    if (!image) throw new Error(`${this.engine.name} image retired`);
    if (image.kind === 'capture')
      throw new Error(
        `A ${this.engine.name} capture is a GPU texture, which no paint of a text can sample`,
      );
    return image.stored;
  }

  /** What a surface registers an image from. */
  source(resource: ResourceId): EngineImageSource {
    const image = this.images.get(resourceKey(resource));
    if (!image) throw new Error(`${this.engine.name} image retired`);
    return image.kind === 'stored'
      ? { kind: 'stored', resources: this.held, stored: image.stored, bytes: image.cost }
      : { kind: 'capture', frame: image.frame, width: image.width, height: image.height };
  }

  setCaptureTarget(target: EngineCaptureTarget | undefined): void {
    this.target = target;
  }

  setRetirementListener(listener: ((key: string) => void) | undefined): void {
    this.retired = listener;
  }

  /**
   * Closes the codecs and the store. A frame still held retires later through its owner, and
   * returns then what it kept.
   */
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const close of [...this.codecs]) close();
    this.target = undefined;
    this.bytes = 0;
    this.images.clear();
    this.store?.dispose();
    this.store = undefined;
  }
}
