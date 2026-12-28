// SPDX-License-Identifier: BSD-3-Clause
import type { AssetRef } from '@urivf/core/foundation/assets';
import { invariant } from '@urivf/core/foundation/errors';
import type { ResourceRegistry } from '@urivf/core/hosting/resources';
import type { ResolvedAsset } from '@urivf/core/hosting/services';
import {
  ParagraphFontCatalog,
  ParagraphFontProviders,
  registerTextFontRevision,
} from '@urivf/core/hosting/text-fonts';
import type { FontProviderLease } from '@urivf/core/hosting/text-fonts';
import { TextLayoutBudget } from '@urivf/core/hosting/text-layout-budget';
import { TextLayoutCache } from '@urivf/core/hosting/text-layout-cache';
import { TextPaintResources } from '@urivf/core/hosting/text-paints';
import { resourceKey } from '@urivf/core/ui/frame';
import { freezeTextInput, freezeTextLayout, freezeTextRect, textRange } from '@urivf/core/ui/text';
import type {
  ResourceId,
  TextBoxGeometry,
  TextBoxQuery,
  TextClusterInfo,
  TextGlyphInfo,
  TextHit,
  TextLayout,
  TextLayoutInput,
  TextLayoutRequest,
  TextLayoutService,
  TextRangeBounds,
  ViewOwner,
} from '@urivf/core/ui/types';
import type {
  EngineGrapheme,
  EngineResources,
  EngineTextBox,
} from '@urivf/core/hosting/engine-module';
import type { WebEngine } from './engine.ts';
import { textSpec } from './text-spec.ts';

/** Fonts one view may hold, and the bytes of one font file. */
const fontCount = 64;
const fontBytes = 16 * 1024 * 1024;

interface Font {
  readonly resource: ResourceId;
  readonly family: string;
  readonly sourceBytes: number;
  /** The font's identity in the store. */
  readonly stored: number;
}

/** A text shaped once, which every width of the same text, styles and fonts is broken from. */
interface Shaped {
  readonly key: string | undefined;
  readonly stored: number;
  readonly unresolved: number;
  owners: number;
}

interface Entry {
  readonly layout: TextLayout;
  /** The paragraph's identity in the store. */
  readonly stored: number;
}

/** Where a surface takes a paragraph from: the view's store and the paragraph's identity in it. */
export interface EngineParagraphSource {
  readonly resources: EngineResources;
  readonly stored: number;
}

const direction = (box: EngineTextBox) => (box.rtl ? ('rtl' as const) : ('ltr' as const));
const rect = ({ x, y, width, height }: EngineTextBox) => freezeTextRect({ x, y, width, height });

function failed(errors: unknown[], message: string): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, message);
}

/**
 * Text and fonts of one view. Fonts, shaped texts and paragraphs live in the store of the
 * renderer's module, beside the view's images: a text is laid out there once, and the queries of
 * this service and what a surface draws read that one layout. A surface takes a paragraph from
 * the store by identity, so no glyph crosses from Wasm to JavaScript.
 *
 * The catalog, the layout cache and the memory budget are core's, as for CanvasKit: a text is
 * shaped once for its styles and fonts and broken into lines once for each width, and a font
 * registered later starts a new catalog, which lays texts out again.
 */
export class EngineTextService implements TextLayoutService {
  onMissingGlyphs: ((codePoints: readonly number[]) => void) | undefined;
  private registry: ResourceRegistry | undefined;
  private catalog: ParagraphFontCatalog<Font> | undefined;
  private cache: TextLayoutCache<Font> | undefined;
  private budget: TextLayoutBudget | undefined;
  private providers: ParagraphFontProviders<Font, number> | undefined;
  private readonly fonts = new Map<string, Font>();
  private readonly paragraphs = new Map<string, Entry>();
  private readonly shaped = new Map<string, Shaped>();
  private readonly shaping = { builds: 0, reuses: 0, relayouts: 0 };
  private retired: ((key: string) => void) | undefined;
  private fontRevision = 0;
  /** The last identity given to a font, font set, shaped text or paragraph of the store. */
  private stored = 0;
  private failure = false;
  private closed = false;

  /**
   * `store` gives the store of the view, and throws where the module did not start. `images`
   * gives the identity there of an image a text paint samples.
   */
  constructor(
    private readonly engine: Pick<WebEngine, 'name' | 'textInks'>,
    private readonly owner: ViewOwner,
    private readonly store: () => EngineResources,
    private readonly images: (resource: ResourceId) => number,
  ) {}

  bind(registry: ResourceRegistry): void {
    if (this.registry) throw new Error(`The ${this.engine.name} text registry is already bound`);
    this.registry = registry;
    registerTextFontRevision(this, () => this.fontRevision);
    const catalog = (this.catalog = new ParagraphFontCatalog(registry));
    this.budget = new TextLayoutBudget(registry);
    // One font set of the store for each catalog live paragraphs were laid out with.
    this.providers = new ParagraphFontProviders(registry, catalog, (fonts) => {
      const set = this.identity();
      this.store().openFontSet(
        set,
        fonts.map((font) => font.source.stored),
      );
      return { provider: set, retire: () => this.release((store) => store.closeFontSet(set)) };
    });
  }

  private open(): ResourceRegistry {
    if (this.closed) throw new Error(`The text of the ${this.engine.name} view is closed`);
    if (!this.registry) throw new Error(`The ${this.engine.name} text registry is not bound`);
    return this.registry;
  }

  private identity(): number {
    if (this.stored >= 0xffffffff) throw new Error(`${this.engine.name} text identity budget`);
    return ++this.stored;
  }

  private allocate(registry: ResourceRegistry): ResourceId {
    const prefix = `${this.owner.id}:${this.owner.generation}:paragraph`;
    let resource: ResourceId;
    do resource = registry.allocateId(prefix);
    while (this.paragraphs.has(resourceKey(resource)) || this.fonts.has(resourceKey(resource)));
    return resource;
  }

  /** Lets go of something in the store, unless the store went with the view. */
  private release(action: (store: EngineResources) => void): void {
    if (!this.closed) action(this.store());
  }

  /** Registers a face under `family` and returns its font resource. */
  registerFont(family: string, bytes: Uint8Array): ResourceId {
    return this.addFont(family, bytes, false)!;
  }

  /** Registers a face for glyphs no other font has. False when its family is already held. */
  registerFallbackFont(family: string | undefined, bytes: Uint8Array): boolean {
    return this.addFont(family, bytes, true) !== undefined;
  }

  private addFont(
    family: string | undefined,
    bytes: Uint8Array,
    fallback: boolean,
  ): ResourceId | undefined {
    const registry = this.open();
    if (!bytes.length || bytes.length > fontBytes) throw new Error('Invalid font byte length');
    if (fallback && [...this.fonts.values()].some((font) => font.family === family)) return;
    if (this.fonts.size >= fontCount) throw new Error('Web font count budget');
    const resource = registry.allocateId(`${this.owner.id}:${fallback ? 'fallback-font' : 'font'}`);
    const retire = this.restoreFont(resource, family, bytes);
    try {
      registry.register({ ...resource, kind: 'font' }, retire);
    } catch (error) {
      retire();
      throw error;
    }
    // Texts laid out before this font may now find glyphs: core lays them out again.
    ++this.fontRevision;
    return registry.captureResource(resource);
  }

  /** Keeps a font file under `resource`. The family is the file's own when none is given. */
  private restoreFont(
    resource: ResourceId,
    family: string | undefined,
    bytes: Uint8Array,
  ): () => void {
    const key = resourceKey(resource);
    if (this.fonts.has(key) || this.paragraphs.has(key)) throw new Error('Duplicate web resource');
    const stored = this.identity(),
      named = this.store().addFont(stored, bytes, family || undefined);
    this.fonts.set(key, { resource, family: named, sourceBytes: bytes.length, stored });
    return () => {
      if (!this.fonts.delete(key)) return;
      const errors: unknown[] = [];
      // Texts shaped with the font, and frames that draw them, keep its bytes.
      for (const step of [
        () => this.release((store) => store.releaseFont(stored)),
        () => this.retired?.(key),
      ])
        try {
          step();
        } catch (error) {
          errors.push(error);
        }
      failed(errors, `${this.engine.name} font retirement failed`);
    };
  }

  /**
   * Decodes a declared font asset into the resource its descriptor names. An app resolves its
   * assets before the view binds a registry, so this needs none.
   */
  decodeFont(asset: AssetRef & { fontFamily?: string }, bytes: Uint8Array): ResolvedAsset {
    if (this.closed) throw new Error(`The text of the ${this.engine.name} view is closed`);
    if (this.fonts.size >= fontCount) throw new Error('Web font count budget');
    if (!bytes.length || bytes.length > fontBytes) throw new Error('Invalid font byte length');
    const resource = { id: asset.id, generation: 1 };
    return {
      descriptor: {
        ...resource,
        kind: asset.kind,
        asset: Object.freeze({ id: asset.id, kind: asset.kind, sha256: asset.sha256 }),
      },
      retire: this.restoreFont(resource, asset.fontFamily, bytes),
    };
  }

  fontFamily(resource: ResourceId): string {
    const registry = this.open(),
      font = this.fonts.get(resourceKey(resource));
    if (!font || !registry.has(resource)) throw new Error('Stale font resource');
    return font.family;
  }

  layout(
    input: TextLayoutInput,
    request?: TextLayoutRequest,
    fontResources?: readonly ResourceId[],
  ): TextLayout {
    const registry = this.open();
    if (this.failure) throw new Error(`${this.engine.name} paragraph retirement failed`);
    const snapshot = freezeTextInput(input),
      font = this.fonts.get(resourceKey(snapshot.font));
    if (!font || !registry.has(snapshot.font)) throw new Error('Stale font resource');
    const sources = fontResources
      ? fontResources.map((resource) => {
          const source = this.fonts.get(resourceKey(resource));
          if (!source || !registry.has(resource)) throw new Error('Stale paragraph catalog font');
          return source;
        })
      : this.fonts.values();
    const catalog = this.catalog!.capture(sources),
      cache = (this.cache ??= new TextLayoutCache(registry, this.catalog!)),
      cacheKey = cache.key(snapshot, catalog),
      cached = cache.reuse(cacheKey, (retained) =>
        this.budget!.admit(snapshot, request, retained, cache),
      );
    // The same text, styles, fonts and width: nothing is laid out again.
    if (cached) return cached;
    const primary = catalog.fonts.find((value) => value.source === font)?.family;
    if (primary === undefined)
      throw new Error('Primary paragraph font is not in the captured catalog');
    const fonts: FontProviderLease<Font, number> = this.providers!.acquire(snapshot.font, catalog),
      shapeKey = cache.shapeKey(cacheKey, snapshot, catalog),
      store = this.store();
    let shaped = shapeKey === undefined ? undefined : this.shaped.get(shapeKey),
      paints: TextPaintResources | undefined,
      paragraph: number | undefined,
      admitted = false;
    /** Lets go of the shaped text unless another width of it is still laid out. */
    const dropShaped = () => {
      const value = shaped;
      if (!value || value.owners > 0) return;
      shaped = undefined;
      if (value.key !== undefined && this.shaped.get(value.key) === value)
        this.shaped.delete(value.key);
      this.release((held) => held.releaseShaped(value.stored));
    };
    try {
      paints = new TextPaintResources(registry, snapshot);
      if (shaped) this.shaping.reuses++;
      else {
        const inks = this.engine.textInks(this.images),
          { strings, numbers } = textSpec(snapshot, primary, fonts.families, inks),
          stored = this.identity(),
          missing = store.shapeText(
            stored,
            fonts.provider,
            snapshot.text,
            strings,
            numbers,
            inks.paints(),
          );
        shaped = { key: shapeKey, stored, unresolved: missing.length, owners: 0 };
        this.shaping.builds++;
        if (missing.length) this.onMissingGlyphs?.([...missing]);
      }
      const shared = shaped;
      // A new width of a shaped text breaks its lines again and shapes nothing.
      if (shared.owners) this.shaping.relayouts++;
      const identity = (paragraph = this.identity()),
        geometry = store.layoutParagraph(identity, shared.stored, snapshot.width),
        resource = this.allocate(registry),
        layout = freezeTextLayout(resource, snapshot, {
          width: snapshot.width,
          height: geometry.height,
          alphabeticBaseline: geometry.alphabeticBaseline,
          ideographicBaseline: geometry.ideographicBaseline,
          minIntrinsicWidth: geometry.minIntrinsicWidth,
          maxIntrinsicWidth: geometry.maxIntrinsicWidth,
          longestLine: geometry.longestLine,
          overflow: geometry.overflow,
          unresolvedGlyphs: shared.unresolved,
          lines: geometry.lines.map((line, lineNumber) => ({
            start: line.start,
            end: line.end,
            baseline: line.baseline,
            height: line.height,
            bounds: {
              x: line.left,
              y: line.baseline - line.ascent,
              width: line.width,
              height: line.ascent + line.descent,
            },
            metrics: {
              hardBreak: line.hardBreak,
              ascent: line.ascent,
              descent: line.descent,
              unscaledAscent: line.ascent,
              height: line.height,
              width: line.width,
              left: line.left,
              baseline: line.baseline,
              lineNumber,
            },
          })),
          placeholderBoxes: geometry.placeholders.map(rect),
          placeholderDirections: geometry.placeholders.map(direction),
        }),
        key = resourceKey(resource),
        registration = this.budget!.registration(layout, snapshot),
        held = paints;
      registry.register(
        { ...resource, kind: 'paragraph' },
        () => {
          const errors: unknown[] = [];
          shared.owners--;
          shaped = shared;
          for (const step of [
            dropShaped,
            // Surfaces that hold the paragraph, and frames that draw it, keep it.
            () => this.release((store) => store.releaseParagraph(identity)),
          ])
            try {
              step();
            } catch (error) {
              this.failure = true;
              errors.push(error);
            }
          cache.forget(cacheKey, layout);
          this.paragraphs.delete(key);
          for (const step of [
            () => this.retired?.(key),
            () => held.dispose(),
            () => fonts.release(),
          ])
            try {
              step();
            } catch (error) {
              this.failure = true;
              errors.push(error);
            }
          failed(errors, `${this.engine.name} paragraph retirement failed`);
        },
        registration,
      );
      admitted = true;
      shared.owners++;
      if (shared.key !== undefined) this.shaped.set(shared.key, shared);
      this.paragraphs.set(key, { layout, stored: identity });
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
      for (const step of [
        () => paragraph !== undefined && this.release((held) => held.releaseParagraph(paragraph!)),
        dropShaped,
        () => paints?.dispose(),
        () => fonts.release(),
      ])
        try {
          step();
        } catch (cleanup) {
          this.failure = true;
          errors.push(cleanup);
        }
      if (errors.length === 1) throw error;
      throw new AggregateError(
        errors,
        `${this.engine.name} paragraph construction and retirement failed`,
      );
    }
  }

  private entry(layout: TextLayout): Entry {
    const registry = this.open(),
      entry = this.paragraphs.get(resourceKey(layout.resource));
    if (entry?.layout !== layout || !registry.hasInitialProducer(layout.resource))
      throw new Error('Stale/foreign web paragraph');
    return entry;
  }

  private boxesOf(
    layout: TextLayout,
    start: number,
    end: number,
    height: number,
    widest: boolean,
  ): EngineTextBox[] {
    const { stored } = this.entry(layout);
    return this.store().paragraphBoxes(stored, start, end, height, widest);
  }

  range(layout: TextLayout, start: number, end: number) {
    textRange(layout, start, end);
    return Object.freeze(this.boxesOf(layout, start, end, 0, false).map(rect));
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
    // The module tells the text's own box and the strut apart from the line's box, which is
    // what every other height style gives here.
    const height = {
        tight: 0,
        max: 1,
        includeLineSpacingMiddle: 2,
        includeLineSpacingTop: 3,
        includeLineSpacingBottom: 4,
        strut: 5,
      }[heightStyle],
      widest = { tight: false, max: true }[widthStyle];
    if (height === undefined || widest === undefined)
      throw new Error('Unknown text box height/width style');
    return Object.freeze(
      this.boxesOf(layout, start, end, height, widest).map((box) =>
        Object.freeze({ rect: rect(box), direction: direction(box) }),
      ),
    );
  }

  private cluster(layout: TextLayout, { start, end, bounds }: EngineGrapheme): TextClusterInfo {
    textRange(layout, start, end);
    return { start, end, direction: direction(bounds), bounds: rect(bounds) };
  }

  closestGlyph(layout: TextLayout, x: number, y: number): TextClusterInfo | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Nonfinite paragraph hit');
    const { grapheme } = this.store().paragraphPosition(this.entry(layout).stored, x, y);
    return grapheme ? Object.freeze(this.cluster(layout, grapheme)) : null;
  }

  hit(layout: TextLayout, x: number, y: number): TextHit {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Nonfinite paragraph hit');
    const { offset, upstream, grapheme } = this.store().paragraphPosition(
      this.entry(layout).stored,
      x,
      y,
    );
    return Object.freeze({
      position: offset,
      affinity: upstream ? ('upstream' as const) : ('downstream' as const),
      // The nearest position may be beside an ellipsis, which holds no text to hit.
      ...(grapheme && !grapheme.ellipsis ? this.cluster(layout, grapheme) : {}),
    });
  }

  glyphAt(layout: TextLayout, offset: number): TextGlyphInfo | null {
    const { stored } = this.entry(layout);
    if (!Number.isInteger(offset) || offset < 0 || offset > layout.input.text.length)
      throw new Error('Glyph offset outside UTF16 body');
    const grapheme = this.store().paragraphGrapheme(stored, offset);
    return grapheme
      ? Object.freeze({ ...this.cluster(layout, grapheme), isEllipsis: grapheme.ellipsis })
      : null;
  }

  lineNumberAt(layout: TextLayout, offset: number): number | null {
    const { stored } = this.entry(layout);
    invariant(
      Number.isInteger(offset) && offset >= 0 && offset <= 0xffffffff,
      'invalid-line-offset',
      'Line offset outside Uint32 ABI',
    );
    if (offset >= layout.input.text.length) return null;
    const line = this.store().paragraphLine(stored, offset);
    invariant(
      Number.isInteger(line) && line >= -1 && line < layout.lines.length,
      'invalid-line-number',
      'Malformed engine line number',
    );
    return line < 0 ? null : line;
  }

  wordBoundary(layout: TextLayout, offset: number): TextRangeBounds {
    const { stored } = this.entry(layout);
    if (!Number.isInteger(offset) || offset < 0 || offset > 0xffffffff)
      throw new Error('Word offset outside Uint32 ABI');
    const { start, end } = this.store().paragraphWord(stored, offset);
    textRange(layout, start, end);
    return Object.freeze({ start, end });
  }

  /** The kind of a font or paragraph this holds. Throws for any other resource. */
  kindOf(resource: ResourceId): 'font' | 'paragraph' {
    const key = resourceKey(resource);
    if (this.paragraphs.has(key)) return 'paragraph';
    if (this.fonts.has(key)) return 'font';
    throw new Error(`${this.engine.name} resource retired or unknown`);
  }

  /** What a surface registers a paragraph from. */
  source(resource: ResourceId): EngineParagraphSource {
    const entry = this.paragraphs.get(resourceKey(resource));
    if (!entry || this.closed) throw new Error(`${this.engine.name} paragraph retired`);
    return { resources: this.store(), stored: entry.stored };
  }

  setRetirementListener(listener: ((key: string) => void) | undefined): void {
    this.retired = listener;
  }

  /** Paragraphs, shaped texts and font sets the view holds, and how often it shaped. */
  get stats() {
    const values = [...this.paragraphs.values()],
      registry = this.registry;
    const producers = values.reduce(
        (sum, entry) => sum + (registry?.initialProducerCount(entry.layout.resource) ?? 0),
        0,
      ),
      live = values.filter((entry) => registry?.hasInitialProducer(entry.layout.resource)).length;
    return Object.freeze({
      cache: this.cache?.debugStats,
      paragraphs: values.length,
      shaped: this.shaped.size,
      shaping: { ...this.shaping },
      producers,
      retainedOnly: values.length - live,
      fontProviders: this.providers?.debugProviderCount ?? 0,
      fontProviderSourceBytes: this.providers?.debugSourceBytes ?? 0,
      failed: this.failure,
    });
  }

  /**
   * Closes the text. The store goes with the view's resources, and with it every font, shaped
   * text and paragraph; a layout still held retires later through its owner.
   */
  dispose(): void {
    this.closed = true;
    this.onMissingGlyphs = undefined;
    this.retired = undefined;
  }
}
