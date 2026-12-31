// SPDX-License-Identifier: BSD-3-Clause
// One compiled effect gives a paint or a filter everything a frame records of it, and what a
// frame is counted to hold is what is written, however its receiver takes effects.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { builtinEffectPrograms } from '@urivf/core/internal/ui/builtin-effects';
import { boundedBlur, ImageFilter } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import {
  effectReference,
  encodePaintEffects,
  paintEffectRecordCount,
} from '../dist/ui/paint-effects-wire.js';
import { Rect } from '@urivf/core/ui/rect';
import { RuntimeShader } from '@urivf/core/ui/shader';
import boundedBlurEffect from '../src/ui/effects/bounded-blur.effect.ts';
import backdropMix from '../src/ui/effects/backdrop-mix.effect.ts';
import { compileEffect } from '../../tools/Urivf.Wgsl/compiler.ts';
import { testEffect } from './effects/compile.ts';

const bounds = Rect.fromLTWH(0, 0, 8, 4);
const probe = await testEffect('probe');
/** Two floats and no image: a paint. */
const stripes = await (async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-runtime-effects-'));
  try {
    const base = path.join(folder, 'stripes');
    fs.writeFileSync(
      base + '.wgsl',
      `struct Params { width: f32, gain: f32 }
struct Frame { input_size: vec2u, output_size: vec2u, origin: vec2f, scale: f32, time: f32 }
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> params: Params;
fn stripes(point: vec2f) -> vec4f {
  return vec4f(vec3f(step(params.width, point.x) * params.gain), 1.0);
}
@fragment fn shade(@location(0) uv: vec2f) -> @location(0) vec4f {
  return stripes(frame.origin + vec2f(uv.x, 1.0 - uv.y) * vec2f(frame.input_size) / frame.scale);
}`,
    );
    fs.writeFileSync(
      base + '.effect.json',
      JSON.stringify({
        schema: 2,
        source: 'stripes.wgsl',
        assetId: 'Stripes',
        entryPoint: 'shade',
        requiredBackends: ['webgpu-fragment', 'skia-runtime'],
        skia: { coordinates: 'local', entryPoint: 'stripes', children: [] },
      }),
    );
    const signal = AbortSignal.timeout(1_200_000);
    return (await compileEffect(base + '.wgsl', base + '.effect.json', signal)).effect;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
})();
const wgslOnly = ({ webgl2, skia, ...asset }) => ({
  ...asset,
  bindings: webgl2?.bindings ?? asset.bindings,
});
const skiaOnly = ({ schema, profile, assetId, entryPoint, skia }) => ({
  schema,
  profile,
  assetId,
  entryPoint,
  skia,
});
const swap = [0, 1, 1, 0, 1];
const filter = (program) => ImageFilter.shader({ uniforms: swap, ...program }, { bounds });

test('a paint and a filter take their SkSL and their GPU program from one effect', () => {
  for (const [effect, make] of [
    [stripes, (asset) => new RuntimeShader(asset, [3, 0.5]).snapshot()],
    [probe, (asset) => filter({ effect: asset }).snapshot()],
  ]) {
    const both = make(effect);
    assert.equal(both.source, effect.skia.source);
    assert.equal(JSON.parse(both.gpu).wgsl.source, effect.wgsl);
    // Without one of its halves an effect still draws where the other half does.
    assert.deepEqual(make(wgslOnly(effect)), { ...both, source: '' });
    const { gpu, ...sksl } = both;
    assert.ok(gpu);
    assert.deepEqual(make(skiaOnly(effect)), sksl);
    // The program is one string however often the effect is used: frames find it by identity.
    assert.equal(make(effect).gpu, gpu);
  }
});

test('SkSL written by hand still goes before the effect it stands for', () => {
  const source = 'uniform shader child; half4 main(float2 p) { return child.eval(p); }';
  assert.equal(filter({ source }).snapshot().source, source);
  assert.equal(filter({ source }).snapshot().gpu, undefined);
  const pair = filter({ source, effect: probe }).snapshot();
  assert.equal(pair.source, source);
  assert.equal(pair.gpu, filter({ effect: probe }).snapshot().gpu);
  // Its floats are its own: only the GPU program is checked against them.
  assert.equal(
    ImageFilter.shader({ source, uniforms: [1, 2] }, { bounds }).snapshot().source,
    source,
  );
  const paint = 'half4 main(float2 p) { return half4(1); }';
  assert.equal(new RuntimeShader(paint, []).snapshot().source, paint);
  const counterpart = new RuntimeShader(paint, [3, 0.5], stripes).snapshot();
  assert.equal(counterpart.source, paint);
  assert.equal(counterpart.gpu, new RuntimeShader(stripes, [3, 0.5]).snapshot().gpu);
});

test('an effect is refused where its floats or its images do not fit', () => {
  assert.throws(() => new RuntimeShader(stripes, [3]), /reads 2 floats, not 1/);
  assert.throws(() => new RuntimeShader(skiaOnly(stripes), [3]), RangeError);
  assert.throws(() => filter({ effect: skiaOnly(probe), uniforms: [1, 2] }), RangeError);
  assert.throws(() => new RuntimeShader(probe, swap), /with 0 child shaders/);
  assert.throws(() => filter({ effect: stripes, uniforms: [3, 0.5] }), /with 1 child shaders/);
  assert.throws(() => filter({ effect: backdropMix, uniforms: [1] }), TypeError);
  assert.throws(
    () => filter({ effect: { ...probe, skia: { ...probe.skia, coordinates: 'mesh' } } }),
    /local coordinates/,
  );
});

test("Core's bounded blur is one effect, and the program renderers hold as their first", () => {
  const blur = () => boundedBlur(bounds, 1, 2, 3, 4, 0).snapshot();
  assert.equal(blur().source, boundedBlurEffect.skia.source);
  assert.equal(blur().uniforms.length, boundedBlurEffect.skia.bindings.floatCount);
  assert.equal(blur().gpu, blur().gpu);
  const [first] = builtinEffectPrograms.filter(([, gpu]) => gpu === blur().gpu);
  assert.equal(first?.[0], 1);
});

test('a frame holds as many effect records as it was counted to, for every receiver', () => {
  const handwritten = 'uniform shader child; half4 main(float2 p) { return child.eval(p); }';
  const parameters = new Uint8Array(48).map((_, i) => i);
  const bytes = (asset) => ImageFilter.webGL2Backdrop(asset, { bounds, parameters });
  const filters = {
    both: filter({ effect: probe }),
    wgsl: filter({ effect: wgslOnly(probe) }),
    sksl: filter({ effect: skiaOnly(probe) }),
    handwritten: filter({ source: handwritten }),
    'handwritten with a program': filter({ source: handwritten, effect: probe }),
    bytes: bytes(probe),
    'bytes without GLSL': bytes(wgslOnly(probe)),
    blur: boundedBlur(bounds, 1, 2),
    'of no program': ImageFilter.compose({
      outer: ImageFilter.blur({ sigmaX: 2, sigmaY: 2, bounds }),
      inner: ImageFilter.dilate({ radiusX: 1, radiusY: 1 }),
    }),
  };
  const shaders = {
    both: new RuntimeShader(stripes, [3, 0.5]),
    wgsl: new RuntimeShader(wgslOnly(stripes), [3, 0.5]),
    sksl: new RuntimeShader(skiaOnly(stripes), [3, 0.5]),
  };
  const paints = [
    ...Object.entries(filters).map(([name, f]) => [
      'filter ' + name,
      new Paint({ imageFilter: f }),
    ]),
    ...Object.entries(shaders).map(([name, s]) => ['shader ' + name, new Paint({ shader: s })]),
    ['filter and shader', new Paint({ imageFilter: filters.both, shader: shaders.wgsl })],
  ];
  const ids = new Map();
  const programs = (gpu) => {
    if (!ids.has(gpu)) ids.set(gpu, 16 + ids.size);
    return ids.get(gpu);
  };
  const receivers = {
    ganesh: undefined,
    palettev: { programs },
    graphite: { programs, sksl: true },
  };
  const references = {};
  for (const [name, receiver] of Object.entries(receivers))
    for (const [label, paint] of paints) {
      const value = paint.snapshot();
      const count = paintEffectRecordCount(value, receiver);
      let rows;
      try {
        rows = encodePaintEffects(value, undefined, false, receiver);
      } catch (error) {
        assert.match(error.message, /WGSL-only/, `${name}: ${label}`);
        (references[label] ??= {})[name] = 'refused';
        continue;
      }
      assert.equal(rows.length, count, `${name}: ${label}`);
      // The first row says how many rows each part of the paint takes.
      assert.equal(1 + rows[0].values.reduce((a, b) => a + b), count, `${name}: ${label}`);
      (references[label] ??= {})[name] = rows.filter(
        ({ op, color }) =>
          op === 28 && (color === effectReference.filter || color === effectReference.shader),
      ).length;
    }
  // How many effects of a paint go as a program: palettev runs nothing else, and Graphite its own
  // SkSL wherever there is some, except for parameter bytes, which only a program reads.
  assert.deepEqual(references, {
    'filter both': { ganesh: 0, palettev: 1, graphite: 0 },
    'filter wgsl': { ganesh: 'refused', palettev: 1, graphite: 1 },
    'filter sksl': { ganesh: 0, palettev: 0, graphite: 0 },
    'filter handwritten': { ganesh: 0, palettev: 0, graphite: 0 },
    'filter handwritten with a program': { ganesh: 0, palettev: 1, graphite: 0 },
    'filter bytes': { ganesh: 0, palettev: 1, graphite: 1 },
    'filter bytes without GLSL': { ganesh: 'refused', palettev: 1, graphite: 1 },
    'filter blur': { ganesh: 0, palettev: 1, graphite: 0 },
    'filter of no program': { ganesh: 0, palettev: 0, graphite: 0 },
    'shader both': { ganesh: 0, palettev: 1, graphite: 0 },
    'shader wgsl': { ganesh: 'refused', palettev: 1, graphite: 1 },
    'shader sksl': { ganesh: 0, palettev: 0, graphite: 0 },
    'filter and shader': { ganesh: 'refused', palettev: 2, graphite: 1 },
  });
});
