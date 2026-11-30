// SPDX-License-Identifier: BSD-3-Clause
import type { Disposable } from '../../foundation/disposable.ts';
import { FlutterError } from '../../foundation/flutter-error.ts';
import { FlutterErrorDetails } from '../../foundation/assertions.ts';
import type { ImageService } from '../../hosting/images.ts';
import type { Image } from '../../ui/image.ts';
import { RawImage } from './raw-image.ts';
import type { RawImageOptions } from './raw-image.ts';
import type { BuildContext } from './framework.ts';
import type { RenderObject } from '../rendering/object.ts';
import type { RenderImage } from '../rendering/image.ts';

/** The producer retains its bytes until release is called. Pixel format is unpremultiplied sRGB. */
export interface RgbaTextureFrame {
  readonly width: number;
  readonly height: number;
  read(): Uint8Array;
  release?(): void;
}
const maximumUploadBytes = 16 * 1024 * 1024;
const maximumTextures = 16;
const registries = new WeakMap<ImageService, TextureRegistry>();

export class TextureRegistry {
  static maybeOf(context: BuildContext): TextureRegistry | undefined {
    const images = context.services.images;
    if (!images?.supportsRgbaFrames) return;
    let registry = registries.get(images);
    if (!registry) {
      registry = new TextureRegistry(images);
      registries.set(images, registry);
    }
    return registry;
  }
  private readonly sources = new Set<TextureSource>();
  private constructor(private readonly images: ImageService) {}
  create(
    onError: (error: unknown) => void = (exception) =>
      FlutterError.reportError(new FlutterErrorDetails({ exception, library: 'texture' })),
  ): TextureSource {
    if (!this.images.supportsRgbaFrames || this.sources.size >= maximumTextures)
      throw new Error('Texture registry is closed or has reached its source limit');
    const source = new TextureSource(this.images, onError, () => this.sources.delete(source));
    this.sources.add(source);
    return source;
  }
}

export class TextureSource implements Disposable {
  private scheduled: Disposable | undefined;
  private pending: RgbaTextureFrame | undefined;
  private image: Image | null = null;
  private closed = false;
  private frozen = false;
  private readonly listeners = new Set<() => void>();
  private readonly owner: Disposable;
  private uploaded = 0;
  private dropped = 0;
  private largest = 0;
  /** @internal Use the registry of the View that consumes the texture. */
  constructor(
    private readonly images: ImageService,
    private readonly onError: (error: unknown) => void,
    private readonly retire: () => void,
  ) {
    this.owner = images.addCloseListener(() => this.dispose());
  }
  get current(): Image | null {
    return this.image;
  }
  get statistics() {
    return { uploaded: this.uploaded, dropped: this.dropped, peakUploadBytes: this.largest };
  }
  belongsTo(images: ImageService | undefined): boolean {
    return this.images === images;
  }
  addListener(listener: () => void): Disposable {
    if (!this.closed) this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }
  private notify(): void {
    for (const listener of [...this.listeners]) if (this.listeners.has(listener)) listener();
  }
  submit(frame: RgbaTextureFrame): boolean {
    const { width, height } = frame;
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width > 8192 ||
      height > 8192 ||
      width * height * 4 > maximumUploadBytes
    ) {
      frame.release?.();
      throw new RangeError('Texture frame exceeds its RGBA upload budget');
    }
    if (this.closed || this.frozen) {
      this.dropped++;
      frame.release?.();
      return false;
    }
    this.dropPending();
    this.pending = frame;
    try {
      this.scheduled ??= this.images.scheduleFrame(this.consume);
    } catch (error) {
      this.dropPending();
      throw error;
    }
    return true;
  }
  private readonly consume = (): void => {
    this.scheduled = undefined;
    const next = this.pending;
    this.pending = undefined;
    if (!next) return;
    try {
      const bytes = next.read();
      const image = this.images.createRgbaImage(bytes, next.width, next.height);
      if (this.closed || this.frozen) {
        image.dispose();
        this.dropped++;
        return;
      }
      const old = this.image;
      this.image = image;
      old?.dispose();
      this.uploaded++;
      this.largest = Math.max(this.largest, bytes.byteLength);
      this.notify();
    } catch (error) {
      this.onError(error);
    } finally {
      next.release?.();
    }
  };
  private dropPending(): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      this.dropped++;
      pending.release?.();
    }
  }
  setFrozen(value: boolean): void {
    this.frozen = value;
    if (value) this.dropPending();
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.scheduled?.dispose();
    this.scheduled = undefined;
    this.owner.dispose();
    this.retire();
    try {
      this.dropPending();
    } finally {
      const image = this.image;
      this.image = null;
      image?.dispose();
      try {
        this.notify();
      } finally {
        this.listeners.clear();
      }
    }
  }
}

const renderSources = new WeakMap<
  RenderImage,
  { source: TextureSource; subscription: Disposable }
>();
/** Draws a View-owned frame as an ordinary image in the retained scene. */
export class Texture extends RawImage {
  constructor(
    readonly source: TextureSource,
    options: Omit<RawImageOptions, 'image'> = {},
  ) {
    super(options);
  }
  override get image(): Image | null {
    return this.source.current;
  }
  private verify(context: BuildContext): void {
    if (!this.source.belongsTo(context.services.images))
      throw new Error('Texture belongs to another View');
  }
  private listen(render: RenderImage): void {
    const previous = renderSources.get(render);
    if (previous?.source === this.source) return;
    previous?.subscription.dispose();
    const subscription = this.source.addListener(() => {
      render.image = this.source.current?.clone() ?? null;
    });
    renderSources.set(render, { source: this.source, subscription });
  }
  override createRenderObject(context: BuildContext): RenderImage {
    this.verify(context);
    const render = super.createRenderObject(context);
    this.listen(render);
    return render;
  }
  override updateRenderObject(context: BuildContext, render: RenderObject): void {
    this.verify(context);
    super.updateRenderObject(context, render);
    this.listen(render as RenderImage);
  }
  override didUnmountRenderObject(render: RenderObject): void {
    renderSources.get(render as RenderImage)?.subscription.dispose();
    renderSources.delete(render as RenderImage);
    super.didUnmountRenderObject(render);
  }
}
