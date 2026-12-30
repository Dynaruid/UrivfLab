// SPDX-License-Identifier: BSD-3-Clause
// Text of a view's resource store: fonts, sets of fonts, shaped texts and the paragraphs frames
// draw. SkParagraph of skia-wasm lays a text out, as CanvasKit's does for the Ganesh renderer
// (`engine/skia-web/src/text-style.ts` and `library.ts`). A text is shaped once for its styles
// and fonts, and one shaped text serves every width it is broken into. Offsets in and out are
// UTF-16.
//
// The store keeps what the view gave it: font files, the description of a text, the paints of
// its styles. Skia's objects are made of those on the instance that asks, so a view keeps its
// text when a device, and the instance with it, is lost. What a layout measured stays as it was
// read; only queries and drawing need the objects again.
//
// The paragraph functions of skia-wasm 0.3.0 tell less than SkParagraph knows. What they leave
// out is worked out here from what they do tell, each as its comment says:
// - the direction of a box and the side of a position, from where Skia's own hit test puts
//   the points beside it;
// - boxes as high as the line or the strut, from the measures of the lines;
// - the code points no font draws, from the character maps of the fonts Skia matches;
// - words, from the word breaks of the platform.
import { graphemeBoundaries } from '@urivf/core/foundation/grapheme-boundaries';
import type {
  EngineGrapheme,
  EngineParagraphGeometry,
  EngineParagraphLine,
  EngineTextBox,
} from '@urivf/core/hosting/engine-module';
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import { rgba } from './paint.ts';
import type { StoredImage } from './resources.ts';
import type { Skia } from './skia.ts';

const headerFields = 16;
const styleFields = 24;
const placeholderFields = 6;
const softHyphen = '\u00ad';

/** A description of a text that is not one the SDK writes. */
export class SpecError extends Error {}

function refuse(reason: string): never {
  throw new SpecError(reason);
}

interface Shadow {
  readonly color: number;
  readonly dx: number;
  readonly dy: number;
  readonly sigma: number;
}

/** One text style of a paragraph, as the SDK resolved it. */
export interface Style {
  /** Straight ARGB, as is `background`, which is zero for none. */
  readonly color: number;
  readonly background: number;
  readonly size: number;
  readonly weight: number;
  readonly italic: boolean;
  readonly letterSpacing: number;
  readonly wordSpacing: number;
  /** The line height as a multiple of the font size. */
  readonly height: number | undefined;
  readonly halfLeading: boolean;
  /** Bits: 1 underline, 2 overline, 4 line through. */
  readonly decoration: number;
  readonly decorationColor: number | undefined;
  readonly decorationThickness: number;
  /** 0 solid, 1 double, 2 dotted, 3 dashed, 4 wavy. */
  readonly decorationStyle: number;
  readonly locale: string | undefined;
  readonly families: readonly string[];
  readonly features: readonly (readonly [string, number])[];
  readonly variations: readonly (readonly [string, number])[];
  readonly shadows: readonly Shadow[];
  /**
   * The style's place among those with paints of their own: the text's paints hold its
   * foreground at twice this, and its background after it.
   */
  readonly paints: number | undefined;
  readonly ideographic: boolean;
}

interface Placeholder {
  /** The UTF-16 offset of the object character it stands for. */
  readonly offset: number;
  readonly width: number;
  readonly height: number;
  /** 0 baseline, 1 above baseline, 2 below baseline, 3 top, 4 bottom, 5 middle. */
  readonly alignment: number;
  readonly ideographic: boolean;
  readonly baselineOffset: number;
}

/** A text and everything that decides its shape (`text-spec.ts` of the SDK). */
export interface Spec {
  readonly text: string;
  readonly rtl: boolean;
  /** 0 left, 1 right, 2 center, 3 justify, 4 start, 5 end. */
  readonly align: number;
  /** Zero for no limit. */
  readonly maxLines: number;
  readonly ellipsis: string | undefined;
  readonly hyphensHidden: boolean;
  /** Bit 0: the first line keeps its font ascent; bit 1: the last line its font descent. */
  readonly heightBehavior: number;
  readonly strut:
    | { readonly style: number; readonly leading: number; readonly force: boolean }
    | undefined;
  /** The width the text is laid out at first, infinite for no limit. */
  readonly width: number;
  readonly styles: readonly Style[];
  /** A style and the UTF-16 offset its run ends before, in text order, covering the text. */
  readonly runs: readonly (readonly [number, number])[];
  readonly placeholders: readonly Placeholder[];
}

function integer(value: number | undefined, limit: number, what: string): number {
  if (value !== undefined && value >= 0 && Number.isInteger(value) && value <= limit) return value;
  return refuse(what);
}

const color = (value: number | undefined): number =>
  integer(value, 0xffffffff, 'a color is not 32 bits');

/** `count` groups of `each` numbers from `offset`. */
function list(values: Float64Array, offset: number, count: number, each: number): Float64Array {
  const from = integer(offset, values.length, 'a list starts outside its values');
  const groups = integer(count, values.length, 'a list ends outside its values');
  if (from + groups * each > values.length) refuse('a list ends outside its values');
  return values.subarray(from, from + groups * each);
}

function readStyle(
  fields: Float64Array,
  extras: Float64Array,
  string: (index: number) => string | undefined,
): Style {
  const at = (index: number): number => fields[index]!;
  if ([2, 3, 5, 6, 11].some((index) => !Number.isFinite(at(index))))
    refuse('a style holds a number that is not one');
  const tagged = (offset: number, count: number): [string, number][] => {
    const tags: [string, number][] = [],
      pairs = list(extras, offset, count, 2);
    for (let index = 0; index < pairs.length; index += 2) {
      const tag = string(pairs[index]!);
      if (tag !== undefined) tags.push([tag, pairs[index + 1]!]);
    }
    return tags;
  };
  const families: string[] = [];
  for (const index of list(extras, at(14), at(15), 1)) {
    const family = string(index);
    if (family !== undefined) families.push(family);
  }
  const shadows: Shadow[] = [],
    shadowed = list(extras, at(20), at(21), 4);
  for (let index = 0; index < shadowed.length; index += 4)
    shadows.push({
      color: color(shadowed[index]),
      dx: shadowed[index + 1]!,
      dy: shadowed[index + 2]!,
      sigma: shadowed[index + 3]!,
    });
  return {
    color: color(at(0)),
    background: color(at(1)),
    size: at(2),
    weight: Math.trunc(at(3)),
    italic: at(4) !== 0,
    letterSpacing: at(5),
    wordSpacing: at(6),
    height: Number.isNaN(at(7)) ? undefined : at(7),
    halfLeading: at(8) !== 0,
    decoration: integer(at(9), 7, 'unknown decoration'),
    decorationColor: Number.isNaN(at(10)) ? undefined : color(at(10)),
    decorationThickness: at(11),
    decorationStyle: integer(at(12), 4, 'unknown decoration style'),
    locale: string(at(13)),
    families,
    features: tagged(at(16), at(17)).map(([tag, value]) => [tag, Math.trunc(value)] as const),
    variations: tagged(at(18), at(19)),
    shadows,
    paints: Number.isNaN(at(22)) ? undefined : integer(at(22), 4096, 'too many text paints'),
    ideographic: at(23) !== 0,
  };
}

const highSurrogate = (unit: number): boolean => (unit & 0xfc00) === 0xd800;
const lowSurrogate = (unit: number): boolean => (unit & 0xfc00) === 0xdc00;

/**
 * Reads the text, the strings its styles name and `numbers`: a header, the styles, the runs,
 * the placeholders and the lists the styles point into.
 */
export function parseSpec(text: string, strings: readonly string[], numbers: Float64Array): Spec {
  if (numbers.length < headerFields) refuse('the header ends early');
  const header = (index: number): number => numbers[index]!;
  const string = (index: number): string | undefined =>
    index < 0 ? undefined : strings[integer(index, strings.length - 1, 'a string is missing')];
  const styleCount = integer(header(9), 4096, 'too many styles'),
    runCount = integer(header(10), 1 << 20, 'too many runs'),
    placeholderCount = integer(header(11), 1 << 20, 'too many placeholders');
  const runsAt = headerFields + styleCount * styleFields,
    placeholdersAt = runsAt + runCount * 2,
    extrasAt = placeholdersAt + placeholderCount * placeholderFields;
  if (extrasAt > numbers.length) refuse('the lists are missing');
  const extras = numbers.subarray(extrasAt);
  const styles: Style[] = [];
  for (let at = headerFields; at < runsAt; at += styleFields)
    styles.push(readStyle(numbers.subarray(at, at + styleFields), extras, string));
  if (!styles.length) refuse('a text needs a style');
  const named = (value: number | undefined): number =>
    integer(value, styles.length - 1, 'a style is missing');
  /** A UTF-16 offset of the text. A low surrogate has its pair's. */
  const unit = (value: number | undefined): number => {
    const at = integer(value, text.length, 'an offset is outside the text');
    return at > 0 &&
      at < text.length &&
      lowSurrogate(text.charCodeAt(at)) &&
      highSurrogate(text.charCodeAt(at - 1))
      ? at - 1
      : at;
  };

  const runs: [number, number][] = [];
  let covered = 0;
  for (let at = runsAt; at < placeholdersAt; at += 2) {
    const end = unit(numbers[at + 1]);
    if (end < covered) refuse('the runs are out of order');
    if (end > covered) {
      runs.push([named(numbers[at]), end]);
      covered = end;
    }
  }
  if (covered < text.length) runs.push([0, text.length]);

  const placeholders: Placeholder[] = [];
  for (let at = placeholdersAt; at < extrasAt; at += placeholderFields) {
    const offset = unit(numbers[at]);
    if (text[offset] !== '\ufffc' || (placeholders.at(-1)?.offset ?? -1) >= offset)
      refuse('a placeholder is not at an object character');
    placeholders.push({
      offset,
      width: Math.max(0, numbers[at + 1]!),
      height: Math.max(0, numbers[at + 2]!),
      alignment: integer(numbers[at + 3], 5, 'unknown placeholder alignment'),
      ideographic: numbers[at + 4] !== 0,
      baselineOffset: numbers[at + 5]!,
    });
  }
  const ellipsis = string(header(3));
  return {
    text,
    rtl: header(0) !== 0,
    align: integer(header(1), 5, 'unknown alignment'),
    maxLines: integer(header(2), 0xffffffff, 'too many lines'),
    ellipsis: ellipsis || undefined,
    hyphensHidden: header(4) !== 0,
    heightBehavior: integer(header(5), 3, 'unknown height behavior'),
    strut:
      header(6) < 0
        ? undefined
        : { style: named(header(6)), leading: header(7), force: header(8) !== 0 },
    width: Number.isNaN(header(12)) ? Infinity : Math.fround(header(12)),
    styles,
    runs,
    placeholders,
  };
}

/** The style of the character at a UTF-16 offset. */
function styleAt(spec: Spec, offset: number): number {
  for (const [style, end] of spec.runs) if (offset < end) return style;
  return spec.runs.at(-1)?.[0] ?? 0;
}

// ---- Styles as the paragraph builder of skia-wasm reads them: floats, a tag and then its
// values until tag 0, and the strings the tags take in their order (`rn_paragraph.cpp`).

class Stream {
  readonly floats: number[] = [];
  readonly strings: string[] = [];
}

function fontStyle(out: Stream, tag: number, style: Style): void {
  // Weight, width (5 is normal) and slant (1 is italic).
  out.floats.push(tag, style.weight, 5, style.italic ? 1 : 0);
}

function families(out: Stream, tag: number, style: Style): void {
  out.floats.push(tag, style.families.length);
  out.strings.push(...style.families);
}

function textStyle(out: Stream, style: Style): void {
  const { floats, strings } = out;
  floats.push(2, ...rgba(style.color));
  if (style.background !== 0) floats.push(1, ...rgba(style.background));
  floats.push(10, style.size);
  if (style.letterSpacing !== 0) floats.push(15, style.letterSpacing);
  if (style.wordSpacing !== 0) floats.push(16, style.wordSpacing);
  if (style.height !== undefined) floats.push(13, style.height);
  floats.push(14, style.halfLeading ? 1 : 0);
  floats.push(3, style.decoration, 6, style.decorationStyle);
  if (style.decorationThickness !== 0) floats.push(5, style.decorationThickness);
  if (style.decorationColor !== undefined) floats.push(4, ...rgba(style.decorationColor));
  if (style.locale !== undefined) {
    floats.push(17);
    strings.push(style.locale);
  }
  families(out, 7, style);
  floats.push(19, style.ideographic ? 1 : 0);
  fontStyle(out, 11, style);
  if (style.shadows.length) {
    floats.push(18, style.shadows.length);
    for (const shadow of style.shadows)
      floats.push(...rgba(shadow.color), shadow.dx, shadow.dy, shadow.sigma);
  }
  if (style.features.length) {
    floats.push(8, style.features.length);
    for (const [name, value] of style.features) {
      floats.push(value);
      strings.push(name);
    }
  }
  if (style.variations.length) {
    floats.push(9, style.variations.length);
    for (const [axis, value] of style.variations) {
      floats.push(value);
      strings.push(axis);
    }
  }
  floats.push(0);
}

function strutStyle(out: Stream, spec: Spec, strut: NonNullable<Spec['strut']>): void {
  const style = spec.styles[strut.style]!,
    { floats } = out;
  families(out, 2, style);
  fontStyle(out, 3, style);
  floats.push(4, style.size);
  if (style.height !== undefined) floats.push(5, style.height);
  floats.push(6, style.halfLeading ? 1 : 0);
  if (strut.leading !== 0) floats.push(7, strut.leading);
  floats.push(1, 1, 8, strut.force ? 1 : 0, 0);
}

/**
 * The style of the paragraph. A mark of the text set by itself has no strut and starts at the
 * left; everything else of the paragraph it keeps, as it does for the Ganesh renderer.
 */
function paragraphStyle(spec: Spec, strut: Spec['strut'], align: number): Stream {
  const out = new Stream(),
    { floats, strings } = out;
  // Hinting off.
  floats.push(1, 1);
  if (spec.ellipsis !== undefined) {
    floats.push(2);
    strings.push(spec.ellipsis);
  }
  // The direction is 0 for right to left.
  floats.push(6, align, 7, spec.rtl ? 0 : 1, 10);
  textStyle(out, spec.styles[0]!);
  if (strut) {
    floats.push(9);
    strutStyle(out, spec, strut);
  }
  if (spec.maxLines !== 0) floats.push(4, spec.maxLines);
  // Tabs are replaced by spaces.
  floats.push(8, spec.heightBehavior, 5, 1, 0);
  return out;
}

/** The native paints of the styles that name paints: the foreground and the background. */
export type InkPairs = readonly (readonly [number, number])[];

function startBuilder(skia: Skia, style: Stream, provider: number): number {
  const { m } = skia;
  const pointer = m._sk_rn_paragraph_builder_new(
    skia.floats(style.floats),
    skia.string(style.strings.join('\0')).pointer,
    provider,
  );
  return skia.own('builder', pointer, 'paragraph builder', 'text-spec');
}

function pushStyle(skia: Skia, builder: number, style: Style, pairs: InkPairs | undefined): void {
  const out = new Stream();
  textStyle(out, style);
  // A style with paints gives both, as CanvasKit takes them.
  const pair = style.paints === undefined ? undefined : pairs?.[style.paints];
  const pushed = skia.m._sk_rn_paragraph_builder_push(
    builder,
    skia.floats(out.floats),
    skia.string(out.strings.join('\0')).pointer,
    pair?.[0] ?? 0,
    pair?.[1] ?? 0,
  );
  if (!pushed) skia.fail('text-spec', 'Skia read no text style');
}

function finish(skia: Skia, builder: number): number {
  try {
    return skia.own(
      'paragraph',
      skia.m._sk_rn_paragraph_builder_build(builder),
      'paragraph',
      'text-spec',
    );
  } finally {
    skia.drop(builder);
  }
}

/** The text with its styles and placeholders, not yet laid out. */
function build(skia: Skia, spec: Spec, provider: number, pairs: InkPairs | undefined): number {
  const { m } = skia,
    { text } = spec;
  skia.reset();
  const builder = startBuilder(skia, paragraphStyle(spec, spec.strut, spec.align), provider);
  try {
    let cursor = 0,
      next = 0;
    for (const [style, end] of spec.runs) {
      pushStyle(skia, builder, spec.styles[style]!, pairs);
      while (cursor < end) {
        const placeholder = spec.placeholders[next];
        const stop = placeholder ? Math.min(placeholder.offset, end) : end;
        if (cursor < stop) {
          const piece = skia.string(text.slice(cursor, stop));
          m._sk_rn_paragraph_builder_add_text(builder, piece.pointer, piece.length);
          cursor = stop;
          continue;
        }
        if (!placeholder) break;
        m._sk_rn_paragraph_builder_add_placeholder(
          builder,
          placeholder.width,
          placeholder.height,
          placeholder.alignment,
          placeholder.ideographic ? 1 : 0,
          placeholder.baselineOffset,
        );
        next++;
        // Skia puts the object character in itself.
        cursor++;
      }
      m._sk_rn_paragraph_builder_pop(builder);
    }
  } catch (error) {
    skia.drop(builder);
    throw error;
  }
  return finish(skia, builder);
}

/** `mark` alone, in one style of the text and without its strut. */
function buildMark(
  skia: Skia,
  spec: Spec,
  provider: number,
  style: number,
  mark: string,
  pairs: InkPairs | undefined,
): number {
  skia.reset();
  const builder = startBuilder(skia, paragraphStyle(spec, undefined, 0), provider);
  try {
    pushStyle(skia, builder, spec.styles[style]!, pairs);
    const piece = skia.string(mark);
    skia.m._sk_rn_paragraph_builder_add_text(builder, piece.pointer, piece.length);
  } catch (error) {
    skia.drop(builder);
    throw error;
  }
  return finish(skia, builder);
}

// ---- What the store keeps. A thing is held by the store and by what was made of it, and
// gives up Skia's objects when the last holder lets go.

abstract class Held {
  private holders = 1;

  retain(): this {
    this.holders++;
    return this;
  }

  release(): void {
    if (--this.holders === 0) this.dispose();
  }

  protected abstract dispose(): void;
}

/** A font file, and the typeface of it on the instance that asked last. */
export class Font extends Held {
  private native: { readonly skia: Skia; readonly typeface: number } | undefined;

  constructor(
    readonly bytes: Uint8Array,
    public family: string,
  ) {
    super();
  }

  /** The typeface, or zero where Skia reads no font in the bytes. */
  typeface(skia: Skia): number {
    if (this.native?.skia === skia) return this.native.typeface;
    this.forget();
    const memory = skia.bytes(this.bytes);
    let typeface: number;
    try {
      typeface = skia.m._sk_typeface_from_data(memory, this.bytes.byteLength);
    } finally {
      skia.drop(memory);
    }
    if (!typeface) return 0;
    this.native = { skia, typeface: skia.own('ref', typeface, 'typeface', 'text-font') };
    return typeface;
  }

  private forget(): void {
    const native = this.native;
    this.native = undefined;
    native?.skia.drop(native.typeface);
  }

  protected dispose(): void {
    this.forget();
  }
}

/** The fonts of one catalog, each under its family. A text keeps the set it was shaped with. */
export class FontSet extends Held {
  private native: { readonly skia: Skia; readonly provider: number } | undefined;

  constructor(readonly fonts: readonly Font[]) {
    super();
    for (const font of fonts) font.retain();
  }

  /** Skia's font manager of the set: families are looked up in it and nowhere else. */
  provider(skia: Skia): number {
    if (this.native?.skia === skia) return this.native.provider;
    this.forget();
    const { m } = skia;
    const provider = skia.own(
      'ref',
      m._sk_typeface_font_provider_new(),
      'font provider',
      'text-font',
    );
    this.native = { skia, provider };
    for (const font of this.fonts) {
      const typeface = font.typeface(skia);
      skia.reset();
      if (typeface)
        m._sk_typeface_font_provider_register(provider, typeface, skia.string(font.family).pointer);
    }
    return provider;
  }

  /**
   * The typefaces Skia shapes a style with, in the order it tries them: the closest face of
   * each family the set holds (`FontCollection::findTypefaces`). The caller gives them up.
   */
  typefaces(skia: Skia, style: Style): number[] {
    const { m } = skia,
      provider = this.provider(skia),
      found: number[] = [];
    for (const family of style.families) {
      skia.reset();
      const typeface = m._sk_font_mgr_match_family_style(
        provider,
        skia.string(family).pointer,
        style.weight,
        5,
        style.italic ? 1 : 0,
      );
      if (typeface) found.push(skia.own('ref', typeface, 'typeface', 'text-font'));
    }
    return found;
  }

  private forget(): void {
    const native = this.native;
    this.native = undefined;
    native?.skia.drop(native.provider);
  }

  protected dispose(): void {
    this.forget();
    for (const font of this.fonts) font.release();
  }
}

/** A paragraph of Skia's on one instance, and the marks drawn beside it. */
export class NativeText {
  readonly paragraph: number;
  private width: number | undefined;
  private readonly hyphens = new Map<number, number>();
  private strutProbe: { readonly ascent: number; readonly descent: number } | undefined;

  constructor(
    readonly skia: Skia,
    private readonly shaped: Shaped,
    private readonly pairs: InkPairs | undefined,
  ) {
    this.paragraph = build(skia, shaped.spec, shaped.set.provider(skia), pairs);
  }

  /**
   * The paragraph broken into lines `width` wide. Skia breaks at the whole number under the
   * width it is given (see `Paragraph`), so the width is a whole number or infinite.
   */
  at(width: number): number {
    if (!Object.is(this.width, width)) {
      this.skia.m._sk_rn_paragraph_layout(this.paragraph, width);
      this.width = width;
    }
    return this.paragraph;
  }

  /** A `-` in a style of the text, shown where a line breaks at a soft hyphen. */
  hyphen(style: number): number {
    let glyph = this.hyphens.get(style);
    if (glyph === undefined) {
      const { skia, shaped } = this;
      glyph = buildMark(skia, shaped.spec, shaped.set.provider(skia), style, '-', this.pairs);
      this.hyphens.set(style, glyph);
      skia.m._sk_rn_paragraph_layout(glyph, Infinity);
      if (!shaped.hyphens.has(style)) {
        const measured = skia.paragraphMeasures(glyph);
        shaped.hyphens.set(style, { width: measured.longest, baseline: measured.alphabetic });
      }
    }
    return glyph;
  }

  /**
   * The ascent and descent of the strut, as Skia works them out of its font. A paragraph
   * without text whose strut is forced measures exactly these: its alphabetic baseline is the
   * ascent and its ideographic one their sum (`ParagraphImpl::computeEmptyMetrics`).
   */
  strut(): { readonly ascent: number; readonly descent: number } {
    if (this.strutProbe) return this.strutProbe;
    const { skia, shaped } = this,
      { spec } = shaped;
    const provider = shaped.set.provider(skia);
    skia.reset();
    const style = paragraphStyle(spec, { ...spec.strut!, leading: 0, force: true }, 0);
    const empty = finish(skia, startBuilder(skia, style, provider));
    try {
      skia.m._sk_rn_paragraph_layout(empty, Infinity);
      const measured = skia.paragraphMeasures(empty);
      return (this.strutProbe = {
        ascent: measured.alphabetic,
        descent: measured.ideographic - measured.alphabetic,
      });
    } finally {
      skia.drop(empty);
    }
  }

  dispose(): void {
    const { skia } = this;
    for (const glyph of this.hyphens.values()) skia.drop(glyph);
    this.hyphens.clear();
    skia.drop(this.paragraph);
  }
}

/**
 * The control characters of skia-wasm's SkUnicode, which Skia counts as drawn whatever glyph
 * a font gives them (`SkUnicodeHardCodedCharProperties::isControl` of Skia m158).
 */
const controls: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x0600, 0x0605],
  [0x061c, 0x061c],
  [0x06dd, 0x06dd],
  [0x070f, 0x070f],
  [0x0890, 0x0891],
  [0x08e2, 0x08e2],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0x110bd, 0x110bd],
  [0x110cd, 0x110cd],
  [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0001, 0xe0001],
  [0xe0020, 0xe007f],
];
/** Characters HarfBuzz shapes to nothing where a font has no glyph for them. */
const ignorable = /\p{Default_Ignorable_Code_Point}/u;

function drawnWithoutGlyph(point: number): boolean {
  for (const [first, last] of controls) {
    if (point < first) break;
    if (point <= last) return true;
  }
  return ignorable.test(String.fromCodePoint(point));
}

/** The place of `TextAlign::kJustify`. */
const justified = 3;

/** A run of glyphs on a line. */
interface Piece {
  readonly line: number;
  readonly x: number;
  readonly width: number;
  /** Whether it holds the glyph of no character. */
  readonly missing: boolean;
  /** Its font's ascent above the baseline, descent under it, and the gap it asks between lines. */
  ascent: number;
  descent: number;
  leading: number;
}

/** The runs of a paragraph that is laid out, line by line and from left to right in each. */
function visit(skia: Skia, paragraph: number): Piece[] {
  const { m } = skia;
  const pointer = m._sk_rn_paragraph_visit(paragraph);
  const heap = m.HEAPF32;
  const pieces: Piece[] = [];
  let at = pointer >> 2;
  for (let entry = heap[at++]!; entry > 0; entry--) {
    const line = heap[at++]!;
    // The other entry closes a line.
    if (heap[at++] === 0) continue;
    const count = heap[at]!,
      x = heap[at + 1]!,
      width = heap[at + 3]!;
    at += 6;
    // Where the run would start, and from there to its first glyph on this line.
    const first = count > 0 ? heap[at + 1]! : 0;
    let missing = false;
    for (let glyph = 0; glyph < count; glyph++, at += 8) missing ||= heap[at] === 0;
    pieces.push({ line, x: x + first, width, missing, ascent: 0, descent: 0, leading: 0 });
  }
  // The visit made a font for each run, which the caller owns.
  const fonts = m._sk_rn_paragraph_visit_fonts() >> 2;
  for (const piece of pieces) {
    const font = m.HEAPU32[fonts + pieces.indexOf(piece)]!;
    const metrics = m._sk_font_metrics(font) >> 2;
    // Skia's ascent is a negative number.
    piece.ascent = -m.HEAPF32[metrics]!;
    piece.descent = m.HEAPF32[metrics + 1]!;
    piece.leading = m.HEAPF32[metrics + 2]!;
    m._sk_font_delete(font);
  }
  return pieces;
}

const hangul = /\p{Script=Hangul}/u;
/** Letters, digits and connectors of UAX #29: what a letter makes one word with. */
const wordLetter =
  /[\p{Script=Hangul}\p{Nd}\p{Pc}]|(?![\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}])\p{Alphabetic}/u;
const letter = /\p{L}/u;

/**
 * The word breaks of a text, as the ICU of CanvasKit gives them. The platform's are the start:
 * `Intl.Segmenter` follows the same rules of UAX #29 and words Chinese, Japanese and Thai by
 * a dictionary. CanvasKit carries the ICU of Chromium, which differs in two things from the ICU
 * Node and other browsers carry, and both are put right here so a text has the same words
 * wherever it is laid out:
 *
 * - Hangul makes one word with the letter, digit or connector beside it, and with a letter past
 *   an apostrophe or a middle dot, where a dictionary parts Hangul from every other script.
 * - A full stop or a colon between two letters parts them.
 */
function wordBreaks(text: string): number[] {
  const breaks = new Set<number>([text.length]);
  for (const { index } of new Intl.Segmenter('en', { granularity: 'word' }).segment(text))
    breaks.add(index);
  const before = (at: number): string => {
    const start = at > 1 && lowSurrogate(text.charCodeAt(at - 1)) ? at - 2 : at - 1;
    return start < 0 ? '' : text.slice(start, at);
  };
  const after = (at: number): string =>
    at >= text.length ? '' : String.fromCodePoint(text.codePointAt(at)!);
  for (let at = 1; at < text.length; at++) {
    const left = before(at),
      right = after(at);
    if (
      wordLetter.test(left) &&
      wordLetter.test(right) &&
      (hangul.test(left) || hangul.test(right))
    )
      breaks.delete(at);
    const next = after(at + 1);
    if (!letter.test(left) || !letter.test(next)) continue;
    if (right === '.' || right === ':') {
      breaks.add(at);
      breaks.add(at + 1);
    } else if (
      (right === "'" || right === '\u2019' || right === '\u00b7') &&
      (hangul.test(left) || hangul.test(next))
    ) {
      breaks.delete(at);
      breaks.delete(at + 1);
    }
  }
  return [...breaks].sort((a, b) => a - b);
}

/** What the SDK reports of a mark set beside the text. */
interface Mark {
  readonly width: number;
  readonly baseline: number;
}

/** A text shaped once, and its paragraph on the instance that asked last. */
export class Shaped extends Held {
  /** By style. */
  readonly hyphens = new Map<number, Mark>();
  unresolved = new Uint32Array(0);
  private layout: NativeText | undefined;
  private breaks: readonly number[] | undefined;
  private words: number[] | undefined;

  constructor(
    readonly spec: Spec,
    readonly set: FontSet,
    /** The paints its styles draw with: for each that names any, a foreground and a background. */
    readonly paints: readonly PaintSnapshot[] | undefined,
    /** The UTF-8 length of the text. */
    readonly bytes: number,
    /**
     * The images its paints sample, by the name the paints give them: the rows the view's
     * store held when the text was shaped, which stay the text's when the store lets go.
     */
    readonly images: ReadonlyMap<string, StoredImage> = new Map(),
  ) {
    super();
    set.retain();
  }

  /** The paragraph layouts and queries read, with the colors of its styles alone. */
  native(skia: Skia): NativeText {
    if (this.layout?.skia !== skia) {
      this.layout?.dispose();
      this.layout = undefined;
      this.layout = new NativeText(skia, this, undefined);
    }
    return this.layout;
  }

  /** A paragraph of its own for a surface that draws the text with `pairs`. */
  inked(skia: Skia, pairs: InkPairs): NativeText {
    return new NativeText(skia, this, pairs);
  }

  /** The UTF-16 offsets between the characters read as one. */
  graphemes(): readonly number[] {
    return (this.breaks ??= graphemeBoundaries(this.spec.text));
  }

  /** The grapheme that holds a UTF-16 offset under the end of the text. */
  graphemeAt(offset: number): readonly [number, number] {
    const breaks = this.graphemes();
    let low = 0,
      high = breaks.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (breaks[middle]! <= offset) low = middle;
      else high = middle;
    }
    return [breaks[low]!, breaks[high]!];
  }

  /**
   * The word breaks of the text. SkParagraph asks its SkUnicode for them
   * (`ParagraphImpl::getWordBoundary`) and skia-wasm exports no such question, so the breaks
   * are the platform's: `Intl.Segmenter` gives those of ICU, which is what SkParagraph of the
   * Ganesh renderer asks. A browser's ICU looks Hangul up in its dictionary of Chinese and
   * Japanese words, which holds no Korean, and so parts a syllable from a letter or a digit
   * beside it. The rules both start from keep them together (UAX #29: a Hangul syllable is a
   * letter), as does the ICU of the Ganesh renderer, so those breaks are taken out.
   */
  wordBreaks(): readonly number[] {
    return (this.words ??= this.spec.text ? wordBreaks(this.spec.text) : []);
  }

  /**
   * The code points no font of the set draws, in rising order.
   *
   * SkParagraph knows them (`Paragraph::unresolvedCodepoints`) and skia-wasm does not export
   * the list. Skia shapes a text with the typefaces of its style in turn and takes a grapheme
   * as drawn by the first that gives every glyph of it; controls count as drawn
   * (`OneLineShaper::sortOutGlyphs`). The same is read here from the character maps of the
   * same typefaces, which Skia's own matching names. A font may draw a sequence its map does
   * not list by composing it; where the whole text is on the lines, the glyphs Skia placed
   * settle that: no glyph 0 among them means nothing is missing.
   */
  resolve(skia: Skia, visible: boolean): void {
    const { spec, set } = this,
      { text } = spec,
      { m } = skia;
    this.unresolved = new Uint32Array(0);
    if (!text) return;
    // Code points, and the place of each UTF-16 offset among them.
    const points: number[] = [],
      place = new Uint32Array(text.length + 1);
    for (let offset = 0; offset < text.length;) {
      const point = text.codePointAt(offset)!;
      place[offset] = points.length;
      if (point > 0xffff) place[offset + 1] = points.length;
      points.push(point);
      offset += point > 0xffff ? 2 : 1;
    }
    place[text.length] = points.length;
    const objects = new Set(spec.placeholders.map((placeholder) => placeholder.offset));
    const breaks = this.graphemes();
    const missing = new Set<number>();
    const maps = new Map<number, Uint16Array>();
    const owned: number[] = [];
    let memory = 0;
    try {
      const glyphs = (typeface: number): Uint16Array => {
        let map = maps.get(typeface);
        if (!map) {
          if (!memory) {
            memory = skia.bytes(new TextEncoder().encode(text));
            owned.push(memory);
          }
          const buffer = skia.bytes(new Uint8Array(points.length * 2));
          owned.push(buffer);
          const count = m._sk_typeface_glyphs(typeface, memory, this.bytes, buffer, points.length);
          map =
            count === points.length
              ? new Uint16Array(m.HEAPU8.slice(buffer, buffer + count * 2).buffer)
              : new Uint16Array(points.length);
          maps.set(typeface, map);
        }
        return map;
      };
      const faces = new Map<number, number[]>();
      let run = 0;
      for (let index = 0; index + 1 < breaks.length; index++) {
        const start = breaks[index]!,
          end = breaks[index + 1]!;
        if (objects.has(start)) continue;
        while (run + 1 < spec.runs.length && spec.runs[run]![1] <= start) run++;
        const style = spec.runs[run]?.[0] ?? 0;
        let typefaces = faces.get(style);
        if (!typefaces) {
          typefaces = set.typefaces(skia, spec.styles[style]!);
          owned.push(...typefaces);
          faces.set(style, typefaces);
        }
        const from = place[start]!,
          to = place[end]!;
        const drawn = typefaces.some((typeface) => {
          const map = glyphs(typeface);
          for (let at = from; at < to; at++)
            if (map[at] === 0 && !drawnWithoutGlyph(points[at]!)) return false;
          return true;
        });
        if (!drawn) for (let at = from; at < to; at++) missing.add(points[at]!);
      }
    } finally {
      for (const pointer of owned) skia.drop(pointer);
    }
    if (!missing.size) return;
    if (visible && !this.placesNoGlyph(skia)) return;
    this.unresolved = Uint32Array.from(missing).sort();
  }

  /** Whether a line of the paragraph, as it is laid out now, holds the glyph of no character. */
  private placesNoGlyph(skia: Skia): boolean {
    return visit(skia, this.native(skia).paragraph).some((piece) => piece.missing);
  }

  protected dispose(): void {
    this.layout?.dispose();
    this.layout = undefined;
    this.set.release();
  }
}

/** A line as SkParagraph measured it. */
interface Line extends EngineParagraphLine {
  /** Where its text ends without its last spaces, and with its line break. */
  readonly visibleEnd: number;
  readonly fullEnd: number;
  readonly top: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Sided = Box & { rtl: boolean };

/** How far `x` is outside a box, to either side. */
const outside = (box: Box, x: number): number => Math.max(box.x - x, x - box.x - box.width, 0);

/** A width Skia breaks lines at as it is: a whole number, or no limit. */
export const wholeWidth = (width: number): number =>
  Number.isFinite(width) ? Math.ceil(width) : width;

/** The part of the room a line leaves that is on its left, by the alignment of its text. */
function roomOnLeft(spec: Spec): number {
  switch (spec.align) {
    case 1:
      return 1;
    case 2:
      return 0.5;
    case 5:
      return spec.rtl ? 0 : 1;
    case 0:
      return 0;
    default:
      // The start, and the last line of a justified text.
      return spec.rtl ? 1 : 0;
  }
}

/** The scripts whose letters join, as `Run::isCursiveScript` of SkParagraph has them. */
const joined =
  /[\p{Script=Arabic}\p{Script=Hanifi_Rohingya}\p{Script=Mandaic}\p{Script=Mongolian}\p{Script=Nko}\p{Script=Phags_Pa}\p{Script=Syriac}]/u;
/** A character of no script of its own, which takes that of its neighbour. */
const scriptless = /[\p{Script=Common}\p{Script=Inherited}]/u;

/**
 * How far in Skia starts the line of `start` to `end` when it does not move it: half the
 * letter spacing of its first letter that is no inline widget and of no joined script.
 */
function leadingSpace(spec: Spec, start: number, end: number): number {
  const { text } = spec;
  // The script of what is before the line, for a line that starts with a space or a digit.
  let cursive: boolean | undefined;
  for (let at = start - 1; at >= 0 && cursive === undefined; at--) {
    const low = at > 0 && highSurrogate(text.charCodeAt(at - 1)) ? --at : at;
    const character = String.fromCodePoint(text.codePointAt(low)!);
    if (character !== '\ufffc' && !scriptless.test(character)) cursive = joined.test(character);
  }
  let run = 0;
  for (let at = start; at < end;) {
    const character = String.fromCodePoint(text.codePointAt(at)!);
    const here = at;
    at += character.length;
    if (character === '\ufffc') continue;
    let own = scriptless.test(character) ? cursive : (cursive = joined.test(character));
    // Nothing before it has a script: it takes that of the first letter after it.
    for (let next = at; own === undefined && next < text.length;) {
      const after = String.fromCodePoint(text.codePointAt(next)!);
      next += after.length;
      if (after !== '\ufffc' && !scriptless.test(after)) own = joined.test(after);
    }
    if (own) continue;
    while (spec.runs[run] && spec.runs[run]![1] <= here) run++;
    const style = spec.styles[spec.runs[run]?.[0] ?? 0];
    return style ? Math.fround(Math.fround(style.letterSpacing) / 2) : 0;
  }
  return 0;
}

/**
 * A shaped text broken into lines for one width.
 *
 * skia-wasm keeps the rounding SkParagraph has for earlier tests of Flutter, which the SDK
 * turns off in CanvasKit and nothing turns off here: `ParagraphImpl::layout` breaks the lines
 * at the whole number under the width it is given. A text laid out again at its own width,
 * 93.42, would be broken at 93 and lose its last word to a second line. So Skia is given the
 * whole number above the width. Where every line it makes is within the width asked for, those
 * are the lines of that width: a line is as long as fits, and what fits the wider measure and
 * the narrower is the same. Where one is wider, Skia is given the whole number under the width
 * instead, and no line is wider than was asked.
 *
 * Skia sets the lines by the width it was given, so those of a text that is centred or set
 * to the right stand `shift` to the right of where the width asked for puts them. Everything
 * Skia tells of the paragraph is moved back by that, and everything it is asked or told to
 * draw is moved forth.
 *
 * A line that leaves no room Skia does not move: it stays where its letter spacing starts it,
 * half a space in, which a line Skia moves loses. A label laid out at its own width is such a
 * line at that width and is not at the whole number above. Its one line is put where it would
 * have stayed. Lines of a longer text move together, so one of them that fills the width is
 * out by that half space.
 */
export class Paragraph extends Held {
  readonly geometry: EngineParagraphGeometry;
  private readonly lines: readonly Line[];
  /** The hyphens shown at the ends of lines: the style of each and where it stands. */
  private readonly hyphens: readonly {
    readonly style: number;
    readonly x: number;
    readonly y: number;
  }[];
  private readonly exceeded: boolean;
  private widest: number | undefined;
  private pieces: readonly (readonly Piece[])[] | undefined;
  /** The width Skia breaks the lines at. */
  private readonly laid: number;
  /** How far right of their places Skia's lines stand. */
  private readonly shift: number;

  constructor(
    readonly shaped: Shaped,
    readonly width: number,
    skia: Skia,
  ) {
    super();
    const { m } = skia,
      { spec } = shaped;
    const native = shaped.native(skia);
    let laid = wholeWidth(width),
      pointer = native.at(laid),
      values = skia.list(m._sk_rn_paragraph_line_metrics(pointer), 12);
    if (laid !== width) {
      // Skia rounds what it tells of a width to 0.01, the width asked for among it.
      let within = true;
      for (let at = 0; at < values.length; at += 12) within &&= values[at + 8]! <= width + 0.01;
      if (!within) {
        laid = Math.floor(width);
        pointer = native.at(laid);
        values = skia.list(m._sk_rn_paragraph_line_metrics(pointer), 12);
      }
    }
    const room = roomOnLeft(spec);
    let shift = laid === width ? 0 : Math.fround((laid - width) * room);
    // Justified lines are stretched and not moved. 3 is justified text.
    if (shift && values.length === 12 && spec.align !== 3) {
      const wide = values[8]!,
        left = values[9]!;
      const moved = laid > wide,
        // Skia tells a width rounded to 0.01, and the text's own width is that number.
        moves = width - wide > 0.005;
      if (moved && !moves) shift = Math.fround(left - leadingSpace(spec, values[0]!, values[1]!));
      else if (!moved) shift = moves ? Math.fround(left - (width - wide) * room) : 0;
    }
    this.laid = laid;
    this.shift = shift;
    const lines: Line[] = [];
    let top = 0;
    for (let at = 0; at < values.length; at += 12) {
      const height = values[at + 7]!;
      lines.push({
        start: values[at]!,
        end: values[at + 1]!,
        visibleEnd: values[at + 2]!,
        fullEnd: values[at + 3]!,
        hardBreak: values[at + 4] !== 0,
        ascent: values[at + 5]!,
        descent: values[at + 6]!,
        height,
        width: values[at + 8]!,
        left: shift ? Math.fround(values[at + 9]! - shift) : values[at + 9]!,
        baseline: values[at + 10]!,
        top,
      });
      top += height;
    }
    const measured = skia.paragraphMeasures(pointer, lines.length);
    const boxes = skia.list(m._sk_rn_paragraph_rects_for_placeholders(pointer), 5);
    const placeholders: EngineTextBox[] = [];
    for (let at = 0; at < boxes.length; at += 5)
      placeholders.push({
        x: shift ? Math.fround(boxes[at]! - shift) : boxes[at]!,
        y: boxes[at + 1]!,
        width: boxes[at + 2]!,
        height: boxes[at + 3]!,
        // Skia's direction is 0 for right to left.
        rtl: boxes[at + 4] === 0,
      });
    this.lines = lines;
    this.exceeded = measured.exceeded;
    // SkParagraph leaves the longest line of a text without lines at the least number there
    // is. No line is no width.
    let longest = lines.length ? measured.longest : 0;
    const hyphens: { style: number; x: number; y: number }[] = [];
    if (!spec.hyphensHidden && spec.text.includes(softHyphen)) {
      // SkParagraph breaks a line at a soft hyphen and shows none. One is drawn there, in the
      // style of the character before the break.
      const ellipsized = spec.ellipsis !== undefined && measured.exceeded;
      lines.forEach((line, index) => {
        const end = line.visibleEnd;
        if (
          end === 0 ||
          line.end === spec.text.length ||
          (ellipsized && index + 1 === lines.length) ||
          spec.text[end - 1] !== softHyphen
        )
          return;
        const style = styleAt(spec, end - 1);
        native.hyphen(style);
        const mark = shaped.hyphens.get(style)!;
        longest = Math.max(longest, line.width + mark.width);
        hyphens.push({
          style,
          x: Math.fround(spec.rtl ? line.left - mark.width : line.left + line.width),
          y: Math.fround(line.baseline - mark.baseline),
        });
      });
    }
    this.hyphens = hyphens;
    this.geometry = {
      height: measured.height,
      alphabeticBaseline: measured.alphabetic,
      ideographicBaseline: measured.ideographic,
      minIntrinsicWidth: measured.minWidth,
      maxIntrinsicWidth: measured.maxWidth,
      longestLine: longest,
      overflow: measured.exceeded,
      unresolved: shaped.unresolved.length,
      lines,
      placeholders,
    };
    shaped.retain();
  }

  /** Whether every character of the text is on a line. */
  get whole(): boolean {
    return !this.exceeded;
  }

  /** Draws the paragraph of `native`, which is of this text, and its hyphens. */
  draw(native: NativeText, canvas: number, x: number, y: number): void {
    const { m } = native.skia;
    m._sk_rn_paragraph_paint(native.at(this.laid), canvas, x - this.shift, y);
    for (const hyphen of this.hyphens)
      m._sk_rn_paragraph_paint(native.hyphen(hyphen.style), canvas, x + hyphen.x, y + hyphen.y);
  }

  private at(skia: Skia): number {
    return this.shaped.native(skia).at(this.laid);
  }

  /** The text position Skia finds at a point of the paragraph. */
  private hit(skia: Skia, x: number, y: number): number {
    return skia.m._sk_rn_paragraph_position_at(this.at(skia), x + this.shift, y);
  }

  /** The boxes Skia gives a range: each as high as its own text, and no wider. */
  private tight(skia: Skia, start: number, end: number): Box[] {
    if (!(start < end) || start > 0x7fffffff || end > 0x7fffffff) return [];
    const values = skia.list(skia.m._sk_rn_paragraph_rects_for_range(this.at(skia), start, end), 4);
    const boxes: Box[] = [],
      { shift } = this;
    for (let at = 0; at < values.length; at += 4)
      boxes.push({
        x: shift ? Math.fround(values[at]! - shift) : values[at]!,
        y: values[at + 1]!,
        width: values[at + 2]!,
        height: values[at + 3]!,
      });
    return boxes;
  }

  /** The line a height is on: the first that ends under it, or the last (as Skia hits). */
  private lineAt(y: number): Line | undefined {
    for (const line of this.lines) if (y < line.top + line.height) return line;
    return this.lines.at(-1);
  }

  /**
   * The direction of the text in a box. skia-wasm leaves out the direction SkParagraph gives a
   * box, so it is read from where Skia's hit test puts the two ends of the box: in a run left
   * to right the left end is the earlier position (`TextLine::getGlyphPositionAtCoordinate`),
   * and in one right to left the later. `undefined` where the two are the same, as for a box
   * without width.
   */
  private probe(skia: Skia, box: Box): boolean | undefined {
    if (!(box.width > 0)) return undefined;
    // Inside the first and the last grapheme, and off the edges Skia rounds.
    const inset = Math.min(box.width / 4, 0.05),
      y = box.y + box.height / 2;
    const left = this.hit(skia, box.x + inset, y),
      right = this.hit(skia, box.x + box.width - inset, y);
    return left === right ? undefined : left > right;
  }

  /**
   * The direction of a grapheme. One without width shows none, and takes that of the text
   * before it on its line, as a mark or a hidden character does in the bidirectional
   * algorithm; a line break and a line that holds nothing else take the paragraph's.
   */
  private direction(skia: Skia, start: number, box: Box): boolean {
    const probed = this.probe(skia, box);
    if (probed !== undefined) return probed;
    const { shaped } = this,
      { spec } = shaped;
    const line = this.lines[this.line(start)];
    if (line && spec.text.charCodeAt(start) >= 32)
      for (let before = start; before > line.start;) {
        const [from, to] = shaped.graphemeAt(before - 1);
        const previous = this.onLine(this.tight(skia, from, to), line)[0];
        const direction = previous && this.probe(skia, previous);
        if (direction !== undefined) return direction;
        before = from;
      }
    return spec.rtl;
  }

  /** The boxes whose middle is on a line. */
  private onLine<T extends Box>(boxes: readonly T[], line: Line): T[] {
    return boxes.filter((box) => {
      const middle = box.y + box.height / 2;
      return middle >= line.top && middle < line.top + line.height;
    });
  }

  /**
   * The measures of a line Skia keeps and does not tell (`InternalLineMetrics`): its ascent
   * above and descent under the baseline with the strut in them, its leading, and what
   * rounding its height to a whole number added on top. The baseline it does tell is the
   * bottom of the line less its descent, and without a strut the ascent and descent are those
   * of its tallest run, which it tells too.
   */
  private sizes(
    skia: Skia,
    line: Line,
  ): {
    readonly ascent: number;
    readonly leading: number;
    readonly delta: number;
  } {
    const { spec } = this.shaped;
    const descent = line.top + line.height - line.baseline;
    let ascent = line.ascent,
      leading = 0;
    if (line === this.lines[0] && (spec.heightBehavior & 1) !== 0) {
      // The first line is as high above its baseline as its fonts are, whatever height its
      // styles ask: the tops of its text's own boxes, which are the fonts' too.
      let own = -Infinity;
      for (const box of this.onLine(
        this.tight(skia, line.start, Math.max(line.fullEnd, line.end)),
        line,
      ))
        own = Math.max(own, line.baseline - box.y);
      if (own !== -Infinity) ascent = own;
    }
    if (spec.strut) {
      const strut = this.shaped.native(skia).strut(),
        gap = Math.max(0, spec.strut.leading) * spec.styles[spec.strut.style]!.size;
      if (spec.strut.force) {
        ascent = strut.ascent;
        leading = gap;
      } else ascent = Math.max(ascent, strut.ascent + gap / 2);
    }
    return { ascent, leading, delta: line.height - (descent + ascent + leading) };
  }

  /**
   * The boxes over a range. `height` is the SDK's place of a `RectHeightStyle`: 0 the text's
   * own box, 5 the strut, anything else the line. Skia gives the first; the others are made
   * of it as `TextLine::getRectsForRange` makes them.
   */
  boxes(skia: Skia, start: number, end: number, height: number, widest: boolean): EngineTextBox[] {
    const { shaped } = this,
      { spec } = shaped;
    const tight = this.tight(skia, start, end);
    // One grapheme shows its direction even where its box has no width.
    const [from, to] = start < spec.text.length ? shaped.graphemeAt(start) : [-1, -1];
    const single = from === start && to === end;
    const boxes = tight.map((box) => ({
      ...box,
      rtl: single ? this.direction(skia, start, box) : (this.probe(skia, box) ?? spec.rtl),
    }));
    if (height !== 0)
      for (const box of boxes) {
        const line = this.lineAt(box.y + box.height / 2);
        if (!line) continue;
        const sizes = this.sizes(skia, line);
        let top: number, bottom: number;
        if (height !== 5) {
          // The line, from under what rounding added to its bottom. Skia moves the box of
          // the first and last line where a style scales its line height and the box is to
          // keep that space to one side; skia-wasm does not tell how far, and the box is the
          // line's then too.
          top = line.top + sizes.delta;
          bottom = line.top + line.height;
        } else if (spec.strut && spec.styles[spec.strut.style]!.size > 0) {
          const strut = shaped.native(skia).strut(),
            baseline = line.top + sizes.leading / 2 + sizes.ascent;
          top = baseline - strut.ascent;
          bottom = baseline + strut.descent;
        } else {
          // Without a strut Skia gives the box of the run with its line height: the font's
          // ascent and descent, each with half the gap the font asks between lines, scaled
          // as `Run::calculateMetrics` scales them. The tight box is the font's ascent and
          // descent about the same baseline, rounded; the run of the line that has them
          // gives them as they are, and the gap.
          const style = spec.styles[single ? styleAt(spec, start) : this.styleOf(skia, box, line)]!;
          let ascent = line.baseline - box.y,
            descent = box.y + box.height - line.baseline;
          const run = this.runs(skia)[this.lines.indexOf(line)]!.find(
            (piece) =>
              Math.abs(piece.ascent - ascent) < 0.011 && Math.abs(piece.descent - descent) < 0.011,
          );
          if (run) {
            ascent = run.ascent + run.leading / 2;
            descent = run.descent + run.leading / 2;
          }
          const own = ascent + descent;
          if (style.height !== undefined && style.height !== 0 && own > 0) {
            const wanted = style.height * style.size;
            const first = line === this.lines[0] && (spec.heightBehavior & 1) !== 0,
              last = line === this.lines.at(-1) && (spec.heightBehavior & 2) !== 0;
            const extra = (wanted - own) / 2,
              factor = wanted / own;
            if (!first) ascent = style.halfLeading ? ascent + extra : ascent * factor;
            if (!last) descent = style.halfLeading ? descent + extra : descent * factor;
          }
          top = line.baseline - ascent;
          bottom = line.baseline + descent;
        }
        // Skia rounds what it gives.
        top = Math.round(top * 100) / 100;
        bottom = Math.round(bottom * 100) / 100;
        box.y = Math.fround(top);
        box.height = Math.fround(bottom) - box.y;
      }
    return widest ? this.widen(skia, boxes) : boxes;
  }

  /** The style of the text a box shows, which is one run of one font and size. */
  private styleOf(skia: Skia, box: Box, line: Line): number {
    const { shaped } = this,
      { spec } = shaped,
      { length } = spec.text;
    const x = box.x + box.width / 2;
    const offset = Math.min(this.hit(skia, x, box.y + box.height / 2), length);
    // The position is one end of the grapheme the middle of the box is in.
    for (const at of [offset, offset - 1]) {
      if (at < 0 || at >= length) continue;
      const [from, to] = shaped.graphemeAt(at);
      if (this.onLine(this.tight(skia, from, to), line).some((own) => outside(own, x) === 0))
        return styleAt(spec, from);
    }
    return styleAt(spec, Math.max(0, offset - 1));
  }

  /** The runs of each line, from left to right. */
  private runs(skia: Skia): readonly (readonly Piece[])[] {
    if (!this.pieces) {
      const pieces: Piece[][] = this.lines.map(() => []);
      const { shift } = this;
      for (const piece of visit(skia, this.at(skia)))
        pieces[piece.line]?.push(shift ? { ...piece, x: piece.x - shift } : piece);
      this.pieces = pieces;
    }
    return this.pieces;
  }

  /**
   * Stretches the outer boxes of each line but the last to the edges, as SkParagraph does for
   * `RectWidthStyle::kMax`. It does so each time it has added the boxes of a run
   * (`TextLine::getRectsForRange`): where the first box of the line is right to left and
   * starts inside the line, a box from the left edge of the paragraph to it goes after it, and
   * where the last is left to right and reaches the end of the line, a box from it to the
   * widest line with its last spaces goes after it. A box of a later run then joins the last
   * box only where the two still touch, so a line of several runs may show the same stretch
   * more than once. The boxes Skia gave for the text itself are taken apart into those runs
   * and put together again the same way.
   */
  private widen(skia: Skia, boxes: Sided[]): Sided[] {
    const out: Sided[] = [];
    const last = this.lines.at(-1),
      runs = this.runs(skia),
      edge = this.widestLine(skia);
    // Skia's boxes are rounded to 0.01, the runs are not.
    const slack = 0.011;
    const near = (a: number, b: number): boolean => Math.abs(a - b) < slack;
    this.lines.forEach((line, number) => {
      const own = this.onLine(boxes, line);
      if (line === last) {
        out.push(...own);
        return;
      }
      const pieces = runs[number]!,
        start = out.length;
      const shows = (box: Box, piece: Piece): boolean =>
        Math.min(box.x + box.width, piece.x + piece.width) - Math.max(box.x, piece.x) > slack;
      let next = 0,
        source = -1;
      const add = (clip: Sided, from: number): void => {
        const back = out.at(-1);
        if (
          back &&
          out.length > start &&
          source === from &&
          (near(back.x, clip.x + clip.width) || near(back.x + back.width, clip.x))
        ) {
          const right = Math.max(back.x + back.width, clip.x + clip.width);
          back.x = Math.min(back.x, clip.x);
          back.width = right - back.x;
        } else out.push(clip);
        source = from;
      };
      const stretch = (): void => {
        const left = out[start]!,
          right = out.at(-1)!,
          end = right.x + right.width;
        if (left.rtl && left.x > line.left + slack)
          out.splice(start + 1, 0, { ...left, x: 0, width: left.x });
        if (!right.rtl && end > line.left + line.width - slack && end < edge - slack)
          out.push({ ...right, x: end, width: edge - end });
      };
      /** A box no run shows is of a run of its own: one of spaces alone at the end of a line. */
      const alone = (): boolean => {
        const box = own[next];
        if (!box || pieces.some((piece) => shows(box, piece))) return false;
        add({ ...box }, next++);
        return true;
      };
      pieces.forEach((piece, index) => {
        while (alone()) stretch();
        let any = false;
        for (let box = own[next]; box && shows(box, piece); box = own[next]) {
          // The runs are those of the text without the last spaces of the line, which are of
          // the run before them: what no other run shows of the box is of this one.
          const begun = pieces.some((other, at) => at < index && shows(box!, other)),
            goesOn = pieces.some((other, at) => at > index && shows(box!, other));
          const from = begun ? Math.max(box.x, piece.x) : box.x,
            to = goesOn ? Math.min(box.x + box.width, piece.x + piece.width) : box.x + box.width;
          add({ ...box, x: from, width: to - from }, next);
          any = true;
          if (goesOn) break;
          next++;
        }
        if (any) stretch();
      });
      while (alone()) stretch();
      // What is left is of no run that was found: as Skia gave it.
      for (; next < own.length; next++) out.push(own[next]!);
    });
    for (const box of out) {
      const right = Math.fround(Math.round((box.x + box.width) * 100) / 100);
      box.x = Math.fround(Math.round(box.x * 100) / 100);
      box.width = right - box.x;
    }
    return out;
  }

  /** The width of the widest line with its last spaces. */
  private widestLine(skia: Skia): number {
    if (this.widest !== undefined) return this.widest;
    const { m } = skia,
      { shaped } = this,
      { spec } = shaped;
    const measure = (paragraph: number): number => {
      const lines = skia.list(m._sk_rn_paragraph_line_metrics(paragraph), 12);
      let widest = 0;
      for (let at = 0; at < lines.length; at += 12) {
        const end = Math.max(lines[at + 1]!, lines[at + 3]!);
        if (!(lines[at]! < end)) continue;
        const boxes = skia.list(m._sk_rn_paragraph_rects_for_range(paragraph, lines[at]!, end), 4);
        let left = Infinity,
          right = -Infinity;
        for (let box = 0; box < boxes.length; box += 4) {
          left = Math.min(left, boxes[box]!);
          right = Math.max(right, boxes[box]! + boxes[box + 2]!);
        }
        widest = Math.max(widest, right - left);
      }
      return widest;
    };
    // Skia measures the lines before it spreads the words of a justified one.
    if (spec.align !== justified) return (this.widest = measure(this.at(skia)));
    const plain = build(skia, { ...spec, align: 0 }, shaped.set.provider(skia), undefined);
    try {
      m._sk_rn_paragraph_layout(plain, this.laid);
      return (this.widest = measure(plain));
    } finally {
      skia.drop(plain);
    }
  }

  /**
   * The text position nearest a point, whether it belongs to the text before it, and the
   * grapheme there.
   *
   * Skia's hit test gives the position, and with it a side that skia-wasm leaves out. Skia
   * says a position belongs to the text before it when the point is on the far half of the
   * grapheme that ends there, and to the text after it when it is on the near half of the
   * one that starts there (`TextLine::getGlyphPositionAtCoordinate`). So the side is that of
   * the nearer of those two graphemes on the line that was hit. Where the point is on
   * neither, right of all the text of a line cut by an ellipsis, Skia answers from the
   * ellipsis: the end of the line's text, as the start of what follows.
   */
  position(
    skia: Skia,
    x: number,
    y: number,
  ): { readonly offset: number; readonly upstream: boolean; readonly grapheme?: EngineGrapheme } {
    const { shaped } = this,
      { spec } = shaped,
      { length } = spec.text;
    // Skia hits with single precision, and its boxes are of that precision too.
    x = Math.fround(x);
    y = Math.fround(y);
    let offset = this.hit(skia, x, y);
    const line = this.lineAt(y);
    let upstream = false;
    // Letters drawn as one glyph share its width by their own widths in Skia's boxes and
    // evenly in its hit test (`Cluster::sizeToChar`, `TextLine::getGlyphPositionAtCoordinate`),
    // so near the edge between two of them the hit test may give the far end of the letter
    // the point is in. The box the point is in decides, as it does for every other grapheme.
    const held = line && this.holding(skia, line, x, offset);
    const middle = held ? held.box.x + held.box.width / 2 : 0;
    let moved = false;
    if (held && Math.abs(x - middle) > 0.01) {
      const first = x < middle !== this.direction(skia, held.start, held.box),
        nearer = first ? held.start : held.end;
      if (nearer !== offset) {
        offset = nearer;
        upstream = !first;
        moved = true;
      }
    }
    if (line && offset > 0 && !moved) {
      const distance = (start: number, end: number): number => {
        let nearest = Infinity;
        for (const box of this.onLine(this.tight(skia, start, end), line))
          nearest = Math.min(nearest, outside(box, x));
        return nearest;
      };
      const before = distance(shaped.graphemeAt(offset - 1)[0], offset);
      const after = offset < length ? distance(offset, shaped.graphemeAt(offset)[1]) : Infinity;
      const cut =
        spec.ellipsis !== undefined &&
        this.exceeded &&
        line === this.lines.at(-1) &&
        offset === line.end;
      if (before < after) upstream = !(cut && before > 0);
      else if (before === after && before > 0 && before !== Infinity) {
        // The point is past both, which then end at one edge: what starts at the position
        // has no width there, as a line break has none, and Skia answers from the text
        // before it.
        upstream = true;
      } else if (before === 0 && after === 0) {
        // On the edge two graphemes share, Skia takes the one that starts at the point: the
        // later one left to right, the earlier one right to left.
        const [from] = shaped.graphemeAt(offset - 1);
        const box = this.onLine(this.tight(skia, from, offset), line)[0];
        upstream = box !== undefined && this.direction(skia, from, box);
      }
    }
    // The grapheme of the position, as `ParagraphImpl::getClosestUTF16GlyphInfoAt` finds it.
    const grapheme =
      upstream || offset < length ? this.grapheme(skia, upstream ? offset - 1 : offset) : undefined;
    return { offset, upstream, ...(grapheme ? { grapheme } : {}) };
  }

  /**
   * The grapheme about `offset` whose own box on `line` holds `x` inside its edges. The last
   * spaces of a line are left out: Skia moves their box to where the line ends.
   */
  private holding(
    skia: Skia,
    line: Line,
    x: number,
    offset: number,
  ): { readonly start: number; readonly end: number; readonly box: Box } | undefined {
    const { shaped } = this,
      last = Math.min(line.visibleEnd, shaped.spec.text.length);
    const starts: number[] = [];
    let low = offset,
      high = offset;
    for (let step = 0; step < 2; step++) {
      if (low > line.start && low <= last) starts.push((low = shaped.graphemeAt(low - 1)[0]));
      if (high >= line.start && high < last) {
        starts.push(high);
        high = shaped.graphemeAt(high)[1];
      }
    }
    for (const start of starts) {
      const end = shaped.graphemeAt(start)[1];
      for (const box of this.onLine(this.tight(skia, start, end), line))
        if (x > box.x + 0.01 && x < box.x + box.width - 0.01) return { start, end, box };
    }
    return undefined;
  }

  /** The grapheme at a UTF-16 offset, unless no line shows it. */
  grapheme(skia: Skia, offset: number): EngineGrapheme | undefined {
    const line = this.lines[this.line(offset)];
    if (!line) return undefined;
    const [start, end] = this.shaped.graphemeAt(offset);
    const bounds = this.onLine(this.tight(skia, start, end), line)[0];
    if (!bounds) return undefined;
    return {
      start,
      end,
      bounds: { ...bounds, rtl: this.direction(skia, start, bounds) },
      // SkParagraph tells whether the run of the character is the ellipsis, and the ellipsis
      // is a run of no character of the text (`ParagraphImpl::getGlyphInfoAtUTF16Offset`).
      ellipsis: false,
    };
  }

  /** The word about a UTF-16 offset, as `ParagraphImpl::getWordBoundary` reads its breaks. */
  word(offset: number): { readonly start: number; readonly end: number } {
    let start = 0,
      end = 0;
    for (const word of this.shaped.wordBreaks()) {
      if (word <= offset) start = end = word;
      else {
        end = word;
        break;
      }
    }
    return { start, end };
  }

  /** The line that holds a UTF-16 offset, or -1 (`ParagraphImpl::getLineNumberAt`). */
  line(offset: number): number {
    const { lines } = this;
    let low = 0,
      high = lines.length - 1;
    if (
      offset < 0 ||
      offset >= this.shaped.spec.text.length ||
      high < 0 ||
      lines[high]!.fullEnd <= offset
    )
      return -1;
    while (high > low) {
      const middle = (low + high) >> 1,
        line = lines[middle]!;
      if (offset < line.start) high = middle - 1;
      else if (line.fullEnd <= offset) low = middle + 1;
      else return middle;
    }
    return low;
  }

  protected dispose(): void {
    this.shaped.release();
  }
}
