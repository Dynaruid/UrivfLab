import { readWebImageBytes } from './image-bytes.ts';
import { browserWebPSize, decodeBrowserWebP } from './webp-decode.ts';
import type { BrowserWebP } from './webp-decode.ts';
import { createEnginePath } from './path.ts';
import { invariant } from '@urivf/core/foundation/errors';
import type { PathSnapshot, PathQueryService } from '@urivf/core/ui/path';
import type { Offset } from '@urivf/core/ui/geometry';
import type {
  CanvasKit,
  Surface,
  Image,
  FontCollection,
  TypefaceFontProvider,
  Paragraph,
} from 'canvaskit-wasm';
import type { Renderer } from '@urivf/core/hosting/runtime';
import type { ResourceLease, ResourceRegistry } from '@urivf/core/hosting/resources';
import type { AssetRef } from '@urivf/core/foundation/assets';
import type { Disposable } from '@urivf/core/foundation/disposable';
import type {
  PaintFrame,
  Rect,
  RendererCapabilities,
  RendererNotification,
  SubmitResult,
  ViewOwner,
  TextLayoutInput,
  TextLayout,
  TextLayoutService,
  ResourceId,
  TextLayoutRequest,
  TextBoxQuery,
  TextBoxGeometry,
} from '@urivf/core/ui/types';
import { isCurrent, resourceKey } from '@urivf/core/ui/frame';
import type { FrameDiagnostics } from '@urivf/core/ui/frame';
import { RendererEvents } from '@urivf/core/hosting/renderer-events';
import type { PlatformViewDrawRange } from '@urivf/core/hosting/platform-views';
import { platformViewDrawCommands } from '@urivf/core/ui/platform-view-scene';
import { freezeTextInput, freezeTextLayout, freezeTextRect, textRange } from '@urivf/core/ui/text';
import { Paint as UiPaint } from '@urivf/core/ui/paint';
import type { ImageByteFormat } from '@urivf/core/ui/image';
import type { TextRunStyle } from '@urivf/core/ui/text-styles';
import { createRuntimeShaderCache } from './paint-effects.ts';
import { WebSkiaReplay } from './replay.ts';
import { needsSceneSurface } from './scene-effects.ts';
import type { WebParagraphDrawing } from './replay.ts';
import { readGpuCacheLimit, WebSkiaSurface } from './surface.ts';
import type { WebSkiaCanvas, WebSkiaSurfaceOptions, WebSurfaceMetrics } from './surface.ts';
export { retainedBackingSize, webBackingSize, webGpuResourceCacheBytes } from './surface.ts';
export type { WebBackingSize, WebSkiaSurfaceOptions, WebSurfaceMetrics } from './surface.ts';
import { imageTargetSize } from '@urivf/core/hosting/images';
import type {
  ImageDecodeOptions,
  NativeImageCodec,
  NativeImageFrame,
} from '@urivf/core/hosting/images';
import { imageLimits } from '@urivf/core/hosting/images';
import { NativePictureCache, NativeRetirementError } from '@urivf/core/hosting/rasterization';
import type { PictureCapture } from '@urivf/core/ui/picture';
import type { FramePictureBackend } from '@urivf/core/hosting/pictures';
import {
  ParagraphFontCatalog,
  ParagraphFontProviders,
  registerTextFontRevision,
} from '@urivf/core/hosting/text-fonts';
import { TextLayoutCache } from '@urivf/core/hosting/text-layout-cache';
import { TextLayoutBudget } from '@urivf/core/hosting/text-layout-budget';
import { TextPaintResources } from '@urivf/core/hosting/text-paints';
import type { FontProviderLease } from '@urivf/core/hosting/text-fonts';
import { buildStyledText, mergeTextRunStyle } from '@urivf/core/ui/text-builder';
import { webFontStyleKeys, webTextStyle, webParagraphStyle } from './text-style.ts';

// Leave headroom for Skia's signed integer clip width and height.
const framePictureCullExtent = 2 ** 29;
const webImageByteBudget = 256 * 1024 * 1024;
/** One paragraph raster at most: Vello keeps 64 MiB of them. */
const paragraphRasterBytes = 32 * 1024 * 1024;

/** Pixels of one image, premultiplied sRGB RGBA rows. */
export interface WebImagePixels {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

/** A paragraph drawn into CPU pixels, cut into tiles a GPU texture can hold. */
export interface WebParagraphRaster {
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
export interface WebParagraphRasterRegion {
  readonly visible?: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  readonly cells?: readonly (readonly [number, number])[];
}

/** How far a paragraph's ink may reach past its line boxes, in paragraph units. */
function paragraphInkMargin(input: TextLayoutInput): number {
  const styles = [input.style, ...(input.runs ?? []).map((run) => run.style)];
  let font = input.fontSize,
    reach = 0;
  for (const style of styles) {
    if (!style) continue;
    font = Math.max(font, style.fontSize ?? 0);
    for (const shadow of style.shadows ?? [])
      reach = Math.max(
        reach,
        Math.max(Math.abs(shadow.offset.x), Math.abs(shadow.offset.y)) + 3 * shadow.blurSigma,
      );
    const foreground = style.foreground;
    if (foreground) {
      reach = Math.max(reach, foreground.strokeWidth, 3 * (foreground.maskFilter?.sigma ?? 0));
      if (foreground.imageFilter) reach = Math.max(reach, font);
    }
    reach = Math.max(reach, 2 * (style.decorationThickness ?? 1));
  }
  // Italic and swash glyphs, marks and wavy decorations overhang the line box by part of an em.
  return Math.ceil(font * (input.textScale ?? 1) * 0.5 + reach + 1);
}

interface Font {
  resource: ResourceId;
  family: string;
  bytes: Uint8Array;
  sourceBytes: number;
}
/** Share Skia's typeface lookups across paragraphs with the same font catalog. */
class WebParagraphFonts {
  private collection: FontCollection | undefined;
  private readonly styles = new Set<string>();
  private retirementFailure: { error: unknown } | undefined;
  constructor(
    private readonly ck: CanvasKit,
    readonly fontProvider: TypefaceFontProvider,
  ) {}
  collectionFor(input: TextLayoutInput, primary: string, families: readonly string[]) {
    if (this.retirementFailure) throw this.retirementFailure.error;
    const styles = webFontStyleKeys(input, primary, families);
    if (!styles) return;
    const added = [...styles].filter((key) => !this.styles.has(key));
    // CanvasKit's collection keeps family and variation lookups for its entire lifetime.
    if (this.styles.size + added.length > 64) return;
    if (!this.collection) {
      const collection = (this.collection = this.ck.FontCollection.Make());
      try {
        collection.setDefaultFontManager(this.fontProvider);
        collection.enableFontFallback();
      } catch (error) {
        try {
          this.retireCollection();
        } catch (cleanup) {
          throw new AggregateError(
            [error, cleanup],
            'Web font collection setup and retirement failed',
          );
        }
        throw error;
      }
    }
    for (const key of added) this.styles.add(key);
    return this.collection;
  }
  retireCollection(): void {
    if (this.retirementFailure) throw this.retirementFailure.error;
    try {
      this.collection?.delete();
    } catch (error) {
      this.retirementFailure = { error };
      throw error;
    }
    this.collection = undefined;
    this.styles.clear();
  }
}
/** One shaped CanvasKit paragraph serves every layout width of the same text,
 * styles and font catalog. A new width repeats line breaking only. */
class ShapedParagraph {
  owners = 0;
  private width = NaN;
  hyphenGlyphs: Map<TextRunStyle | undefined, Paragraph> | undefined;
  unresolvedGlyphs = 0;
  constructor(
    readonly key: string | undefined,
    private readonly paragraph: Paragraph,
    private readonly stats: { relayouts: number },
  ) {}
  at(width: number): Paragraph {
    if (!Object.is(this.width, width)) {
      if (!Number.isNaN(this.width)) this.stats.relayouts++;
      this.paragraph.layout(width);
      this.width = width;
    }
    return this.paragraph;
  }
  delete(): void {
    this.paragraph.delete();
    if (this.hyphenGlyphs) for (const glyph of this.hyphenGlyphs.values()) glyph.delete();
  }
}
interface Entry extends WebParagraphDrawing {
  layout: TextLayout;
  fonts: FontProviderLease<Font, WebParagraphFonts>;
  paintResources: TextPaintResources;
}
interface Pending {
  fences: readonly { surface: WebSkiaSurface; fence: WebGLSync }[];
  lease: ResourceLease;
  started: number;
}
/** Stops CPU replay of a range that holds a WebGL2 backdrop effect. */
function refuseWebGL2Backdrop(): never {
  throw new Error('A WebGL2 backdrop effect cannot be drawn by CPU replay');
}

export interface WebDisplayComposition {
  readonly background: PlatformViewDrawRange;
  readonly layers: readonly { canvas: WebSkiaCanvas; range: PlatformViewDrawRange }[];
}
type ImageSource = {
  readonly kind: 'image';
  readonly width: number;
  readonly height: number;
  readonly encoding: 'encoded' | 'rgba8888-premul-srgb';
  readonly byteLength: number;
  read(): Uint8Array<ArrayBuffer>;
};
export type WebSkiaResourceSource =
  | ImageSource
  | { readonly kind: 'font'; readonly family: string; readonly bytes: Uint8Array }
  | {
      readonly kind: 'paragraph';
      readonly input: TextLayoutInput;
      readonly fonts: readonly ResourceId[];
    }
  | { readonly kind: 'picture'; readonly frame: PaintFrame };
type SkPicture = import('canvaskit-wasm').SkPicture;
interface FramePictureEntry {
  readonly capture: PictureCapture;
  readonly scene: boolean;
  native: SkPicture | null;
  bytes: number;
  updateBytes?: (bytes: number) => void;
  failure?: NativeRetirementError;
}
/** Fork-owned CanvasKit resources and replay; no React, RN or native bootstrap import. */
export class WebSkiaLibrary implements Renderer, TextLayoutService, PathQueryService {
  readonly wasmMemory: 'shared' | 'compatible';
  private readonly replay: WebSkiaReplay;
  private readonly runtimePrograms: ReturnType<typeof createRuntimeShaderCache>;
  get debugRuntimePrograms() {
    return this.runtimePrograms.debugStats;
  }
  readonly singleSubmissionPerTick = true;
  readonly capabilities: RendererCapabilities = Object.freeze({
    admission: 'bounded',
    completion: 'gpu-retired',
    present: 'unobserved',
    textRanges: true,
    nativeIdentity: true,
    notifications: 'submitted-and-retired',
  });
  private images = new Map<string, Image>();
  private imageSources = new Map<string, ImageSource>();
  /**
   * Captures draw into CPU surfaces: a renderer that is not Ganesh opens no WebGL2 context for
   * them, so a page whose WebGL2 is blocked still captures.
   */
  private cpuRasterization = false;
  useCpuRasterization(): void {
    if (this.display) throw new Error('A Ganesh display draws captures on its own context');
    this.cpuRasterization = true;
    this.closeAuxiliary();
  }
  private resourceRetired: ((key: string) => void) | undefined;
  setResourceRetirementListener(listener: ((key: string) => void) | undefined): void {
    this.resourceRetired = listener;
    if (!listener) this.imageSources.clear();
  }
  resourceSource(resource: ResourceId): WebSkiaResourceSource {
    const key = resourceKey(resource),
      font = this.fonts.get(key),
      paragraph = this.paragraphs.get(key),
      picture = this.framePictures.get(key);
    if (font) return { kind: 'font', family: font.family, bytes: font.bytes };
    if (paragraph)
      return {
        kind: 'paragraph',
        input: paragraph.layout.input,
        fonts: paragraph.fonts.fonts.map((font) => font.resource),
      };
    if (picture) return { kind: 'picture', frame: picture.capture.frame };
    const source = this.imageSources.get(key);
    if (source) return source;
    const image = this.images.get(key);
    // Decoded before anyone kept sources: its pixels describe it as well.
    if (image)
      return {
        kind: 'image',
        width: image.width(),
        height: image.height(),
        encoding: 'rgba8888-premul-srgb',
        byteLength: image.width() * image.height() * 4,
        read: () => {
          const bytes = readWebImageBytes(this.ck, image, 'rawRgba');
          if (!bytes || bytes.byteLength !== image.width() * image.height() * 4)
            throw new Error('Web render image restoration readback failed');
          return new Uint8Array(bytes);
        },
      };
    throw new Error('Web render resource retired or missing a restoration source');
  }
  private captureImageSource(
    key: string,
    image: Image,
    byteLength: number,
    encoding: ImageSource['encoding'],
    read: () => Uint8Array | null,
  ): void {
    if (!this.resourceRetired) return;
    this.imageSources.set(key, {
      kind: 'image',
      width: image.width(),
      height: image.height(),
      byteLength,
      encoding,
      read: () => {
        const bytes = read();
        if (!bytes || bytes.byteLength !== byteLength)
          throw new Error('Web render image restoration readback failed');
        if (
          encoding === 'rgba8888-premul-srgb' &&
          bytes.buffer instanceof ArrayBuffer &&
          bytes.byteOffset === 0 &&
          bytes.byteLength === bytes.buffer.byteLength
        )
          return new Uint8Array(bytes.buffer);
        return new Uint8Array(bytes);
      },
    });
  }
  private forgetImage(key: string): void {
    this.images.delete(key);
    this.imageSources.delete(key);
    this.resourceRetired?.(key);
  }
  private fonts = new Map<string, Font>();
  private paragraphs = new Map<string, Entry>();
  private readonly shaped = new Map<string, ShapedParagraph>();
  private readonly shapingStats = { builds: 0, reuses: 0, relayouts: 0 };
  private pending = new Map<number, Pending>();
  private events: RendererEvents;
  private metrics: WebSurfaceMetrics | undefined;
  private display: WebSkiaSurface | undefined;
  private readonly platformDisplays = new Map<
    WebSkiaCanvas,
    { surface: WebSkiaSurface; state: 'active' | 'parking' | 'parked' | 'retiring' }
  >();
  private auxiliary: { readonly surface: WebSkiaSurface; stop(): void; lost: boolean } | undefined;
  private registry: ResourceRegistry | undefined;
  private sequence = 0;
  private closed = false;
  private lost = false;
  private visible = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closePromise: Promise<void> | undefined;
  private layoutCache: TextLayoutCache<Font> | undefined;
  private textBudget: TextLayoutBudget | undefined;
  private fontCatalog: ParagraphFontCatalog<Font> | undefined;
  private fontRevision = 0;
  onMissingGlyphs: ((codePoints: readonly number[]) => void) | undefined;
  private failed = false;
  private providers: ParagraphFontProviders<Font, WebParagraphFonts> | undefined;
  private textFailed = false;
  private readonly uncertainText: unknown[] = [];
  private dynamicImageBytes = 0;
  private codecBytes = 0;
  private pictures: NativePictureCache<import('canvaskit-wasm').SkPicture> | undefined;
  private pictureCompilations = 0;
  private unconfirmedPicture: NativeRetirementError | undefined;
  private failPicture(errors: readonly unknown[], owners: readonly unknown[]): never {
    this.unconfirmedPicture = new NativeRetirementError(errors, owners);
    throw this.unconfirmedPicture;
  }
  private retireFrameEntry(entry: FramePictureEntry): void {
    if (entry.failure) throw entry.failure;
    try {
      entry.native?.delete();
      entry.native = null;
    } catch (error) {
      entry.failure = new NativeRetirementError([error], [entry.native]);
      this.unconfirmedPicture = entry.failure;
      throw entry.failure;
    }
  }
  private readonly framePictures = new Map<string, FramePictureEntry>();
  private deferredFramePictures = false;
  private framePictureCompilations = 0;
  setDeferredFramePictures(deferred: boolean): void {
    this.deferredFramePictures = deferred;
  }
  readonly framePictureBackend: FramePictureBackend = {
    compile: (capture, descriptor, updateBytes) => {
      this.ensureOpen();
      const key = resourceKey(descriptor);
      if (this.framePictures.has(key)) throw new Error('Duplicate Web frame picture');
      const scene = this.needsScene(capture);
      const entry: FramePictureEntry = { capture, scene, native: null, bytes: 0 };
      if (!scene && !this.deferredFramePictures && !this.lost) this.materializeFramePicture(entry);
      if (updateBytes) entry.updateBytes = updateBytes;
      this.framePictures.set(key, entry);
      let retired = false;
      return {
        get bytes() {
          return entry.bytes;
        },
        retire: () => {
          if (retired) return;
          this.retireFrameEntry(entry);
          this.framePictures.delete(key);
          this.resourceRetired?.(key);
          retired = true;
        },
      };
    },
  };
  private needsScene(capture: PictureCapture): boolean {
    return needsSceneSurface(
      capture.frame.commands,
      (command) => this.framePictures.get(resourceKey(command.resource))?.scene === true,
    );
  }
  private allocateResource(kind: string): ResourceId {
    let resource: ResourceId;
    do {
      resource = this.registry?.allocateId(`${this.owner.id}:${this.owner.generation}:${kind}`) ?? {
        id: `${this.owner.id}:${this.owner.generation}:${kind}:${++this.sequence}`,
        generation: 1,
      };
    } while (
      this.images.has(resourceKey(resource)) ||
      this.fonts.has(resourceKey(resource)) ||
      this.paragraphs.has(resourceKey(resource)) ||
      this.framePictures.has(resourceKey(resource))
    );
    return resource;
  }
  private framePicture(key: string): SkPicture {
    const entry = this.framePictures.get(key);
    if (!entry) throw new Error('Web frame picture retired');
    return entry.native ?? this.materializeFramePicture(entry);
  }
  private materializeFramePicture(entry: FramePictureEntry): SkPicture {
    const native = this.compilePicture(entry.capture, true);
    try {
      const bytes = native.approximateBytesUsed();
      if (!Number.isSafeInteger(bytes) || bytes < 0)
        throw new Error('Invalid Web native picture size');
      entry.updateBytes?.(bytes);
      entry.bytes = bytes;
      entry.native = native;
      return native;
    } catch (error) {
      try {
        native.delete();
      } catch (cleanup) {
        this.failPicture([error, cleanup], [native]);
      }
      throw error;
    }
  }
  private retireFrameNative(): void {
    const errors: unknown[] = [];
    for (const entry of this.framePictures.values())
      try {
        this.retireFrameEntry(entry);
        if (entry.bytes > 0) {
          entry.updateBytes?.(0);
          entry.bytes = 0;
        }
      } catch (error) {
        errors.push(error);
      }
    if (errors.length)
      throw new AggregateError(errors, 'Web native frame pictures retirement failed');
  }
  constructor(
    private ck: CanvasKit,
    private readonly canvas: WebSkiaCanvas | (() => HTMLCanvasElement),
    private owner: ViewOwner,
    private readonly options: WebSkiaSurfaceOptions = {},
  ) {
    const { maxRasterScale } = options;
    if (maxRasterScale !== undefined && (!Number.isFinite(maxRasterScale) || maxRasterScale < 1))
      throw new RangeError('Web raster scale limit must be finite and at least one');
    const probe = ck.Malloc(Uint8Array, 1);
    try {
      this.wasmMemory =
        Object.prototype.toString.call(probe.toTypedArray().buffer) === '[object SharedArrayBuffer]'
          ? 'shared'
          : 'compatible';
    } finally {
      ck.Free(probe);
    }
    if (typeof canvas !== 'function') this.display = new WebSkiaSurface(ck, canvas, options);
    this.events = new RendererEvents(owner);
    this.runtimePrograms = createRuntimeShaderCache(ck);
    this.replay = new WebSkiaReplay(
      ck,
      {
        image: (key) => this.images.get(key),
        paragraph: (key) => this.paragraphs.get(key),
        picture: (key) => this.framePicture(key),
        scenePicture: (key) => {
          const entry = this.framePictures.get(key);
          return entry?.scene ? entry.capture.frame : undefined;
        },
      },
      this.runtimePrograms,
    );
  }
  contains(path: PathSnapshot, point: Offset): boolean {
    this.ensureOpen();
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
      throw new Error('Path query point must be finite');
    const native = createEnginePath(this.ck, path),
      errors: unknown[] = [];
    let value = false;
    try {
      value = native.contains(point.x, point.y);
    } catch (error) {
      errors.push(error);
    } finally {
      try {
        native.delete();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Web path query/retirement failed');
    return value;
  }
  bind(registry: ResourceRegistry) {
    if (this.registry) throw new Error('Web Skia registry already bound');
    this.registry = registry;
    registerTextFontRevision(this, () => this.fontRevision);
    this.fontCatalog = new ParagraphFontCatalog(registry);
    this.textBudget = new TextLayoutBudget(registry);
    this.providers = new ParagraphFontProviders(registry, this.fontCatalog, (fonts) => {
      const provider = this.ck.TypefaceFontProvider.Make();
      try {
        for (const font of fonts) provider.registerFont(font.source.bytes, font.family);
      } catch (error) {
        provider.delete();
        throw error;
      }
      const paragraphFonts = new WebParagraphFonts(this.ck, provider);
      return {
        provider: paragraphFonts,
        retire: () => {
          paragraphFonts.retireCollection();
          provider.delete();
        },
      };
    });
  }
  observe(listener: (event: RendererNotification) => void): Disposable {
    return this.events.subscribe(listener);
  }
  private compilePicture(
    capture: PictureCapture,
    framePicture = false,
  ): import('canvaskit-wasm').SkPicture {
    const recorder = new this.ck.PictureRecorder(),
      errors: unknown[] = [],
      unknownOwners: unknown[] = [];
    let picture: import('canvaskit-wasm').SkPicture | undefined;
    try {
      // A parent clip can cut across a nested picture that records no clip itself.
      // Replay in order so the canvas clips each draw without picture-index omissions.
      const min = framePicture ? -framePictureCullExtent : 0;
      const max = framePicture ? framePictureCullExtent : imageLimits.dimension;
      const canvas = this.replay.beginRecording(recorder, min, min, max, max);
      this.replay.draw(canvas, capture.frame);
      picture = recorder.finishRecordingAsPicture();
      if (framePicture) this.framePictureCompilations++;
      else this.pictureCompilations++;
    } catch (error) {
      errors.push(error);
    } finally {
      try {
        recorder.delete();
      } catch (error) {
        unknownOwners.push(recorder);
        errors.push(error);
      }
    }
    if (errors.length) {
      try {
        picture?.delete();
      } catch (error) {
        unknownOwners.push(picture);
        errors.push(error);
      }
      if (unknownOwners.length) this.failPicture(errors, unknownOwners);
      if (errors.length === 1) throw errors[0];
      throw new AggregateError(errors, 'Web picture recording/retirement failed');
    }
    return picture!;
  }
  get debugRasterizationStats() {
    return Object.freeze({
      pictures: this.pictures?.debugEntryCount ?? 0,
      pictureBytes: this.pictures?.debugBytes ?? 0,
      pictureCompilations: this.pictureCompilations,
      framePictures: this.framePictures.size,
      framePictureCompilations: this.framePictureCompilations,
      dynamicImageBytes: this.dynamicImageBytes,
    });
  }
  get debugOwner() {
    return this.owner;
  }
  get debugTextStats() {
    const values = [...this.paragraphs.values()],
      producers = values.reduce(
        (sum, entry) => sum + (this.registry?.initialProducerCount(entry.layout.resource) ?? 0),
        0,
      ),
      live = values.filter((entry) =>
        this.registry?.hasInitialProducer(entry.layout.resource),
      ).length;
    return Object.freeze({
      cache: this.layoutCache?.debugStats,
      paragraphs: this.paragraphs.size,
      shaped: this.shaped.size,
      shaping: { ...this.shapingStats },
      producers,
      retainedOnly: this.paragraphs.size - live,
      fontProviders: this.providers?.debugProviderCount ?? 0,
      fontProviderSourceBytes: this.providers?.debugSourceBytes ?? 0,
      failed: this.textFailed,
    });
  }
  retirePictures(): void {
    this.pictures?.dispose();
    this.pictures = undefined;
  }
  /** Actual GPU rendering/readback produces a CPU-restorable sRGB image resource. */
  rasterize(capture: PictureCapture, width: number, height: number): NativeImageFrame {
    this.ensureOpen();
    if (this.lost || this.failed) throw new Error('Web rasterization GPU context unavailable');
    imageTargetSize(width, height);
    const cost = width * height * 4;
    if (
      this.images.size >= 1024 ||
      this.dynamicImageBytes + this.codecBytes + cost * 3 > webImageByteBudget
    )
      throw new Error('Web rasterization image/temporary byte budget');
    const context = this.cpuRasterization ? undefined : this.rasterContext();
    let resource: { id: string; generation: number }, key: string;
    do {
      resource = this.allocateResource('raster');
      key = resourceKey(resource);
    } while (
      this.images.has(key) ||
      this.fonts.has(key) ||
      this.paragraphs.has(key) ||
      this.registry?.isRetained(resource)
    );
    this.pictures ??= new NativePictureCache(
      (c) => this.compilePicture(c),
      (picture) => picture.approximateBytesUsed(),
      (picture) => picture.delete(),
    );
    const picture = this.needsScene(capture) ? null : this.pictures.get(capture),
      info = {
        width,
        height,
        colorType: this.ck.ColorType.RGBA_8888,
        alphaType: this.ck.AlphaType.Premul,
        colorSpace: this.ck.ColorSpace.SRGB,
      },
      errors: unknown[] = [];
    let surface: Surface | null = null,
      texture: Image | null = null,
      output: Image | null = null;
    try {
      surface = context
        ? this.ck.MakeRenderTarget(context, info)
        : this.ck.MakeSurface(width, height);
      if (!surface) throw new Error('Web rasterization surface unavailable');
      surface.getCanvas().clear(this.ck.Color(0, 0, 0, 0));
      if (picture) surface.getCanvas().drawPicture(picture);
      else this.replay.draw(surface.getCanvas(), capture.frame, 1, capture.frame.commands, surface);
      surface.flush();
      texture = surface.makeImageSnapshot();
      const pixels = texture.readPixels(0, 0, info);
      if (!(pixels instanceof Uint8Array) || pixels.byteLength !== cost)
        throw new Error('Web rasterization readback failed');
      output = this.ck.MakeImage(info, pixels, width * 4);
      if (!output) throw new Error('Web raster image copy failed');
    } catch (error) {
      errors.push(error);
    } finally {
      // A CPU surface owns a CanvasKit-allocated pixel buffer that only dispose frees.
      for (const cleanup of [
        () => texture?.delete(),
        () => (context ? surface?.delete() : surface?.dispose()),
      ])
        try {
          cleanup();
        } catch (error) {
          errors.push(error);
        }
    }
    if (errors.length) {
      try {
        output?.delete();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length === 1) throw errors[0];
      throw new AggregateError(errors, 'Web rasterization/temporary retirement failed');
    }
    const image = output!;
    this.images.set(key, image);
    this.captureImageSource(key, image, cost, 'rgba8888-premul-srgb', () =>
      readWebImageBytes(this.ck, image, 'rawRgba'),
    );
    this.dynamicImageBytes += cost;
    let retired = false;
    return {
      descriptor: { ...resource, kind: 'image' },
      width,
      height,
      duration: 0,
      readBytes: async (format) => {
        if (retired) throw new Error('Web raster image retired');
        return readWebImageBytes(this.ck, image, format);
      },
      retire: () => {
        if (retired) return;
        image.delete();
        retired = true;
        this.dynamicImageBytes -= cost;
        this.forgetImage(key);
      },
    };
  }
  /** The pixels of a live image resource, for a renderer that uploads images itself. */
  imagePixels(resource: ResourceId): WebImagePixels {
    this.ensureOpen();
    const image = this.images.get(resourceKey(resource));
    if (!image) throw new Error('Web image retired');
    const width = image.width(),
      height = image.height(),
      pixels = readWebImageBytes(this.ck, image, 'rawRgba');
    if (!pixels || pixels.byteLength !== width * height * 4)
      throw new Error('Web image pixel readback failed');
    return { width, height, pixels };
  }
  /**
   * Draws a laid-out paragraph, with its painted hyphens, into CPU pixels at `scale` pixels
   * per paragraph unit and `phase` pixels right of the raster's grid. Layout, fallback fonts
   * and line breaking stay those of the paragraph resource; tiles are at most `maxTile`
   * pixels on a side.
   */
  paragraphRaster(
    resource: ResourceId,
    scale: number,
    maxTile: number,
    phase = 0,
    region?: WebParagraphRasterRegion,
  ): WebParagraphRaster {
    this.ensureOpen();
    const entry = this.paragraphs.get(resourceKey(resource));
    if (!entry) throw new Error('Web paragraph retired');
    if (
      !Number.isFinite(scale) ||
      scale <= 0 ||
      !Number.isSafeInteger(maxTile) ||
      maxTile < 1 ||
      !(phase >= 0 && phase < 1)
    )
      throw new RangeError('Invalid paragraph raster scale, phase or tile size');
    const { layout } = entry,
      margin = paragraphInkMargin(layout.input);
    // A paragraph laid out without a width limit reports an infinite width; its lines and
    // placeholders bound what it paints.
    let left = 0,
      top = 0,
      right = Number.isFinite(layout.width)
        ? Math.max(layout.width, layout.longestLine)
        : layout.longestLine,
      bottom = layout.height;
    for (const bounds of [
      ...layout.lines.map((line) => line.bounds),
      ...(layout.placeholderBoxes ?? []),
    ]) {
      if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) continue;
      left = Math.min(left, bounds.x);
      top = Math.min(top, bounds.y);
      right = Math.max(right, bounds.x + bounds.width);
      bottom = Math.max(bottom, bounds.y + bounds.height);
    }
    for (const hyphen of entry.hyphens ?? [])
      right = Math.max(right, hyphen.x + hyphen.paragraph.getLongestLine());
    // Whole raster pixels, so the raster's origin is a paragraph point the GPU can place.
    const x0 = Math.floor((left - margin) * scale),
      y0 = Math.floor((top - margin) * scale),
      width = Math.ceil((right + margin) * scale + phase) - x0,
      height = Math.ceil((bottom + margin) * scale) - y0;
    if (!(width > 0 && height > 0))
      throw new Error(`A ${width}x${height} paragraph raster is empty`);
    const columns = Math.ceil(width / maxTile),
      rows = Math.ceil(height / maxTile);
    // A paragraph that fits one tile, or one asked for whole, is drawn whole.
    let cells: (readonly [number, number])[] = [];
    if (region && (columns > 1 || rows > 1)) {
      if (region.cells?.length) cells = region.cells.slice();
      else if (region.visible) {
        const { visible } = region;
        const span = (from: number, to: number, origin: number, count: number) => [
          Math.max(0, Math.floor((from * scale - origin) / maxTile)),
          Math.min(count, Math.ceil((to * scale - origin) / maxTile)),
        ];
        const [c0, c1] = span(visible.left, visible.right, x0 - phase, columns);
        const [r0, r1] = span(visible.top, visible.bottom, y0, rows);
        for (let row = r0!; row < r1!; row++)
          for (let column = c0!; column < c1!; column++) cells.push([column, row]);
      }
    } else
      for (let row = 0; row < rows; row++)
        for (let column = 0; column < columns; column++) cells.push([column, row]);
    const tiles: WebParagraphRaster['tiles'][number][] = [];
    for (const [column, row] of cells) {
      if (
        !Number.isSafeInteger(column) ||
        !Number.isSafeInteger(row) ||
        column < 0 ||
        row < 0 ||
        column >= columns ||
        row >= rows
      )
        throw new RangeError('Paragraph raster cell outside its grid');
      const x = column * maxTile,
        y = row * maxTile;
      tiles.push({
        x,
        y,
        width: Math.min(maxTile, width - x),
        height: Math.min(maxTile, height - y),
      });
    }
    const bytes = tiles.reduce((sum, tile) => sum + tile.width * tile.height * 4, 0);
    if (bytes > paragraphRasterBytes)
      throw new Error(
        `A ${width}x${height} paragraph raster needs ${bytes} bytes of tiles at once; ` +
          `at most ${paragraphRasterBytes} are drawn`,
      );
    const pixels = new Uint8Array(bytes);
    let at = 0;
    for (const tile of tiles) {
      const info = {
        width: tile.width,
        height: tile.height,
        colorType: this.ck.ColorType.RGBA_8888,
        alphaType: this.ck.AlphaType.Premul,
        colorSpace: this.ck.ColorSpace.SRGB,
      };
      const surface = this.ck.MakeSurface(tile.width, tile.height);
      if (!surface) throw new Error('Web paragraph raster surface unavailable');
      try {
        const canvas = surface.getCanvas();
        canvas.clear(this.ck.Color(0, 0, 0, 0));
        canvas.translate(phase - x0 - tile.x, -y0 - tile.y);
        canvas.scale(scale, scale);
        canvas.drawParagraph(entry.paragraph, 0, 0);
        for (const hyphen of entry.hyphens ?? [])
          canvas.drawParagraph(hyphen.paragraph, hyphen.x, hyphen.y);
        surface.flush();
        const rows = canvas.readPixels(0, 0, info);
        if (!(rows instanceof Uint8Array) || rows.byteLength !== tile.width * tile.height * 4)
          throw new Error('Web paragraph raster readback failed');
        pixels.set(rows, at);
        at += rows.byteLength;
      } finally {
        surface.dispose();
      }
    }
    return {
      left: (x0 - phase) / scale,
      top: y0 / scale,
      width,
      height,
      tile: maxTile,
      tiles,
      pixels,
    };
  }
  instantiateBrowserImageCodec(
    bytes: Uint8Array,
    options: ImageDecodeOptions,
  ): NativeImageCodec | Promise<NativeImageCodec> {
    this.ensureOpen();
    // Keep target-size callbacks and resampling on the established codec path.
    const size =
      options.targetWidth == null && options.targetHeight == null && !options.getTargetSize
        ? browserWebPSize(bytes)
        : null;
    if (size) {
      const cost = size.width * size.height * 4;
      const reserved = cost * 3 + bytes.byteLength;
      if (this.codecBytes + this.dynamicImageBytes + reserved <= webImageByteBudget)
        return this.instantiateWebP(bytes, options, size, cost, reserved);
    }
    return this.instantiateImageCodec(bytes, options);
  }
  private async instantiateWebP(
    bytes: Uint8Array,
    options: ImageDecodeOptions,
    size: BrowserWebP,
    cost: number,
    reserved: number,
  ): Promise<NativeImageCodec> {
    const info = {
      width: size.width,
      height: size.height,
      colorType: this.ck.ColorType.RGBA_8888,
      alphaType: this.ck.AlphaType.Premul,
      colorSpace: this.ck.ColorSpace.SRGB,
    };
    this.codecBytes += reserved;
    let image: Image | null = null;
    let retainedPixels: Uint8Array<ArrayBuffer> | null = null;
    try {
      const pixels = await decodeBrowserWebP(bytes, size);
      this.ensureOpen();
      if (pixels) {
        // CanvasKit can upload these immutable browser bytes straight into
        // the drawing context, including a replacement context after loss.
        // Such an image draws nothing on a CPU surface and cannot be read back,
        // so a library that captures on the CPU keeps the pixels instead.
        image = this.cpuRasterization
          ? null
          : (this.ck.MakeLazyImageFromTextureSource?.(pixels, info, true) ?? null);
        if (image) retainedPixels = pixels;
        else image = this.ck.MakeImage(info, pixels, size.width * 4);
      }
    } finally {
      this.codecBytes -= reserved;
    }
    if (!image) return this.instantiateImageCodec(bytes, options);

    this.codecBytes += cost;
    // A codec and each published frame hold independent lifetime references.
    const source = image;
    let references = 1;
    let disposed = false;
    const release = () => {
      if (references === 1) {
        source.delete();
        retainedPixels = null;
      }
      references--;
    };
    const read = (format: ImageByteFormat): Uint8Array | null => {
      const pixels = retainedPixels;
      if (!pixels) return readWebImageBytes(this.ck, source, format);
      // This path admits only opaque sRGB images. The stored RGBA bytes are
      // identical for premultiplied, straight and unmodified readback.
      if (format === 'rawRgba' || format === 'rawStraightRgba' || format === 'rawUnmodified')
        return pixels.slice();
      const raster = this.ck.MakeImage(info, pixels, size.width * 4);
      if (!raster) return null;
      try {
        return readWebImageBytes(this.ck, raster, format);
      } finally {
        raster.delete();
      }
    };
    return {
      frameCount: 1,
      repetitionCount: 0,
      getNextFrame: () => {
        this.ensureOpen();
        if (disposed) throw new Error('WebP codec disposed');
        this.checkImageFrameBudget(cost);
        const frame = this.registerCodecFrame(source, size, 0, release, read);
        references++;
        return frame;
      },
      dispose: () => {
        if (disposed) return;
        release();
        disposed = true;
        this.codecBytes -= cost;
      },
    };
  }
  private checkImageFrameBudget(cost: number): void {
    if (
      this.images.size >= 1024 ||
      this.dynamicImageBytes + this.codecBytes + cost > webImageByteBudget
    )
      throw new Error('Web dynamic image resource/byte budget');
  }
  createRgbaFrame(bytes: Uint8Array, width: number, height: number): NativeImageFrame {
    this.ensureOpen();
    const cost = width * height * 4;
    this.checkImageFrameBudget(cost);
    const pixels = new Uint8Array(bytes);
    for (let index = 0; index < pixels.length; index += 4) {
      const alpha = pixels[index + 3]!;
      if (alpha === 255) continue;
      for (let channel = 0; channel < 3; channel++)
        pixels[index + channel] = Math.round((pixels[index + channel]! * alpha) / 255);
    }
    const image = this.ck.MakeImage(
      {
        width,
        height,
        colorType: this.ck.ColorType.RGBA_8888,
        alphaType: this.ck.AlphaType.Premul,
        colorSpace: this.ck.ColorSpace.SRGB,
      },
      pixels,
      width * 4,
    );
    if (!image) throw new Error('CanvasKit RGBA upload failed');
    try {
      return this.registerCodecFrame(
        image,
        { width, height },
        0,
        () => image.delete(),
        (format) =>
          format === 'rawRgba' ? pixels.slice() : readWebImageBytes(this.ck, image, format),
      );
    } catch (error) {
      image.delete();
      throw error;
    }
  }
  private registerCodecFrame(
    image: Image,
    { width, height }: { readonly width: number; readonly height: number },
    duration: number,
    release: () => void = () => image.delete(),
    read: (format: ImageByteFormat) => Uint8Array | null = (format) =>
      readWebImageBytes(this.ck, image, format),
  ): NativeImageFrame {
    const cost = width * height * 4;
    const resource = this.allocateResource('image');
    const key = resourceKey(resource);
    this.images.set(key, image);
    this.captureImageSource(key, image, cost, 'rgba8888-premul-srgb', () => read('rawRgba'));
    this.dynamicImageBytes += cost;
    let retired = false;
    return {
      descriptor: { ...resource, kind: 'image' },
      width,
      height,
      duration,
      readBytes: async (format) => {
        if (retired) throw new Error('Web image retired');
        return read(format);
      },
      retire: () => {
        if (retired) return;
        release();
        retired = true;
        this.dynamicImageBytes -= cost;
        this.forgetImage(key);
      },
    };
  }
  /** CPU codec/resampling is separate from the GPU-only surface renderer. */
  instantiateImageCodec(bytes: Uint8Array, options: ImageDecodeOptions = {}): NativeImageCodec {
    this.ensureOpen();
    const animated = this.ck.MakeAnimatedImageFromEncoded(bytes),
      still = animated ? null : this.ck.MakeImageFromEncoded(bytes);
    if (!animated && !still) throw new Error('CanvasKit image codec creation failed');
    const frameCount = animated?.getFrameCount() ?? 1,
      repetitionCount = frameCount === 1 ? 0 : animated!.getRepetitionCount(),
      naturalWidth = animated ? animated.width() : still!.width(),
      naturalHeight = animated ? animated.height() : still!.height(),
      codecCost = naturalWidth * naturalHeight * 4 * (frameCount > 1 ? 3 : 1);
    let target: { width: number; height: number };
    try {
      target = imageTargetSize(naturalWidth, naturalHeight, options);
      if (this.codecBytes + this.dynamicImageBytes + codecCost > webImageByteBudget)
        throw new Error('Web codec memory budget');
    } catch (error) {
      animated?.delete();
      still?.delete();
      throw error;
    }
    this.codecBytes += codecCost;
    let dead = false,
      index = 0;
    return {
      frameCount,
      repetitionCount,
      getNextFrame: (): NativeImageFrame => {
        this.ensureOpen();
        if (dead) throw new Error('CanvasKit codec disposed');
        if (animated && index > 0) {
          if (index % frameCount === 0) animated.reset();
          else if (animated.decodeNextFrame() === -1)
            throw new Error('Image animation frame decode failed');
        }
        index++;
        const raw = animated ? animated.makeImageAtCurrentFrame() : still;
        if (!raw) throw new Error('CanvasKit image frame decode failed');
        let surface: Surface | null = null,
          output: Image | null = null;
        try {
          const size = target;
          this.checkImageFrameBudget(size.width * size.height * 4);
          surface = this.ck.MakeSurface(size.width, size.height);
          if (!surface) throw new Error('CanvasKit image resize surface creation failed');
          surface
            .getCanvas()
            .drawImageRectOptions(
              raw,
              this.ck.XYWHRect(0, 0, raw.width(), raw.height()),
              this.ck.XYWHRect(0, 0, size.width, size.height),
              this.ck.FilterMode.Linear,
              this.ck.MipmapMode.None,
            );
          output = surface.makeImageSnapshot();
          const frame = this.registerCodecFrame(
            output,
            size,
            frameCount === 1 ? 0 : animated!.currentFrameDuration(),
          );
          output = null;
          return frame;
        } finally {
          output?.delete();
          // MakeSurface owns a CanvasKit-allocated raster buffer outside the
          // native Surface. The immutable image snapshot has independent pixels.
          surface?.dispose();
          if (animated) raw.delete();
        }
      },
      dispose: () => {
        if (dead) return;
        dead = true;
        animated?.delete();
        still?.delete();
        this.codecBytes -= codecCost;
      },
    };
  }
  decode(asset: AssetRef & { fontFamily?: string }, bytes: Uint8Array) {
    const resource = { id: asset.id, generation: 1 };
    if (asset.kind === 'font' && this.fonts.size >= 64) throw new Error('Web font count budget');
    const retire =
      asset.kind === 'image'
        ? this.restoreImage(resource, { encoding: 'encoded', bytes })
        : this.restoreFont(resource, asset.fontFamily!, bytes);
    return {
      descriptor: {
        ...resource,
        kind: asset.kind,
        asset: Object.freeze({ id: asset.id, kind: asset.kind, sha256: asset.sha256 }),
      },
      retire,
    };
  }
  registerFallbackFont(family: string | undefined, bytes: Uint8Array): boolean {
    return this.addFont(family, bytes, true) !== undefined;
  }
  registerFont(family: string, bytes: Uint8Array): ResourceId {
    return this.addFont(family, bytes, false)!;
  }
  private addFont(family: string | undefined, bytes: Uint8Array, fallback: boolean) {
    this.ensureOpen();
    const registry = this.registry;
    if (!registry) throw new Error('Web Skia registry is not bound');
    if (!bytes.length || bytes.length > 16 * 1024 * 1024)
      throw new Error('Invalid font byte length');
    if (fallback && [...this.fonts.values()].some((font) => font.family === family)) return;
    if (this.fonts.size >= 64) throw new Error('Web font count budget');
    const resource = registry.allocateId(`${this.owner.id}:${fallback ? 'fallback-font' : 'font'}`);
    const retire = this.restoreFont(resource, family, bytes);
    try {
      registry.register({ ...resource, kind: 'font' }, retire);
    } catch (error) {
      retire();
      throw error;
    }
    ++this.fontRevision;
    return registry.captureResource(resource);
  }
  restoreFont(resource: ResourceId, family: string | undefined, bytes: Uint8Array): () => void {
    this.ensureOpen();
    const key = resourceKey(resource);
    if (this.images.has(key) || this.fonts.has(key)) throw new Error('Duplicate web resource');
    const source = new Uint8Array(bytes),
      typeface = this.ck.Typeface.MakeTypefaceFromData(source.buffer);
    if (!typeface) throw new Error('CanvasKit font decode failed');
    // registerFont decodes its own face and silently skips invalid font data.
    try {
      family ??= typeface.getFamilyName();
    } finally {
      typeface.delete();
    }
    if (!family) throw new Error('Font family required');
    this.fonts.set(key, { resource, family, bytes: source, sourceBytes: source.length });
    return () => {
      if (!this.fonts.delete(key)) return;
      this.resourceRetired?.(key);
    };
  }
  restoreImage(
    resource: ResourceId,
    data:
      | { readonly encoding: 'encoded'; readonly bytes: Uint8Array }
      | {
          readonly encoding: 'rgba8888-premul-srgb';
          readonly bytes: Uint8Array;
          readonly width: number;
          readonly height: number;
        },
  ): () => void {
    this.ensureOpen();
    const key = resourceKey(resource);
    if (this.images.has(key) || this.fonts.has(key)) throw new Error('Duplicate web resource');
    let image: Image | null;
    if (data.encoding === 'encoded') {
      image = this.ck.MakeImageFromEncoded(data.bytes);
    } else {
      const { width, height } = data;
      imageTargetSize(width, height);
      if (data.bytes.byteLength !== width * height * 4) throw new Error('Invalid Web image pixels');
      image = this.ck.MakeImage(
        {
          width,
          height,
          colorType: this.ck.ColorType.RGBA_8888,
          alphaType: this.ck.AlphaType.Premul,
          colorSpace: this.ck.ColorSpace.SRGB,
        },
        data.bytes,
        width * 4,
      );
    }
    if (!image) throw new Error('CanvasKit image decode failed');
    const cost =
      image.width() * image.height() * 4 +
      (data.encoding === 'encoded' ? data.bytes.byteLength : 0);
    try {
      imageTargetSize(image.width(), image.height());
      this.checkImageFrameBudget(cost);
    } catch (error) {
      image.delete();
      throw error;
    }
    this.images.set(key, image);
    this.captureImageSource(key, image, data.bytes.byteLength, data.encoding, () => data.bytes);
    this.dynamicImageBytes += cost;
    return () => {
      if (!this.images.has(key)) return;
      image.delete();
      this.dynamicImageBytes -= cost;
      this.forgetImage(key);
    };
  }
  fontFamily(resource: ResourceId): string {
    this.ensureOpen();
    const font = this.fonts.get(resourceKey(resource));
    if (!font || !this.registry?.has(resource)) throw new Error('Stale font resource');
    return font.family;
  }
  layout(
    input: TextLayoutInput,
    request?: TextLayoutRequest,
    fontResources?: readonly ResourceId[],
  ): TextLayout {
    this.ensureOpen();
    if (this.textFailed) throw Error('Web paragraph native retirement failed');
    const snapshot = freezeTextInput(input),
      font = this.fonts.get(resourceKey(snapshot.font)),
      registry = this.registry;
    if (!font || !registry?.has(snapshot.font)) throw new Error('Stale font resource');
    const sources = fontResources
      ? fontResources.map((resource) => {
          const source = this.fonts.get(resourceKey(resource));
          if (!source || !registry.has(resource)) throw new Error('Stale paragraph catalog font');
          return source;
        })
      : this.fonts.values();
    const catalog = this.fontCatalog!.capture(sources),
      cache = (this.layoutCache ??= new TextLayoutCache(registry, this.fontCatalog!)),
      cacheKey = cache.key(snapshot, catalog),
      cached = cache.reuse(cacheKey, (retained) =>
        this.textBudget!.admit(snapshot, request, retained, cache),
      );
    if (cached) return cached;
    const primaryFamily = catalog.fonts.find((value) => value.source === font)?.family;
    if (primaryFamily === undefined)
      throw new Error('Primary paragraph font is not in the captured catalog');
    const fonts = this.providers!.acquire(snapshot.font, catalog);
    const shapeKey = cache.shapeKey(cacheKey, snapshot, catalog);
    let shaped = shapeKey === undefined ? undefined : this.shaped.get(shapeKey);
    let admitted = false,
      paintResources: TextPaintResources | undefined;
    // Only a paragraph without another layout owner is retired with this layout.
    const retireParagraphs = () => {
      const value = shaped;
      if (!value || value.owners > 0) return;
      shaped = undefined;
      if (value.key !== undefined && this.shaped.get(value.key) === value)
        this.shaped.delete(value.key);
      value.delete();
    };
    const temporary: { delete(): void }[] = [],
      uncertainTemporary: { delete(): void }[] = [];
    const own = <T extends { delete(): void }>(value: T): T => {
      temporary.push(value);
      return value;
    };
    const releaseTemporary = () => {
      const errors: unknown[] = [];
      for (const value of temporary.splice(0).reverse())
        try {
          value.delete();
        } catch (error) {
          uncertainTemporary.push(value);
          errors.push(error);
        }
      if (errors.length)
        throw new AggregateError(errors, 'Web text paint wrapper retirement failed');
    };
    let builder: ReturnType<CanvasKit['ParagraphBuilder']['MakeFromFontProvider']> | undefined;
    try {
      paintResources = new TextPaintResources(registry, snapshot);
      const collection = fonts.provider.collectionFor(snapshot, primaryFamily, fonts.families);
      const makeBuilder = (input: TextLayoutInput) => {
        const style = webParagraphStyle(this.ck, input, primaryFamily, fonts.families);
        return collection
          ? this.ck.ParagraphBuilder.MakeFromFontCollection(style, collection)
          : this.ck.ParagraphBuilder.MakeFromFontProvider(style, fonts.provider.fontProvider);
      };
      const push = (style: TextRunStyle) => {
        const native = webTextStyle(this.ck, snapshot, style, primaryFamily, fonts.families);
        if (!style.foreground && !style.background) {
          builder!.pushStyle(native);
          return;
        }
        const foreground = own(new this.ck.Paint()),
          background = own(new this.ck.Paint());
        this.replay.configurePaint(
          foreground,
          style.foreground ??
            new UiPaint({ color: style.color ?? snapshot.color ?? 0xffeef5ff }).snapshot(),
          own,
        );
        this.replay.configurePaint(
          background,
          style.background ?? new UiPaint({ color: style.backgroundColor ?? 0 }).snapshot(),
          own,
        );
        builder!.pushPaintStyle(native, foreground, background);
      };
      const shapedBefore = shaped !== undefined;
      if (shaped) this.shapingStats.reuses++;
      else {
        builder = makeBuilder(snapshot);
        buildStyledText(snapshot, {
          push,
          pop: () => builder!.pop(),
          addText: (text) => builder!.addText(text),
          addPlaceholder: (p) =>
            builder!.addPlaceholder(
              p.width,
              p.height,
              this.ck.PlaceholderAlignment[
                (p.alignment[0]!.toUpperCase() + p.alignment.slice(1)) as
                  | 'Baseline'
                  | 'AboveBaseline'
                  | 'BelowBaseline'
                  | 'Top'
                  | 'Bottom'
                  | 'Middle'
              ],
              p.baseline === 'ideographic'
                ? this.ck.TextBaseline.Ideographic
                : this.ck.TextBaseline.Alphabetic,
              p.baselineOffset,
            ),
        });
        const built = builder.build();
        shaped = new ShapedParagraph(shapeKey, built, this.shapingStats);
        this.shapingStats.builds++;
        builder.delete();
        builder = undefined;
        releaseTemporary();
      }
      const shared = shaped;
      const width = snapshot.width;
      const paragraph = shared.at(width);
      if (!shapedBefore) {
        const missingCodePoints = paragraph.unresolvedCodepoints();
        shared.unresolvedGlyphs = missingCodePoints.length;
        if (shared.unresolvedGlyphs) this.onMissingGlyphs?.(missingCodePoints);
      }
      const unresolvedGlyphs = shared.unresolvedGlyphs;
      // This CanvasKit does not restore unresolved codepoints on a shaping cache hit.
      const lines = paragraph.getLineMetrics();
      let longestLine = paragraph.getLongestLine();
      let hyphens: { paragraph: Paragraph; x: number; y: number }[] | undefined;
      if (snapshot.hyphens !== 'hidden' && snapshot.text.includes('\u00ad')) {
        // Keep SkParagraph's source text and UTF-16 geometry. CanvasKit 0.42
        // exposes the break positions, so paint the hyphen at the end of that line.
        const runs = snapshot.runs ?? [];
        const ellipsized = !!snapshot.ellipsis && paragraph.didExceedMaxLines();
        const { strutStyle: _strutStyle, ...inputWithoutStrut } = snapshot;
        const hyphenInput: TextLayoutInput = {
          ...inputWithoutStrut,
          text: '-',
          textAlign: 'left',
        };
        let runIndex = 0;
        for (const line of lines) {
          const offset = line.endExcludingWhitespaces - 1;
          if (
            snapshot.text[offset] !== '\u00ad' ||
            line.endIndex === snapshot.text.length ||
            (ellipsized && line === lines.at(-1))
          )
            continue;
          while (runs[runIndex] && runs[runIndex]!.end <= offset) runIndex++;
          const run = runs[runIndex];
          const style = run && run.start <= offset ? run.style : undefined;
          const hyphenGlyphs = (shared.hyphenGlyphs ??= new Map());
          let glyph = hyphenGlyphs.get(style);
          if (!glyph) {
            builder = makeBuilder(hyphenInput);
            push(mergeTextRunStyle(snapshot.style, style));
            builder.addText('-');
            builder.pop();
            glyph = builder.build();
            hyphenGlyphs.set(style, glyph);
            builder.delete();
            builder = undefined;
            releaseTemporary();
            glyph.layout(Infinity);
          }
          const width = glyph.getLongestLine();
          longestLine = Math.max(longestLine, line.width + width);
          (hyphens ??= []).push({
            paragraph: glyph,
            x: snapshot.direction === 'rtl' ? line.left - width : line.left + line.width,
            y: line.baseline - glyph.getAlphabeticBaseline(),
          });
        }
      }
      if (collection && unresolvedGlyphs && !shapedBefore) fonts.provider.retireCollection();
      const resource = this.allocateResource('paragraph');
      const placeholderBoxes = paragraph.getRectsForPlaceholders();
      const layout = freezeTextLayout(resource, snapshot, {
        width: paragraph.getMaxWidth(),
        height: paragraph.getHeight(),
        alphabeticBaseline: paragraph.getAlphabeticBaseline(),
        ideographicBaseline: paragraph.getIdeographicBaseline(),
        minIntrinsicWidth: paragraph.getMinIntrinsicWidth(),
        maxIntrinsicWidth: paragraph.getMaxIntrinsicWidth(),
        longestLine,
        overflow: paragraph.didExceedMaxLines(),
        unresolvedGlyphs,
        lines: lines.map((line) => ({
          start: line.startIndex,
          end: line.endIndex,
          baseline: line.baseline,
          height: line.height,
          bounds: {
            x: line.left,
            y: line.baseline - line.ascent,
            width: line.width,
            height: line.ascent + line.descent,
          },
          metrics: {
            hardBreak: line.isHardBreak,
            ascent: line.ascent,
            descent: line.descent,
            // Skia's TextLine::getMetrics uses the same run metric for both fields.
            unscaledAscent: line.ascent,
            height: line.height,
            width: line.width,
            left: line.left,
            baseline: line.baseline,
            lineNumber: line.lineNumber,
          },
        })),
        placeholderBoxes: placeholderBoxes.map((box) =>
          freezeTextRect({
            x: box.rect[0]!,
            y: box.rect[1]!,
            width: box.rect[2]! - box.rect[0]!,
            height: box.rect[3]! - box.rect[1]!,
          }),
        ),
        placeholderDirections: placeholderBoxes.map((box) =>
          box.dir === this.ck.TextDirection.RTL ? 'rtl' : 'ltr',
        ),
      });
      const key = resourceKey(resource),
        entry: Entry = {
          layout,
          // Another width of the same text may have been laid out since.
          get paragraph() {
            return shared.at(width);
          },
          fonts,
          paintResources,
          hyphens,
        };
      const registration = this.textBudget!.registration(layout, snapshot);
      registry.register(
        { ...resource, kind: 'paragraph' },
        () => {
          try {
            shared.owners--;
            shaped = shared;
            retireParagraphs();
          } catch (error) {
            this.textFailed = true;
            this.uncertainText.push(shared);
            throw error;
          }
          cache.forget(cacheKey, layout);
          this.paragraphs.delete(key);
          this.resourceRetired?.(key);
          const errors: unknown[] = [];
          for (const cleanup of [() => entry.paintResources.dispose(), () => entry.fonts.release()])
            try {
              cleanup();
            } catch (error) {
              this.textFailed = true;
              errors.push(error);
            }
          if (errors.length)
            throw new AggregateError(errors, 'Web paragraph dependency retirement failed');
        },
        registration,
      );
      admitted = true;
      shared.owners++;
      if (shared.key !== undefined) this.shaped.set(shared.key, shared);
      this.paragraphs.set(key, entry);
      try {
        registry.bindResource(layout.resource);
        cache.remember(cacheKey, layout, registration.cost, request?.transient !== true);
      } catch (error) {
        registry.releaseProducer(resource);
        throw error;
      }
      return layout;
    } catch (error) {
      if (admitted) throw error;
      const errors = [error];
      let retired = uncertainTemporary.length === 0;
      for (const cleanup of [retireParagraphs, () => builder?.delete(), releaseTemporary])
        try {
          cleanup();
        } catch (failure) {
          retired = false;
          errors.push(failure);
        }
      if (retired) {
        for (const cleanup of [() => paintResources?.dispose(), () => fonts.release()])
          try {
            cleanup();
          } catch (failure) {
            this.textFailed = true;
            errors.push(failure);
          }
      } else {
        this.textFailed = true;
        this.uncertainText.push({
          shaped,
          builder,
          fonts,
          paintResources,
          uncertainTemporary,
        });
      }
      if (errors.length === 1) throw error;
      throw new AggregateError(errors, 'Web paragraph construction/retirement failed');
    }
  }
  private entry(layout: TextLayout) {
    this.ensureOpen();
    const entry = this.paragraphs.get(resourceKey(layout.resource));
    if (entry?.layout !== layout || !this.registry?.hasInitialProducer(layout.resource))
      throw new Error('Stale/foreign web paragraph');
    return entry;
  }
  range(layout: TextLayout, start: number, end: number) {
    textRange(layout, start, end);
    return Object.freeze(
      this.entry(layout)
        .paragraph.getRectsForRange(
          start,
          end,
          this.ck.RectHeightStyle.Tight,
          this.ck.RectWidthStyle.Tight,
        )
        .map((value) =>
          freezeTextRect({
            x: value.rect[0]!,
            y: value.rect[1]!,
            width: value.rect[2]! - value.rect[0]!,
            height: value.rect[3]! - value.rect[1]!,
          }),
        ),
    );
  }
  boxes(
    layout: TextLayout,
    start: number,
    end: number,
    { heightStyle = 'tight', widthStyle = 'tight' }: TextBoxQuery = {},
  ): readonly TextBoxGeometry[] {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < 0 ||
      start > 0xffffffff ||
      end > 0xffffffff
    )
      throw new Error('Text box range is outside Uint32 ABI');
    const height = {
        tight: this.ck.RectHeightStyle.Tight,
        max: this.ck.RectHeightStyle.Max,
        includeLineSpacingMiddle: this.ck.RectHeightStyle.IncludeLineSpacingMiddle,
        includeLineSpacingTop: this.ck.RectHeightStyle.IncludeLineSpacingTop,
        includeLineSpacingBottom: this.ck.RectHeightStyle.IncludeLineSpacingBottom,
        strut: this.ck.RectHeightStyle.Strut,
      }[heightStyle],
      width = { tight: this.ck.RectWidthStyle.Tight, max: this.ck.RectWidthStyle.Max }[widthStyle];
    if (!height || !width) throw new Error('Unknown text box height/width style');
    return Object.freeze(
      this.entry(layout)
        .paragraph.getRectsForRange(start, end, height, width)
        .map((value) =>
          Object.freeze({
            rect: freezeTextRect({
              x: value.rect[0]!,
              y: value.rect[1]!,
              width: value.rect[2]! - value.rect[0]!,
              height: value.rect[3]! - value.rect[1]!,
            }),
            direction:
              value.dir === this.ck.TextDirection.RTL ? ('rtl' as const) : ('ltr' as const),
          }),
        ),
    );
  }
  closestGlyph(layout: TextLayout, x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Nonfinite paragraph hit');
    const glyph = this.entry(layout).paragraph.getClosestGlyphInfoAtCoordinate(x, y);
    if (!glyph) return null;
    const bounds = glyph.graphemeLayoutBounds,
      range = glyph.graphemeClusterTextRange;
    textRange(layout, range.start, range.end);
    return Object.freeze({
      start: range.start,
      end: range.end,
      direction: glyph.dir === this.ck.TextDirection.RTL ? ('rtl' as const) : ('ltr' as const),
      bounds: freezeTextRect({
        x: bounds[0]!,
        y: bounds[1]!,
        width: bounds[2]! - bounds[0]!,
        height: bounds[3]! - bounds[1]!,
      }),
    });
  }
  hit(layout: TextLayout, x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Nonfinite paragraph hit');
    const paragraph = this.entry(layout).paragraph,
      hit = paragraph.getGlyphPositionAtCoordinate(x, y),
      glyph = paragraph.getClosestGlyphInfoAtCoordinate(x, y),
      bounds = glyph?.graphemeLayoutBounds,
      range = glyph?.graphemeClusterTextRange;
    return Object.freeze({
      position: hit.pos,
      affinity:
        hit.affinity === this.ck.Affinity.Upstream
          ? ('upstream' as const)
          : ('downstream' as const),
      ...(glyph && bounds && range && !glyph.isEllipsis
        ? {
            start: range.start,
            end: range.end,
            direction:
              glyph.dir === this.ck.TextDirection.RTL ? ('rtl' as const) : ('ltr' as const),
            bounds: freezeTextRect({
              x: bounds[0]!,
              y: bounds[1]!,
              width: bounds[2]! - bounds[0]!,
              height: bounds[3]! - bounds[1]!,
            }),
          }
        : {}),
    });
  }
  glyphAt(layout: TextLayout, offset: number) {
    const paragraph = this.entry(layout).paragraph;
    if (!Number.isInteger(offset) || offset < 0 || offset > layout.input.text.length)
      throw new Error('Glyph offset outside UTF16 body');
    const glyph = paragraph.getGlyphInfoAt(offset);
    if (!glyph) return null;
    const bounds = glyph.graphemeLayoutBounds,
      range = glyph.graphemeClusterTextRange;
    textRange(layout, range.start, range.end);
    return Object.freeze({
      start: range.start,
      end: range.end,
      bounds: freezeTextRect({
        x: bounds[0]!,
        y: bounds[1]!,
        width: bounds[2]! - bounds[0]!,
        height: bounds[3]! - bounds[1]!,
      }),
      direction: glyph.dir === this.ck.TextDirection.RTL ? ('rtl' as const) : ('ltr' as const),
      isEllipsis: glyph.isEllipsis,
    });
  }
  lineNumberAt(layout: TextLayout, offset: number): number | null {
    const paragraph = this.entry(layout).paragraph,
      text = layout.input.text;
    invariant(
      Number.isInteger(offset) && offset >= 0 && offset <= 0xffffffff,
      'invalid-line-offset',
      'Line offset outside Uint32 ABI',
    );
    if (offset >= text.length) return null;
    // CanvasKit 0.42 binds the UTF-8 SkParagraph lookup.
    let bytes = 0;
    for (let unit = 0; unit < offset;) {
      const scalar = text.codePointAt(unit)!;
      if (scalar > 0xffff && unit + 1 === offset) break;
      bytes += scalar <= 0x7f ? 1 : scalar <= 0x7ff ? 2 : scalar <= 0xffff ? 3 : 4;
      unit += scalar > 0xffff ? 2 : 1;
    }
    const result = paragraph.getLineNumberAt(bytes);
    invariant(
      Number.isInteger(result) && result >= -1 && result < layout.lines.length,
      'invalid-line-number',
      'Malformed engine line number',
    );
    return result < 0 ? null : result;
  }
  wordBoundary(layout: TextLayout, offset: number) {
    const paragraph = this.entry(layout).paragraph;
    if (!Number.isInteger(offset) || offset < 0 || offset > 0xffffffff)
      throw new Error('Word offset outside Uint32 ABI');
    const range = paragraph.getWordBoundary(offset);
    textRange(layout, range.start, range.end);
    return Object.freeze({ start: range.start, end: range.end });
  }
  updateMetrics(metrics: WebSurfaceMetrics): void {
    this.ensureOpen();
    this.metrics = metrics;
  }
  /** Install the display context after worker selection or fallback. */
  useDisplayCanvas(canvas: WebSkiaCanvas): void {
    this.ensureOpen();
    if (this.display) throw new Error('Web Skia display already installed');
    this.closeAuxiliary();
    const display = new WebSkiaSurface(this.ck, canvas, this.options);
    display.prepare();
    this.display = display;
  }
  prepareDisplay(): number | undefined {
    this.ensureOpen();
    if (!this.display) throw new Error('Web Skia display is absent');
    return readGpuCacheLimit(this.display.prepare());
  }
  releaseDisplayCanvas(canvas: WebSkiaCanvas): void {
    const entry = this.platformDisplays.get(canvas);
    if (!entry) return;
    entry.state = 'retiring';
    this.collectPlatformDisplays();
  }
  /** Keep the context available for the next composition after its fences retire. */
  parkDisplayCanvas(canvas: WebSkiaCanvas): boolean {
    const entry = this.platformDisplays.get(canvas);
    if (!entry || entry.state === 'retiring' || entry.surface.contextLost) return false;
    entry.state = 'parking';
    this.collectPlatformDisplays();
    return true;
  }
  private collectPlatformDisplays(): void {
    for (const [canvas, entry] of this.platformDisplays) {
      if (entry.state !== 'parking' && entry.state !== 'retiring') continue;
      if (
        [...this.pending.values()].some(({ fences }) =>
          fences.some(({ surface }) => surface === entry.surface),
        )
      )
        continue;
      if (entry.state === 'parking') {
        entry.surface.park();
        entry.state = 'parked';
      } else {
        this.platformDisplays.delete(canvas);
        entry.surface.reset(this.lost, true);
      }
    }
  }
  private rasterContext() {
    if (this.display) return this.display.prepare();
    if (!this.auxiliary) {
      if (typeof this.canvas !== 'function') throw new Error('Missing Web rasterization canvas');
      const canvas = this.canvas(),
        surface = new WebSkiaSurface(this.ck, canvas, { preserveDrawingBuffer: false }),
        auxiliary = {
          surface,
          lost: false,
          stop() {
            canvas.removeEventListener('webglcontextlost', lost);
            canvas.removeEventListener('webglcontextrestored', restored);
          },
        };
      const lost = (event: Event) => {
        event.preventDefault();
        auxiliary.lost = true;
        this.retirePictures();
        surface.reset(true);
      };
      const restored = () => {
        auxiliary.lost = false;
      };
      canvas.addEventListener('webglcontextlost', lost);
      canvas.addEventListener('webglcontextrestored', restored);
      this.auxiliary = auxiliary;
    }
    if (this.auxiliary.lost) throw new Error('Web rasterization auxiliary context lost');
    return this.auxiliary.surface.prepare();
  }
  private closeAuxiliary(): void {
    const auxiliary = this.auxiliary;
    if (!auxiliary) return;
    this.retirePictures();
    auxiliary.stop();
    auxiliary.surface.reset(auxiliary.lost, true);
    this.auxiliary = undefined;
  }
  /** Copy just the app pixels needed by the Windows compositor, in device coordinates. */
  rasterPlatformView(frame: PaintFrame, range: PlatformViewDrawRange, bounds: Rect): Uint8Array {
    const { x, y, width, height } = bounds;
    const context = this.cpuRasterization ? undefined : this.rasterContext();
    const info = {
      width,
      height,
      colorType: this.ck.ColorType.RGBA_8888,
      alphaType: this.ck.AlphaType.Premul,
      colorSpace: this.ck.ColorSpace.SRGB,
    };
    const surface = context
      ? this.ck.MakeRenderTarget(context, info)
      : this.ck.MakeSurface(width, height);
    if (!surface) throw new Error('Native backdrop drawing surface unavailable');
    try {
      const canvas = surface.getCanvas();
      canvas.translate(-x, -y);
      const commands = platformViewDrawCommands(frame.commands, range);
      // CPU replay cannot run an effect written for WebGL2. Its SkSL fallback is a stand-in,
      // so such a range is refused instead of drawn with the stand-in.
      const gpuOnly = context ? undefined : refuseWebGL2Backdrop;
      this.replay.draw(canvas, frame, frame.token.metrics.scale, commands, surface, 0, gpuOnly);
      surface.flush();
      const pixels = canvas.readPixels(0, 0, info);
      if (!(pixels instanceof Uint8Array) || pixels.byteLength !== width * height * 4)
        throw new Error('Native backdrop drawing readback failed');
      return pixels;
    } finally {
      if (context) surface.delete();
      else surface.dispose();
    }
  }
  canBuildFrame(): boolean {
    return (
      !!this.display &&
      !this.closed &&
      !this.lost &&
      !this.failed &&
      this.visible &&
      this.pending.size < 2
    );
  }
  submit(
    frame: PaintFrame,
    lease: ResourceLease,
    diagnostics?: FrameDiagnostics,
    composition?: WebDisplayComposition,
  ): SubmitResult {
    if (this.closed) return { status: 'rejected', reason: 'closed' };
    if (!this.metrics || !isCurrent(frame, this.owner, this.metrics))
      return { status: 'rejected', reason: 'stale' };
    if (!this.metrics.physicalWidth || !this.metrics.physicalHeight)
      return { status: 'rejected', reason: 'zero-size' };
    if (frame.estimatedBytes > 512 * 1024) return { status: 'rejected', reason: 'oversize' };
    if (!this.canBuildFrame() || this.pending.has(frame.token.sequence)) {
      return { status: 'rejected', reason: 'busy' };
    }
    const displays =
      composition?.layers.map(({ canvas, range }) => {
        const commands = platformViewDrawCommands(frame.commands, range);
        let entry = this.platformDisplays.get(canvas);
        if (!entry) {
          const surface = new WebSkiaSurface(this.ck, canvas, this.options);
          surface.prepare();
          this.platformDisplays.set(canvas, (entry = { surface, state: 'active' }));
        }
        if (entry.state === 'retiring') throw new Error('Platform view display canvas has retired');
        entry.state = 'active';
        return { surface: entry.surface, commands };
      }) ?? [];
    displays.push({
      surface: this.display!,
      commands: composition
        ? platformViewDrawCommands(frame.commands, composition.background)
        : frame.commands,
    });
    const fences: Pending['fences'][number][] = [];
    try {
      for (const { surface, commands } of displays) {
        const fence = surface.submit(
          frame,
          (canvas, scale, target) =>
            this.replay.draw(canvas, frame, scale, commands, target, 0, surface.renderBackdrop),
          surface === this.display ? diagnostics : undefined,
          this.metrics,
        );
        fences.push({ surface, fence });
      }
    } catch (error) {
      const lost = displays.some(({ surface }) => surface.contextLost);
      if (composition || lost) {
        // Some surfaces may already have submitted. Complete their reads before
        // the caller retries the unsplit frame with the same resource lease.
        for (const { surface } of displays) surface.finish();
        for (const { surface, fence } of fences) surface.release(fence);
      }
      if (lost) {
        this.lose();
        return { status: 'rejected', reason: 'busy' };
      }
      throw error;
    }
    lease.transfer();
    this.pending.set(frame.token.sequence, { fences, lease, started: performance.now() });
    this.events.accepted(frame.token.sequence, frame.token);
    this.schedule();
    return { status: 'accepted', submission: frame.token.sequence };
  }
  private schedule() {
    if (this.timer !== undefined || this.closed || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pollCompletedFrames();
    }, 5);
  }
  /** Reclaim signaled slots before a browser frame, even if its timer has not run. */
  pollCompletedFrames(): void {
    if (this.closed || this.lost || this.failed || !this.pending.size) return;
    for (const [id, pending] of this.pending) {
      const statuses = pending.fences.map(({ surface, fence }) =>
        surface.poll(fence, pending.started),
      );
      // The drawing context can be lost before the canvas event reaches the host.
      if (statuses.includes('lost')) {
        this.lose();
        return;
      }
      const failed = statuses.includes('failed');
      if (statuses.every((status) => status === 'signaled')) {
        this.pending.delete(id);
        for (const { surface, fence } of pending.fences) surface.release(fence);
        try {
          pending.lease.returnBy('renderer');
        } finally {
          this.events.retired(id, 'gpu-retired');
          this.collectPlatformDisplays();
        }
      } else if (failed || statuses.includes('timeout')) {
        this.failed = true;
        this.events.failed(
          id,
          failed
            ? 'WebGL fence failed; lease retained until owned drain'
            : 'WebGL fence timeout; lease retained until owned drain',
        );
      }
    }
    if (this.failed || !this.pending.size) this.clearTimer();
    else this.schedule();
  }
  setVisible(value: boolean) {
    this.visible = value;
  }
  lose() {
    if (this.closed || this.lost) return;
    this.lost = true;
    this.clearTimer();
    this.retirePictures();
    this.retireFrameNative();
    this.runtimePrograms.clear();
    for (const { surface } of this.platformDisplays.values()) {
      surface.finish();
      surface.reset(true);
    }
    this.display?.reset(true);
    this.releasePending('discarded');
    this.collectPlatformDisplays();
  }
  restore() {
    this.ensureOpen();
    this.lost = false;
    this.failed = false;
  }
  private clearTimer() {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
  private releasePending(result: 'discarded' | 'drained') {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      if (!this.lost) for (const { surface, fence } of pending.fences) surface.release(fence);
      try {
        pending.lease.returnBy('renderer');
      } finally {
        this.events.retired(id, result);
      }
    }
  }
  private ensureOpen() {
    if (this.runtimePrograms.retirementError) throw this.runtimePrograms.retirementError;
    if (this.unconfirmedPicture) throw this.unconfirmedPicture;
    if (this.closed) throw new Error('Web Skia library closed');
  }
  dispose(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    let resolve!: () => void, reject!: (error: unknown) => void;
    const closing = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    this.closePromise = closing;
    this.closed = true;
    try {
      this.replay.dispose();
      this.events.stop();
      this.clearTimer();
      if (this.runtimePrograms.retirementError) throw this.runtimePrograms.retirementError;
      if (this.unconfirmedPicture) throw this.unconfirmedPicture;
      this.retirePictures();
      if (!this.lost) this.display?.finish();
      if (!this.lost) for (const { surface } of this.platformDisplays.values()) surface.finish();
      this.releasePending('drained');
      this.retireFrameNative();
      this.runtimePrograms.dispose();
      this.display?.reset(this.lost, true);
      for (const { surface } of this.platformDisplays.values()) surface.reset(this.lost, true);
      this.platformDisplays.clear();
      this.closeAuxiliary();
      this.events.drain();
      resolve();
    } catch (error) {
      reject(error);
    }
    return closing;
  }
}

/**
 * What a renderer that draws by itself takes from CanvasKit. None of it needs a display
 * surface: fonts, layout, hit testing, decoding, pictures and captures keep working when the
 * page has no WebGL2.
 */
export type WebResourceService = Pick<
  WebSkiaLibrary,
  | 'registerFont'
  | 'layout'
  | 'hit'
  | 'range'
  | 'instantiateImageCodec'
  | 'decode'
  | 'contains'
  | 'framePictureBackend'
  | 'rasterize'
  | 'retirePictures'
  | 'resourceSource'
  | 'setResourceRetirementListener'
  | 'imagePixels'
  | 'paragraphRaster'
  | 'useCpuRasterization'
>;
