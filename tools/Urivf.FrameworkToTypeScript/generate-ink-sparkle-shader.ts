// SPDX-License-Identifier: BSD-3-Clause
// Writes Material's InkSparkle effect from the pinned Flutter fragment shader: one WGSL source
// and its effect definition. The conversion is finite: it knows the GLSL of this one file and
// fails on anything else. Run it when the Flutter pin changes. Builds read the WGSL it wrote and
// need no Flutter checkout.
//
//   node tools/Urivf.FrameworkToTypeScript/generate-ink-sparkle-shader.ts [--flutter DIR] [--check]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { compileEffect } from '../Urivf.Wgsl/compiler.ts';
import { flutterRevision, gitBlob } from './flutter-source.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const source = 'packages/flutter/lib/src/material/shaders/ink_sparkle.frag';
const shaders = 'packages/material/assets/shaders';
const wgslFile = shaders + '/ink_sparkle.wgsl';
const definitionFile = shaders + '/ink_sparkle.effect.json';
const ownership = 'tools/Urivf.FrameworkToTypeScript/data/work8/w11-sparkle-shader-ownership.json';
const tool = 'tools/Urivf.FrameworkToTypeScript/generate-ink-sparkle-shader.ts';
const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const types: Readonly<Record<string, string>> = {
  float: 'f32',
  vec2: 'vec2f',
  vec3: 'vec3f',
  vec4: 'vec4f',
  mat2: 'mat2x2f',
};
const typeName = '(?:' + Object.keys(types).join('|') + ')';
const wgslType = (glsl: string) => types[glsl] ?? fail('Unknown GLSL type ' + glsl);

function fail(message: string): never {
  throw new Error('ink_sparkle.frag: ' + message);
}

/** What the fragment program reads of its uniforms, in Flutter's order of locations. */
interface Uniform {
  readonly name: string;
  readonly type: string;
  /** The comment lines above its declaration. */
  readonly comments: readonly string[];
}

interface Converted {
  readonly wgsl: string;
  readonly uniforms: readonly Uniform[];
}

/** Lines the WGSL has no use for; each is in the source once. */
const dropped = [
  /^#version 320 es$/,
  /^precision highp float;$/,
  /^#include <flutter\/runtime_effect\.glsl>$/,
  /^layout\(location = 0\) out vec4 fragColor;$/,
];

export function convert(glsl: string): Converted {
  const lines = glsl.replaceAll('\r\n', '\n').split('\n');
  const seen = new Set<RegExp>();
  const uniforms: Uniform[] = [];
  /** A global that only names a component of a uniform, which WGSL reads in place. */
  const aliases = new Map<string, string>();
  const license: string[] = [];
  const notes: string[] = [];
  const constants: string[] = [];
  const functions: string[] = [];
  let comments: string[] = [];

  /** The expression in WGSL. `scope` gives the GLSL type of each name it may pass to `mod`. */
  const expression = (text: string, scope: ReadonlyMap<string, string>) => {
    const modded = text.replace(/\bmod\((\w+), (\w+)\)/g, (_call, x: string, y: string) => {
      // GLSL takes a float divisor for a vector. The WGSL helper takes two vectors.
      const [first, second] = [scope.get(x), scope.get(y)];
      if (first !== 'vec2' || (second !== 'vec2' && second !== 'float'))
        fail('mod(' + x + ', ' + y + ') of ' + first + ' and ' + second);
      return 'mod_floor(' + x + ', ' + (second === 'float' ? 'vec2f(' + y + ')' : y) + ')';
    });
    const converted = modded
      .replace(/\bvec([234])\(/g, 'vec$1f(')
      .replace(/\bmat2\(/g, 'mat2x2f(')
      .replace(/\bu_\w+\b/g, (name) => {
        const alias = aliases.get(name);
        if (alias) return alias;
        if (!uniforms.some((uniform) => uniform.name === name)) fail('Unknown uniform ' + name);
        return 'parameters.' + name;
      });
    const left = new RegExp('\\b(?:' + typeName + '|mod|highp|void|fragColor)\\b').exec(converted);
    if (left || /FlutterFragCoord|[#{}]/.test(converted))
      fail('Unconverted GLSL in ' + JSON.stringify(text));
    return converted;
  };
  const globalScope = () => new Map(uniforms.map(({ name, type }) => [name, type]));

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const rule = dropped.find((candidate) => candidate.test(line));
    if (rule) {
      if (seen.has(rule)) fail('Repeated line ' + line);
      seen.add(rule);
      continue;
    }
    if (!line.trim()) continue;
    if (line.startsWith('//')) {
      // The file opens with its license. Other comments stay with what follows them.
      if (!uniforms.length && !notes.length && /Copyright|license|LICENSE/.test(line))
        license.push(line);
      else comments.push(line);
      continue;
    }
    const uniform = new RegExp(
      '^layout\\(location = (\\d+)\\) uniform (' + typeName + ') (u_\\w+);$',
    ).exec(line);
    if (uniform) {
      if (Number(uniform[1]) !== uniforms.length) fail('Uniform locations are not in order');
      if (!uniforms.length) notes.push(...comments.splice(0));
      uniforms.push({ name: uniform[3]!, type: uniform[2]!, comments });
      comments = [];
      continue;
    }
    if (comments.length) fail('A comment the conversion has no place for: ' + comments[0]);
    const constant = new RegExp('^const (' + typeName + ') (\\w+) = (.+);$').exec(line);
    if (constant) {
      const [, type, name, value] = constant;
      constants.push(
        'const ' + name + ': ' + wgslType(type!) + ' = ' + expression(value!, globalScope()) + ';',
      );
      continue;
    }
    const alias = /^float (u_\w+) = (u_\w+)\.([xyzw]);$/.exec(line);
    if (alias) {
      if (!uniforms.some(({ name, type }) => name === alias[2] && type === 'vec4'))
        fail('Alias of an unknown uniform: ' + line);
      aliases.set(alias[1]!, 'parameters.' + alias[2] + '.' + alias[3]);
      continue;
    }
    const header = new RegExp('^(void|' + typeName + ') (\\w+)\\(([^()]*)\\) ?\\{$').exec(line);
    if (!header) fail('Unrecognized line ' + JSON.stringify(line));
    const end = lines.indexOf('}', i);
    if (end < 0) fail('Unterminated function ' + header[2]);
    functions.push(
      convertFunction(header[1]!, header[2]!, header[3]!, lines.slice(i + 1, end), expression, [
        ...globalScope(),
      ]),
    );
    i = end;
  }
  if (seen.size !== dropped.length) fail('A line the conversion expects is missing');
  if (!license.length || uniforms.length === 0 || comments.length) fail('Unexpected layout');

  const member = ({ name, type, comments: above }: Uniform) =>
    [...above, name + ': ' + wgslType(type) + ','].map((text) => '  ' + text);
  const wgsl = [
    '// SPDX-License-Identifier: BSD-3-Clause',
    ...license,
    '//',
    '// Written by ' + tool,
    '// from ' + source + ' of Flutter',
    '// ' + flutterRevision + '; do not edit.',
    '// Skia starts at `ink_sparkle_local` with the floats of `Parameters` in the order of',
    "// Flutter's uniforms. The pass takes the local point of each output pixel from the frame",
    '// block.',
    '',
    'struct Frame {',
    '  input_size: vec2u,',
    '  output_size: vec2u,',
    '  origin: vec2f,',
    '  scale: f32,',
    '  time: f32,',
    '}',
    '',
    ...notes,
    '',
    'struct Parameters {',
    ...uniforms.flatMap(member),
    '}',
    '',
    '@group(0) @binding(2) var<uniform> frame: Frame;',
    '@group(1) @binding(0) var<uniform> parameters: Parameters;',
    '',
    ...constants,
    '',
    '// The mod of GLSL, whose result has the sign of `y`.',
    'fn mod_floor(x: vec2f, y: vec2f) -> vec2f {',
    '  return x - y * floor(x / y);',
    '}',
    '',
    ...functions.flatMap((text) => [text, '']),
    '@fragment',
    'fn ink_sparkle(@location(0) uv: vec2f) -> @location(0) vec4f {',
    '  return ink_sparkle_local(',
    '    frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.output_size) / frame.scale,',
    '  );',
    '}',
    '',
  ].join('\n');
  return { wgsl, uniforms };
}

/** One GLSL function, a statement a line, as a WGSL function. */
function convertFunction(
  result: string,
  name: string,
  parameterList: string,
  body: readonly string[],
  expression: (text: string, scope: ReadonlyMap<string, string>) => string,
  globals: readonly (readonly [string, string])[],
) {
  const main = name === 'main';
  if (main !== (result === 'void') || (main && parameterList)) fail('Unexpected signature');
  const scope = new Map(globals);
  const parameters = parameterList
    ? parameterList.split(', ').map((text) => {
        const match = new RegExp('^(?:highp )?(' + typeName + ') (\\w+)$').exec(text);
        if (!match) fail('Unrecognized parameter ' + JSON.stringify(text));
        return { type: match[1]!, name: match[2]! };
      })
    : [];
  // The fragment coordinate of Flutter is the local point Skia passes.
  if (main) {
    if (body[0] !== '  vec2 p = FlutterFragCoord();') fail('main does not start at its point');
    parameters.push({ type: 'vec2', name: 'p' });
    body = body.slice(1);
  }
  for (const parameter of parameters) scope.set(parameter.name, parameter.type);

  type Statement =
    | { kind: 'declare'; type: string; name: string; value: string }
    | { kind: 'assign'; name: string; operator: string; value: string }
    | { kind: 'return'; value: string };
  const statements: Statement[] = [];
  for (const line of body) {
    if (!line.startsWith('  ') || !line.endsWith(';')) fail('Unrecognized statement ' + line);
    const text = line.slice(2, -1);
    const declared = new RegExp('^(' + typeName + ') (\\w+) = (.+)$').exec(text);
    const assigned = /^(\w+) ([-+*/]?=) (.+)$/.exec(text);
    const returned = /^return (.+)$/.exec(text);
    if (declared) {
      const [, type, local, value] = declared;
      // The initializer is read before the name it declares.
      statements.push({
        kind: 'declare',
        type: type!,
        name: local!,
        value: expression(value!, scope),
      });
      scope.set(local!, type!);
    } else if (returned && !main) {
      statements.push({ kind: 'return', value: expression(returned[1]!, scope) });
    } else if (assigned && assigned[1] === 'fragColor' && assigned[2] === '=' && main) {
      statements.push({ kind: 'return', value: expression(assigned[3]!, scope) });
    } else if (assigned && scope.has(assigned[1]!) && !assigned[1]!.startsWith('u_')) {
      const [, target, operator, value] = assigned;
      statements.push({
        kind: 'assign',
        name: target!,
        operator: operator!,
        value: expression(value!, scope),
      });
    } else fail('Unrecognized statement ' + line);
  }
  if (
    statements.at(-1)?.kind !== 'return' ||
    statements.slice(0, -1).some((s) => s.kind === 'return')
  )
    fail(name + ' must end with its only return');

  // WGSL parameters and `let` are constant. What the GLSL writes again becomes a variable.
  const written = new Set(statements.flatMap((s) => (s.kind === 'assign' ? [s.name] : [])));
  const lines = [
    'fn ' +
      (main ? 'ink_sparkle_local' : name) +
      '(' +
      parameters
        .map((p) => p.name + (written.has(p.name) ? '_in' : '') + ': ' + wgslType(p.type))
        .join(', ') +
      ') -> ' +
      wgslType(main ? 'vec4' : result) +
      ' {',
    ...parameters
      .filter((p) => written.has(p.name))
      .map((p) => '  var ' + p.name + ' = ' + p.name + '_in;'),
    ...statements.map((s) =>
      s.kind === 'declare'
        ? '  ' +
          (written.has(s.name) ? 'var ' : 'let ') +
          s.name +
          ': ' +
          wgslType(s.type) +
          ' = ' +
          s.value +
          ';'
        : s.kind === 'assign'
          ? '  ' + s.name + ' ' + s.operator + ' ' + s.value + ';'
          : '  return ' + s.value + ';',
    ),
    '}',
  ];
  return lines.join('\n');
}

const definition =
  JSON.stringify(
    {
      schema: 2,
      assetId: 'InkSparkle',
      source: 'ink_sparkle.wgsl',
      entryPoint: 'ink_sparkle',
      requiredBackends: ['webgpu-fragment', 'skia-runtime'],
      skia: { entryPoint: 'ink_sparkle_local', coordinates: 'local', children: [] },
    },
    null,
    2,
  ) + '\n';

/** Compiles what was written for both targets and compares its floats with Flutter's uniforms. */
async function verify(uniforms: readonly Uniform[]) {
  const { effect } = await compileEffect(
    path.join(root, wgslFile),
    path.join(root, definitionFile),
    AbortSignal.timeout(1_200_000),
  );
  if (!('skia' in effect) || !effect.skia || !('wgsl' in effect)) fail('The effect lacks a target');
  const floats = { float: 1, vec2: 2, vec3: 3, vec4: 4 } as const;
  let offset = 0;
  const expected = uniforms.map(({ name, type }) => {
    const floatCount = floats[type as keyof typeof floats] ?? fail('Uniform type ' + type);
    const entry = { sourceName: name, floatOffset: offset, floatCount };
    offset += floatCount;
    return entry;
  });
  assert.deepEqual(
    effect.skia.bindings.uniforms.map(({ sourceName, floatOffset, floatCount }) => ({
      sourceName,
      floatOffset,
      floatCount,
    })),
    expected,
  );
  assert.equal(effect.skia.bindings.floatCount, offset);
  return offset;
}

async function main() {
  const { values } = parseArgs({
    options: {
      flutter: { type: 'string', default: '.tmp/work6/flutter-source' },
      check: { type: 'boolean', default: false },
    },
  });
  // A checkout may hold the file with either line ending. Its Git blob has line feeds.
  const input = fs
    .readFileSync(path.resolve(root, values.flutter, source), 'utf8')
    .replaceAll('\r\n', '\n');
  const { wgsl, uniforms } = convert(input);
  const outputs = [
    [wgslFile, wgsl],
    [definitionFile, definition],
  ] as const;
  const record = (floatCount: number) => ({
    schema: 'urivf.w11-sparkle-shader-ownership/v2',
    revision: flutterRevision,
    source: { file: source, gitBlob: gitBlob(Buffer.from(input)), sha256: sha256(input) },
    tool: { file: tool, sha256: sha256(fs.readFileSync(path.join(root, tool))) },
    outputs: outputs.map(([file, text]) => ({ file, sha256: sha256(text) })),
    license: 'BSD-3-Clause',
    notice: 'packages/material/licenses/Flutter-LICENSE.md',
    scope:
      'Finite GLSL to WGSL conversion of this one file: type and constructor spelling, the uniforms as one parameter block in location order, four scalar uniform aliases read in place, GLSL mod as a floor remainder, reassigned parameters and locals as variables, the fragment coordinate as the local point. All functions and expressions and the order of the ' +
      floatCount +
      ' floats are retained. The package build writes SkSL and the GPU pass from the WGSL; no SkSL is kept, and no build reads the Flutter checkout.',
  });
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const exists = (file: string) => fs.existsSync(path.join(root, file));
  if (values.check) {
    for (const [file, text] of outputs) assert.equal(read(file), text, file);
    assert.deepEqual(JSON.parse(read(ownership)), record(await verify(uniforms)));
  } else {
    // An output that differs from what the record names was edited by hand.
    const previous: { outputs?: { file: string; sha256: string }[] } = exists(ownership)
      ? JSON.parse(read(ownership))
      : {};
    for (const [file, text] of outputs) {
      if (!exists(file) || read(file) === text) continue;
      const known = previous.outputs?.find((output) => output.file === file);
      assert.equal(sha256(read(file)), known?.sha256, 'Manual shader edit conflicts: ' + file);
    }
    fs.mkdirSync(path.join(root, shaders), { recursive: true });
    for (const [file, text] of outputs) fs.writeFileSync(path.join(root, file), text);
    const text = JSON.stringify(record(await verify(uniforms)), null, 2) + '\n';
    fs.writeFileSync(path.join(root, ownership), text);
  }
  console.log(
    JSON.stringify({
      source,
      outputs: outputs.map(([file]) => file),
      inputSha256: sha256(input),
      outputSha256: sha256(wgsl),
    }),
  );
}

if (import.meta.main) await main();
