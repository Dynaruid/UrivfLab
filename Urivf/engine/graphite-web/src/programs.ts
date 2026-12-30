// SPDX-License-Identifier: BSD-3-Clause
// The WGSL programs the SDK registers with a surface, for effects an app wrote without SkSL
// or that take parameter bytes. A program is checked when it is registered, before any frame
// uses it: its sizes and offsets, and the fragment interface its WGSL declares. What only the
// device can tell, as a WGSL the browser does not compile, comes later through `takeFault`.
import type { EngineEffectProgram } from '@urivf/core/hosting/engine-module';

/** What a frame gives a program: float uniforms, or parameter bytes in std140. */
export type Payload =
  | { readonly kind: 'floats'; readonly values: readonly number[] }
  | { readonly kind: 'bytes'; readonly values: readonly number[] };

type Wgsl = NonNullable<EngineEffectProgram['wgsl']>;

/** A registered program. */
export interface ProgramEntry {
  readonly id: number;
  readonly program: EngineEffectProgram;
  /** The description the SDK names the program by in frames. */
  readonly text: string;
}

/**
 * What a decoded frame names a program by where it names none the reader holds. The decoder
 * takes any printable text; a registered program is named by its description, which is JSON.
 */
export const unnamedProgram = 'none';

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** Why a program cannot be registered, if it cannot. */
export function checkProgram(program: EngineEffectProgram, limit: number): string | undefined {
  const { std140, spans, floats, wgsl } = program;
  if (!whole(std140)) return 'invalid effect uniform block sizes or spans';
  if (!Array.isArray(spans) || spans.length % 3 !== 0 || !spans.every(whole))
    return 'parameter spans are not triples';
  if (floats !== null && (!Array.isArray(floats) || !floats.every(whole)))
    return 'a float lies outside the parameter block';
  if (floats?.some((slot) => slot + 4 > std140)) return 'a float lies outside the parameter block';
  if (wgsl === null) return undefined;
  if (
    typeof wgsl?.source !== 'string' ||
    typeof wgsl.entryPoint !== 'string' ||
    !whole(wgsl.parameters)
  )
    return 'invalid WGSL';
  if (wgsl.sampler && !wgsl.texture) return 'invalid effect input bindings';
  const parameters = wgsl.parameters;
  if (
    Math.max(std140, parameters) > limit ||
    std140 % 16 !== 0 ||
    parameters % 4 !== 0 ||
    (std140 === 0) !== (parameters === 0) ||
    (std140 === 0) !== (spans.length === 0)
  )
    return 'invalid effect uniform block sizes or spans';
  for (let at = 0; at < spans.length; at += 3) {
    const from = spans[at]!,
      to = spans[at + 1]!,
      length = spans[at + 2]!;
    if (from + length > std140 || to + length > parameters)
      return 'a parameter span lies outside its block';
  }
  return checkBindings(wgsl);
}

/**
 * The WGSL parameter block that holds a payload, or why the payload does not fit the program.
 */
export function parameterBlock(
  program: EngineEffectProgram,
  payload: Payload,
): Uint8Array | string {
  const { wgsl, floats } = program;
  if (!wgsl) return 'backdrop effect without WGSL';
  let std140: Uint8Array;
  if (payload.kind === 'bytes') {
    if (floats !== null) return 'effect inputs are of another kind than the program takes';
    if (payload.values.length !== program.std140)
      return 'effect parameter bytes do not match the program';
    std140 = Uint8Array.from(payload.values);
  } else {
    if (floats === null) return 'effect inputs are of another kind than the program takes';
    if (payload.values.length !== floats.length) return 'effect uniforms do not match the program';
    std140 = new Uint8Array(program.std140);
    const view = new DataView(std140.buffer);
    for (const [index, slot] of floats.entries())
      view.setFloat32(slot, payload.values[index]!, true);
  }
  const block = new Uint8Array(wgsl.parameters);
  const { spans } = program;
  for (let at = 0; at < spans.length; at += 3)
    block.set(std140.subarray(spans[at]!, spans[at]! + spans[at + 2]!), spans[at + 1]!);
  return block;
}

/**
 * The 32 byte frame block: input and output sizes in pixels, then the origin and scale of the
 * input's local units, and the time.
 */
export function frameBlock(
  input: readonly [number, number],
  output: readonly [number, number],
  origin: readonly [number, number],
  scale: number,
  time: number,
): Uint8Array {
  const block = new Uint8Array(32);
  const view = new DataView(block.buffer);
  for (const [index, value] of [...input, ...output].entries())
    view.setUint32(index * 4, value, true);
  for (const [index, value] of [...origin, scale, time].entries())
    view.setFloat32(16 + index * 4, value, true);
  return block;
}

// ---- The fragment interface of a WGSL source.

interface Layout {
  readonly size: number;
  readonly align: number;
}

const roundUp = (align: number, value: number): number => Math.ceil(value / align) * align;

const scalars: Readonly<Record<string, Layout>> = {
  f32: { size: 4, align: 4 },
  i32: { size: 4, align: 4 },
  u32: { size: 4, align: 4 },
  f16: { size: 2, align: 2 },
};
const suffixes: Readonly<Record<string, string>> = { f: 'f32', i: 'i32', u: 'u32', h: 'f16' };

function vector(count: number, scalar: Layout): Layout {
  return count === 2
    ? { size: scalar.size * 2, align: scalar.align * 2 }
    : { size: scalar.size * count, align: scalar.align * 4 };
}

/** Splits at commas that no bracket encloses. */
function split(text: string): string[] {
  const parts: string[] = [];
  let depth = 0,
    from = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '<' || char === '(' || char === '[') depth++;
    else if (char === '>' || char === ')' || char === ']') depth--;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, at));
      from = at + 1;
    }
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

/** How WGSL lays out a type, for the ones a uniform block is made of. */
function layoutOf(
  type: string,
  structs: ReadonlyMap<string, string>,
  depth = 0,
): Layout | undefined {
  const name = type.replace(/\s+/g, '');
  if (depth > 8) return undefined;
  const scalar = scalars[name];
  if (scalar) return scalar;
  let match = /^vec([234])(?:<(\w+)>|([fiuh]))$/.exec(name);
  if (match) {
    const of = scalars[match[2] ?? suffixes[match[3]!]!];
    return of && vector(Number(match[1]), of);
  }
  match = /^mat([234])x([234])(?:<(\w+)>|([fh]))$/.exec(name);
  if (match) {
    const of = scalars[match[3] ?? suffixes[match[4]!]!];
    if (!of) return undefined;
    const column = vector(Number(match[2]), of);
    return { size: Number(match[1]) * roundUp(column.align, column.size), align: column.align };
  }
  match = /^array<(.+),(\d+)>$/.exec(name);
  if (match) {
    const of = layoutOf(match[1]!, structs, depth + 1);
    return of && { size: Number(match[2]) * roundUp(of.align, of.size), align: of.align };
  }
  const body = structs.get(name);
  if (body === undefined) return undefined;
  let offset = 0,
    align = 1;
  for (const member of split(body)) {
    const field = /^((?:@\w+\([^)]*\)\s*)*)(\w+)\s*:\s*(.+)$/s.exec(member);
    if (!field) return undefined;
    const of = layoutOf(field[3]!, structs, depth + 1);
    if (!of) return undefined;
    const attribute = (which: string) => {
      const found = new RegExp(`@${which}\\(\\s*(\\d+)\\s*\\)`).exec(field[1]!);
      return found ? Number(found[1]) : undefined;
    };
    const fieldAlign = attribute('align') ?? of.align;
    offset = roundUp(fieldAlign, offset) + (attribute('size') ?? of.size);
    align = Math.max(align, fieldAlign);
  }
  return { size: roundUp(align, offset), align };
}

/**
 * Checks the resources the fragment entry point reads against what the program says it reads:
 * the input texture at 0/0, its sampler at 0/1, the 32 byte frame block at 0/2 and the
 * parameter block at 1/0.
 */
function checkBindings(wgsl: Wgsl): string | undefined {
  const source = wgsl.source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  if (!/\bfn\b/.test(source) || !balanced(source)) return 'invalid WGSL';
  const entries = new Set<string>();
  for (const match of source.matchAll(/@fragment\b(?:\s*@\w+(?:\([^)]*\))?)*\s*fn\s+(\w+)/g))
    entries.add(match[1]!);
  // The attribute may follow others of the function.
  for (const match of source.matchAll(/((?:@\w+(?:\([^)]*\))?\s*)+)fn\s+(\w+)/g))
    if (/@fragment\b/.test(match[1]!)) entries.add(match[2]!);
  if (!entries.has(wgsl.entryPoint)) return 'missing WGSL fragment entry point';

  const structs = new Map<string, string>();
  for (const match of source.matchAll(/\bstruct\s+(\w+)\s*\{([^}]*)\}/g))
    structs.set(match[1]!, match[2]!);

  const bound = [false, false, false, false];
  const global =
    /((?:@(?:group|binding)\(\s*\d+\s*\)\s*){2})var\s*(<[^>]*>)?\s*(\w+)\s*:\s*([^;]+);/g;
  for (const match of source.matchAll(global)) {
    const group = /@group\(\s*(\d+)\s*\)/.exec(match[1]!),
      binding = /@binding\(\s*(\d+)\s*\)/.exec(match[1]!);
    if (!group || !binding) return 'invalid WGSL';
    const name = match[3]!;
    // One the entry point never reads is no part of its interface.
    if ((source.match(new RegExp(`\\b${name}\\b`, 'g')) ?? []).length < 2) continue;
    const space = (match[2] ?? '').replace(/\s+/g, ''),
      type = match[4]!.replace(/\s+/g, '');
    const at = `${group[1]}/${binding[1]}`;
    const size = space === '<uniform>' && structs.has(type) ? layoutOf(type, structs)?.size : -1;
    if (at === '0/0' && space === '' && type === 'texture_2d<f32>') bound[0] = true;
    else if (at === '0/1' && space === '' && type === 'sampler') bound[1] = true;
    else if (at === '0/2' && size === 32) bound[2] = true;
    else if (at === '1/0' && size === wgsl.parameters) bound[3] = true;
    else return 'unsupported WGSL effect binding';
  }
  const expected = [wgsl.texture, wgsl.sampler, wgsl.frame, wgsl.parameters > 0];
  return bound.every((value, index) => value === expected[index])
    ? undefined
    : 'WGSL bindings do not match the effect program';
}

function balanced(source: string): boolean {
  let depth = 0;
  for (const char of source) {
    if (char === '{') depth++;
    else if (char === '}' && --depth < 0) return false;
  }
  return depth === 0;
}
