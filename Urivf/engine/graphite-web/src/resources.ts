// SPDX-License-Identifier: BSD-3-Clause
// What a view holds apart from any surface. The store keeps what the view gave it: Skia
// objects are made of it on the instance that is current, so a view keeps everything when a
// device, and the instance with it, is lost.
import type {
  EngineCodec,
  EngineGrapheme,
  EngineParagraphGeometry,
  EngineResources,
  EngineTextBox,
  EngineTextStats,
  FrameOwner,
} from '@urivf/core/hosting/engine-module';
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import type { PaintFrame } from '@urivf/core/ui/types';
import { decodeWebFrame } from '@urivf/core/ui/web-frame-wire';
import { nativePath, queryPath } from './path.ts';
import { unnamedProgram } from './programs.ts';
import type { Failure, GraphiteRuntime } from './runtime.ts';
import { Font, FontSet, Paragraph, parseSpec, Shaped, SpecError, wholeWidth } from './text.ts';
import type { Spec } from './text.ts';

/** Premultiplied sRGB RGBA rows, top row first. */
export interface StoredImage {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

/** Images one view holds at once (`webImageCount`), and their bytes (`webImageByteBudget`). */
const maxImages = 1024;
const maxImageBytes = 256 * 1024 * 1024;
/** Fonts one view may hold, and the bytes of one font file. */
const maxFonts = 64;
const maxFontBytes = 16 * 1024 * 1024;
const utf8 = new TextEncoder();
/** `wOF2`, which a WOFF2 font file starts with. */
const woff2 = [0x77, 0x4f, 0x46, 0x32];

export class GraphiteResources implements EngineResources {
  private readonly images = new Map<number, StoredImage>();
  private imageBytes = 0;
  /** Closes each codec a view left open. */
  private readonly codecs = new Set<() => void>();
  private readonly fonts = new Map<number, Font>();
  private fontBytes = 0;
  private readonly fontSets = new Map<number, FontSet>();
  private readonly shaped = new Map<number, Shaped>();
  private readonly paragraphs = new Map<number, Paragraph>();
  private paragraphBytes = 0;
  private open = true;

  constructor(
    private readonly runtime: GraphiteRuntime,
    private readonly Failure: Failure,
    /** The owner the paints of the view's texts are written with. */
    readonly inks: FrameOwner | undefined,
  ) {}

  private alive(): void {
    if (!this.open) throw new this.Failure('panic', 'The Graphite resource store is disposed');
  }

  contains(
    codes: Uint8Array,
    values: Float64Array,
    evenOdd: boolean,
    x: number,
    y: number,
  ): boolean {
    this.alive();
    const snapshot = queryPath(codes, values, evenOdd);
    if (!snapshot || !Number.isFinite(x) || !Number.isFinite(y))
      throw new this.Failure('path-invalid', 'Path rows are not those a frame carries');
    const skia = this.runtime.cpu();
    skia.reset();
    const path = nativePath(skia, snapshot);
    try {
      return skia.m._sk_path_contains(path, x, y) === 1;
    } finally {
      skia.drop(path);
    }
  }

  // ---- Images. The store keeps premultiplied rows; the module of image codecs makes them of
  // what a view gives, and a surface uploads the ones its frames name.

  /** Keeps rows as image `id` within what a view may hold. */
  private insert(id: number, width: number, height: number, pixels: Uint8Array): void {
    const bytes = this.imageBytes + pixels.byteLength;
    const refuse = (reason: string): never => {
      throw new this.Failure('image-budget', reason);
    };
    if (this.images.has(id)) refuse(`image ${id} is already held`);
    if (this.images.size >= maxImages) refuse(`a view holds at most ${maxImages} images`);
    if (bytes > maxImageBytes)
      refuse(`the images of a view would hold ${bytes} bytes, more than ${maxImageBytes}`);
    this.images.set(id, { width, height, pixels });
    this.imageBytes = bytes;
  }

  addImage(
    id: number,
    width: number,
    height: number,
    pixels: Uint8Array,
    options?: {
      readonly straight?: boolean;
      readonly target?: { readonly width: number; readonly height: number };
    },
  ): void {
    this.alive();
    const target = options?.target;
    // The codec checks the size against the limits of an image and gives rows of its own.
    const rows = this.runtime.codec.raster(
      width,
      height,
      pixels,
      options?.straight === true,
      target,
    );
    this.insert(id, target?.width ?? width, target?.height ?? height, rows);
  }

  /** Image `id` as the store keeps it. */
  stored(id: number): StoredImage {
    this.alive();
    const image = this.images.get(id);
    if (!image) throw new this.Failure('image-size', `the view holds no image ${id}`);
    return image;
  }

  decodeImage(id: number, bytes: Uint8Array): { readonly width: number; readonly height: number } {
    this.alive();
    const image = this.runtime.codec.open(bytes);
    try {
      const { width, height } = image;
      this.insert(id, width, height, image.next().pixels);
      return { width, height };
    } finally {
      image.close();
    }
  }

  imagePixels(id: number): Uint8Array {
    return new Uint8Array(this.stored(id).pixels);
  }

  imagePng(id: number): Uint8Array {
    const { width, height, pixels } = this.stored(id);
    return this.runtime.codec.png(width, height, pixels);
  }

  releaseImage(id: number): void {
    const image = this.images.get(id);
    if (!image) return;
    this.images.delete(id);
    this.imageBytes -= image.pixels.byteLength;
  }

  openCodec(bytes: Uint8Array): EngineCodec {
    this.alive();
    const image = this.runtime.codec.open(bytes);
    const close = (): void => {
      this.codecs.delete(close);
      image.close();
    };
    this.codecs.add(close);
    return {
      width: image.width,
      height: image.height,
      mediaType: image.mediaType,
      oriented: image.oriented,
      frameCount: image.frameCount,
      repetitionCount: image.repetitionCount,
      duration: (index) => image.duration(index),
      nextFrame: (id, target) => {
        this.alive();
        const { pixels, duration } = image.next(target);
        this.insert(id, target?.width ?? image.width, target?.height ?? image.height, pixels);
        return duration;
      },
      dispose: close,
    };
  }

  encodePng(width: number, height: number, pixels: Uint8Array): Uint8Array {
    this.alive();
    return this.runtime.codec.png(width, height, pixels);
  }

  stats(): { readonly images: number; readonly bytes: number } {
    return { images: this.images.size, bytes: this.imageBytes };
  }

  // ---- Fonts and text. Skia's objects of them are made on the instance that is current when
  // they are asked for.

  private stale(kind: string, id: number): never {
    throw new this.Failure('text-stale', `${kind} ${id} is not held`);
  }

  addFont(id: number, bytes: Uint8Array, family?: string): string {
    this.alive();
    const refuse = (reason: string): never => {
      throw new this.Failure('text-font', reason);
    };
    if (!bytes.byteLength || bytes.byteLength > maxFontBytes)
      refuse('a font file holds 1 byte to 16 MiB');
    if (this.fonts.has(id)) refuse('the font is already held');
    if (this.fonts.size >= maxFonts) refuse(`a view holds at most ${maxFonts} fonts`);
    const skia = this.runtime.cpu();
    // Skia's FreeType reads WOFF by itself and has no Brotli for WOFF2: that one is unpacked
    // once, here, and the store keeps the font it holds.
    const packed = woff2.every((byte, at) => bytes[at] === byte);
    const font = new Font(
      packed ? this.runtime.codec.unpackFont(bytes) : new Uint8Array(bytes),
      family ?? '',
    );
    try {
      const typeface = font.typeface(skia);
      if (!typeface) refuse('the bytes are not a font');
      // The family its texts name it by: the one given, or the file's own.
      if (!font.family) font.family = skia.text(skia.m._sk_typeface_family(typeface));
      if (!font.family) refuse('the font names no family');
    } catch (error) {
      font.release();
      throw error;
    }
    this.fonts.set(id, font);
    this.fontBytes += font.bytes.byteLength;
    return font.family;
  }

  releaseFont(id: number): void {
    const font = this.fonts.get(id);
    if (!font) return;
    this.fonts.delete(id);
    this.fontBytes -= font.bytes.byteLength;
    font.release();
  }

  /**
   * Opens a set of fonts, each under its family. A set keeps its fonts after the view lets go
   * of them, and a text keeps the set it was shaped with.
   */
  openFontSet(id: number, fonts: readonly number[]): void {
    this.alive();
    if (this.fontSets.has(id)) throw new this.Failure('text-font', 'the font set is already open');
    this.fontSets.set(
      id,
      new FontSet(fonts.map((font) => this.fonts.get(font) ?? this.stale('font', font))),
    );
  }

  closeFontSet(id: number): void {
    const set = this.fontSets.get(id);
    if (!set) return;
    this.fontSets.delete(id);
    set.release();
  }

  /** The paints of a text's styles, as the SDK wrote them in a frame of `drawPaint` commands. */
  private textPaints(bytes: Uint8Array): PaintSnapshot[] {
    const refuse = (reason: string): never => {
      throw new this.Failure('text-spec', reason);
    };
    if (!this.inks) refuse('the store was opened without the owner of its text paints');
    let frame: PaintFrame;
    try {
      frame = decodeWebFrame(
        bytes,
        this.inks!,
        // An image is named as this store names it.
        (id, generation) => ({ id: String(id), generation }),
        // Programs are a surface's, and the store holds none: the paint keeps that it names
        // one, and the surface asked to draw the text refuses that frame.
        () => ({ source: '', gpu: unnamedProgram }),
      );
    } catch (error) {
      throw new this.Failure('text-spec', error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
    return frame.commands.map((command) => {
      if (command.op !== 'drawPaint')
        return refuse('text paints hold a command other than a paint');
      const { shader } = command.paint;
      if (shader?.kind === 'image' && !this.images.has(Number(shader.image.id)))
        refuse(`the view holds no image ${shader.image.id}`);
      return command.paint;
    });
  }

  shapeText(
    id: number,
    fonts: number,
    text: string,
    strings: readonly string[],
    numbers: Float64Array,
    paints?: Uint8Array,
  ): Uint32Array {
    this.alive();
    const refuse = (reason: string): never => {
      throw new this.Failure('text-spec', reason);
    };
    if (strings.some((value) => value.includes('\0')))
      refuse('A text names a string that holds NUL');
    if (this.shaped.has(id)) refuse('the shaped text is already held');
    let spec: Spec;
    try {
      spec = parseSpec(text, strings, numbers);
    } catch (error) {
      if (error instanceof SpecError) return refuse(error.message);
      throw error;
    }
    const inks = paints?.byteLength ? this.textPaints(paints) : undefined;
    const pairs = (inks?.length ?? 0) >> 1;
    if (spec.styles.some((style) => style.paints !== undefined && style.paints >= pairs))
      refuse('a text paint is missing');
    const set = this.fontSets.get(fonts) ?? this.stale('font set', fonts);
    const skia = this.runtime.cpu();
    const sampled = new Map<string, StoredImage>();
    for (const { shader } of inks ?? [])
      if (shader?.kind === 'image')
        sampled.set(shader.image.id, this.stored(Number(shader.image.id)));
    const shaped = new Shaped(spec, set, inks, utf8.encode(text).byteLength, sampled);
    try {
      const paragraph = shaped.native(skia).at(wholeWidth(spec.width));
      shaped.resolve(skia, !skia.paragraphMeasures(paragraph).exceeded);
    } catch (error) {
      shaped.release();
      throw error;
    }
    this.shaped.set(id, shaped);
    return new Uint32Array(shaped.unresolved);
  }

  releaseShaped(id: number): void {
    const shaped = this.shaped.get(id);
    if (!shaped) return;
    this.shaped.delete(id);
    shaped.release();
  }

  layoutParagraph(id: number, shaped: number, width: number): EngineParagraphGeometry {
    this.alive();
    if (this.paragraphs.has(id))
      throw new this.Failure('text-spec', 'the paragraph is already held');
    if (Number.isNaN(width) || width < 0)
      throw new this.Failure('text-spec', 'a paragraph is zero or more wide');
    const held = this.shaped.get(shaped) ?? this.stale('shaped text', shaped);
    const paragraph = new Paragraph(held, Math.fround(width), this.runtime.cpu());
    this.paragraphs.set(id, paragraph);
    this.paragraphBytes += held.bytes;
    return paragraph.geometry;
  }

  /** Paragraph `id`, for a surface that draws it. */
  paragraph(id: number): Paragraph {
    this.alive();
    return this.paragraphs.get(id) ?? this.stale('paragraph', id);
  }

  releaseParagraph(id: number): void {
    const paragraph = this.paragraphs.get(id);
    if (!paragraph) return;
    this.paragraphs.delete(id);
    this.paragraphBytes -= paragraph.shaped.bytes;
    paragraph.release();
  }

  paragraphBoxes(
    id: number,
    start: number,
    end: number,
    height: number,
    widest: boolean,
  ): EngineTextBox[] {
    return this.paragraph(id).boxes(this.runtime.cpu(), start, end, height, widest);
  }

  paragraphPosition(
    id: number,
    x: number,
    y: number,
  ): {
    readonly offset: number;
    readonly upstream: boolean;
    readonly grapheme?: EngineGrapheme;
  } {
    return this.paragraph(id).position(this.runtime.cpu(), x, y);
  }

  paragraphGrapheme(id: number, offset: number): EngineGrapheme | undefined {
    return this.paragraph(id).grapheme(this.runtime.cpu(), offset);
  }

  paragraphWord(id: number, offset: number): { readonly start: number; readonly end: number } {
    return this.paragraph(id).word(offset);
  }

  paragraphLine(id: number, offset: number): number {
    return this.paragraph(id).line(offset);
  }

  textStats(): EngineTextStats {
    return {
      fonts: this.fonts.size,
      fontBytes: this.fontBytes,
      fontSets: this.fontSets.size,
      shaped: this.shaped.size,
      paragraphs: this.paragraphs.size,
      paragraphBytes: this.paragraphBytes,
    };
  }

  dispose(): void {
    if (!this.open) return;
    this.open = false;
    this.images.clear();
    this.imageBytes = 0;
    const errors: unknown[] = [];
    for (const close of [...this.codecs])
      try {
        close();
      } catch (error) {
        errors.push(error);
      }
    // What a surface still draws keeps what it is made of.
    for (const held of [this.paragraphs, this.shaped, this.fontSets, this.fonts]) {
      for (const value of held.values())
        try {
          value.release();
        } catch (error) {
          errors.push(error);
        }
      held.clear();
    }
    this.fontBytes = this.paragraphBytes = 0;
    if (errors.length) throw errors[0];
  }
}
