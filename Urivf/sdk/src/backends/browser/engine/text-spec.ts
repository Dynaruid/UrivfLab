// SPDX-License-Identifier: BSD-3-Clause
import { mergeTextRunStyle, paragraphFontVariations } from '@urivf/core/ui/text-builder';
import type { TextRunStyle } from '@urivf/core/ui/text-styles';
import type { TextLayoutInput } from '@urivf/core/ui/types';
import type { EngineTextInks } from './engine.ts';

/** A text as a module reads it: the numbers of `Spec::parse` and the strings they name. */
export interface EngineTextSpec {
  readonly strings: readonly string[];
  readonly numbers: Float64Array;
}

const headerFields = 16;
const styleFields = 24;
const aligns = ['left', 'right', 'center', 'justify', 'start', 'end'];
const decorationStyles = ['solid', 'double', 'dotted', 'dashed', 'wavy'];
const placeholderAlignments = [
  'baseline',
  'aboveBaseline',
  'belowBaseline',
  'top',
  'bottom',
  'middle',
];
/** The color of text whose style and paragraph name none. */
const defaultColor = 0xffeef5ff;

/**
 * Describes a frozen text for the module. Styles are written once each: the paragraph's own
 * first, then one for each run style, then the strut's. Font sizes carry the text scale, and
 * every style lists its families, then `primary`, then `families` of the catalog. `inks` gives
 * its colors, and its paints the way the module takes them.
 */
export function textSpec(
  input: TextLayoutInput,
  primary: string,
  families: readonly string[],
  inks: EngineTextInks,
): EngineTextSpec {
  const strings: string[] = [],
    indices = new Map<string, number>();
  const string = (value: string | undefined): number => {
    if (value === undefined) return -1;
    let index = indices.get(value);
    if (index === undefined) {
      index = strings.length;
      indices.set(value, index);
      strings.push(value);
    }
    return index;
  };
  const styles: number[] = [],
    extras: number[] = [];
  const list = (values: readonly number[], size: number): [number, number] => {
    const offset = extras.length;
    extras.push(...values);
    return [offset, values.length / size];
  };
  const scale = input.textScale ?? 1,
    distribution = input.textHeightBehavior?.leadingDistribution;
  const add = (style: TextRunStyle): number => {
    const ink = inks.add(style, style.color ?? input.color ?? defaultColor);
    styles.push(
      ink.color >>> 0,
      ink.background >>> 0,
      (style.fontSize ?? input.fontSize) * scale,
      style.fontWeight ?? 400,
      style.fontStyle === 'italic' ? 1 : 0,
      style.letterSpacing ?? 0,
      style.wordSpacing ?? 0,
      style.height ?? NaN,
      (style.leadingDistribution ?? distribution) === 'even' ? 1 : 0,
      style.decoration ?? 0,
      style.decorationColor === undefined ? NaN : style.decorationColor >>> 0,
      style.decorationThickness ?? 1,
      Math.max(0, decorationStyles.indexOf(style.decorationStyle ?? 'solid')),
      string(style.locale ?? input.locale),
      ...list([...new Set([...(style.fontFamilies ?? []), primary, ...families])].map(string), 1),
      ...list(
        (style.fontFeatures ?? []).flatMap(({ name, value }) => [string(name), value]),
        2,
      ),
      ...list(
        paragraphFontVariations(style).flatMap(({ axis, value }) => [string(axis), value]),
        2,
      ),
      ...list(
        (style.shadows ?? []).flatMap(({ color, offset, blurSigma }) => [
          color >>> 0,
          offset.x,
          offset.y,
          blurSigma,
        ]),
        4,
      ),
      ...ink.last,
    );
    return styles.length / styleFields - 1;
  };
  add(input.style ?? {});

  // Runs cover the text from its start; a gap between two runs takes the paragraph's style.
  const runs: number[] = [],
    known = new Map<TextRunStyle, number>(),
    length = input.text.length;
  let cursor = 0;
  const cover = (style: number, end: number) => {
    if (end <= cursor) return;
    if (runs.at(-2) === style) runs[runs.length - 1] = end;
    else runs.push(style, end);
    cursor = end;
  };
  for (const run of input.runs ?? []) {
    if (run.end <= cursor || run.start >= length) continue;
    cover(0, run.start);
    let style = known.get(run.style);
    if (style === undefined) {
      style = add(mergeTextRunStyle(input.style, run.style));
      known.set(run.style, style);
    }
    cover(style, Math.min(run.end, length));
  }

  const strut = input.strutStyle;
  const strutStyle = strut
    ? add({
        ...(strut.fontFamilies ? { fontFamilies: strut.fontFamilies } : {}),
        ...(strut.fontSize === undefined ? {} : { fontSize: strut.fontSize }),
        ...(strut.fontWeight === undefined ? {} : { fontWeight: strut.fontWeight }),
        ...(strut.fontStyle ? { fontStyle: strut.fontStyle } : {}),
        ...(strut.height === undefined ? {} : { height: strut.height }),
        ...(strut.leadingDistribution ? { leadingDistribution: strut.leadingDistribution } : {}),
      })
    : -1;

  const placeholders = (input.placeholders ?? []).flatMap((placeholder) => [
    placeholder.offset,
    placeholder.width,
    placeholder.height,
    Math.max(0, placeholderAlignments.indexOf(placeholder.alignment)),
    placeholder.baseline === 'ideographic' ? 1 : 0,
    placeholder.baselineOffset,
  ]);
  const behavior = input.textHeightBehavior;
  const header = [
    input.direction === 'rtl' ? 1 : 0,
    Math.max(0, aligns.indexOf(input.textAlign ?? 'start')),
    input.unlimitedLines ? 0 : (input.maxLines ?? 0),
    input.ellipsis ? string(input.ellipsis) : -1,
    input.hyphens === 'hidden' ? 1 : 0,
    (behavior?.applyHeightToFirstAscent === false ? 1 : 0) |
      (behavior?.applyHeightToLastDescent === false ? 2 : 0),
    strutStyle,
    strut?.leading ?? 0,
    strut?.forceStrutHeight ? 1 : 0,
    styles.length / styleFields,
    runs.length / 2,
    placeholders.length / 6,
    // Read by a module that lays the text out as it shapes it. NaN for no limit, as for any
    // number a text does not have: a description holds nothing infinite.
    Number.isFinite(input.width) ? input.width : NaN,
  ];
  const numbers = new Float64Array(
    headerFields + styles.length + runs.length + placeholders.length + extras.length,
  );
  numbers.set(header);
  numbers.set(styles, headerFields);
  numbers.set(runs, headerFields + styles.length);
  numbers.set(placeholders, headerFields + styles.length + runs.length);
  numbers.set(extras, headerFields + styles.length + runs.length + placeholders.length);
  return { strings, numbers };
}
