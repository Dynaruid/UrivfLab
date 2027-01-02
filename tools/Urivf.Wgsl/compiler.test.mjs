// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { compileEffect } from './compiler.ts';
import { compactFragment } from './glsl.ts';
import { encodeGpuEffect } from '../../Urivf/src/ui/webgl2-effect.ts';
import { testEffect } from '../../Urivf/tests/effects/compile.ts';
import shadow from '../../Urivf/engine/graphite-web/src/effects/shadow-falloff.effect.ts';
import backdrop from '../../Urivf/src/ui/effects/backdrop-mix.effect.ts';

const root = path.resolve(import.meta.dirname, '../../Urivf');
const probe = await testEffect('probe');
const compile = async (base) =>
  (await compileEffect(base + '.wgsl', base + '.effect.json', AbortSignal.timeout(1_200_000)))
    .effect;
const local = { coordinates: 'local', children: [] };
const skia = ['skia-runtime'];
const gpu = ['webgpu-fragment'];
const gl = ['webgl2-fragment'];

test('CLI publishes only selected targets and never reports an old result as a successful build', () => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'urivf-sksl-cli-'));
  try {
    const output = path.join(temp, 'effect');
    const input = path.join(temp, 'source.wgsl');
    const definition = path.join(temp, 'source.effect.json');
    const invoke = () =>
      spawnSync(
        process.execPath,
        [path.join(import.meta.dirname, 'cli.ts'), 'compile', input, definition, output],
        { timeout: 1_200_000, encoding: 'utf8', windowsHide: true },
      );
    fs.writeFileSync(
      definition,
      JSON.stringify({
        schema: 2,
        source: 'source.wgsl',
        assetId: 'Paint',
        entryPoint: 'paint',
        requiredBackends: skia,
        skia: local,
      }),
    );
    fs.writeFileSync(input, 'fn paint(p:vec2f)->vec4f{return vec4f(p,p);}');
    const ok = invoke();
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(fs.readdirSync(output).sort(), ['effect.json', 'manifest.json']);
    const previous = fs.readFileSync(path.join(output, 'effect.json'), 'utf8');
    assert.match(JSON.parse(previous).skia.source, /half4 main/);
    fs.writeFileSync(input, 'fn paint(p:vec2f)->vec4f{return vec4f(dpdx(p.x));}');
    const failed = invoke();
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /source\.wgsl:1:\d+: \[skia-runtime\].*Derivative/);
    assert.equal(fs.readFileSync(path.join(output, 'effect.json'), 'utf8'), previous);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// Reuse a single source file for alternative targets and entry points.
async function fixture(source, run) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-sksl-test-'));
  try {
    const base = path.join(temp, 'shader');
    fs.writeFileSync(base + '.wgsl', source);
    await run((entryPoint, requiredBackends = skia, opts = local) => {
      fs.writeFileSync(
        base + '.effect.json',
        JSON.stringify({
          schema: 2,
          source: 'shader.wgsl',
          assetId: 'Fixture',
          entryPoint,
          requiredBackends,
          skia: requiredBackends.includes('skia-runtime') ? opts : undefined,
        }),
      );
      return compile(base);
    });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

test('mesh payload and ordered child shaders match the generated runtime inputs', async () => {
  assert.deepEqual(
    await compile(path.join(root, 'engine/graphite-web/assets/shaders/shadow_falloff')),
    shadow,
  );
  assert.deepEqual(await compile(path.join(root, 'assets/shaders/backdrop_mix')), backdrop);
  for (const asset of [shadow, backdrop]) {
    assert.equal(asset.webgl2, undefined);
    assert.equal(asset.wgsl, undefined);
    assert.equal(asset.bindings, undefined);
  }
  assert.equal(shadow.skia.coordinates, 'mesh');
  assert.deepEqual(shadow.skia.bindings.children, []);
  assert.equal(shadow.skia.bindings.floatCount, 6);
  assert.deepEqual(
    shadow.skia.bindings.uniforms.map((u) => [u.sourceName, u.floatOffset, u.floatCount]),
    [
      ['color', 0, 4],
      ['correction', 4, 1],
      ['table', 5, 1],
    ],
  );
  assert.deepEqual(backdrop.skia.bindings.children, ['original', 'filtered']);
  assert.equal(backdrop.skia.bindings.floatCount, 1);
  assert.equal(backdrop.skia.bindings.uniforms[0].sourceName, 'opacity');
  assert.equal(backdrop.skia.source.match(/\.eval\(/g).length, 2);
});

test('probe has five flat floats, WGSL 8-byte columns and std140 16-byte columns', async () => {
  const asset = probe;
  assert.deepEqual(asset.skia.bindings.children, ['input_image']);
  assert.equal(asset.skia.bindings.floatCount, 5);
  assert.deepEqual(
    asset.skia.bindings.uniforms.map((u) => [u.type, u.wgslOffset, u.floatOffset]),
    [
      ['float2x2', 0, 0],
      ['float', 16, 4],
    ],
  );
  const bytes = JSON.parse(encodeGpuEffect(asset));
  assert.equal(bytes.floats, null);
  assert.equal(bytes.std140, 48);
  assert.equal(bytes.wgsl.parameters, 24);
  assert.deepEqual(bytes.spans, [0, 0, 8, 16, 8, 8, 32, 16, 4]);
  assert.deepEqual(JSON.parse(encodeGpuEffect(asset, 5)).floats, [0, 4, 16, 20, 32]);
  assert.throws(() => encodeGpuEffect(asset, 4), /reads 5 floats/);
  await fixture(probe.wgsl, async (build) => {
    const only = await build('shade', gpu);
    assert.equal(only.skia, undefined);
    assert.equal(only.webgl2, undefined);
    assert.deepEqual(JSON.parse(encodeGpuEffect(only, 5)), JSON.parse(encodeGpuEffect(asset, 5)));
    await assert.rejects(
      build('shade', [...gpu, ...skia], { ...local, entryPoint: 'filter_local' }),
      /shader\.wgsl:\d+:\d+: \[skia-runtime\].*child adapter/,
    );
    await assert.rejects(
      build('shade', [...gpu, ...skia], {
        ...local,
        entryPoint: 'filter_local',
        children: [{ name: 'other', sample: 'sample_input' }],
      }),
      /Expected child 'other'/,
    );
    await assert.rejects(
      build('shade', [...gpu, ...skia], {
        ...local,
        entryPoint: 'filter_local',
        children: [
          { name: 'a', sample: 'a' },
          { name: 'b', sample: 'b' },
        ],
      }),
      /Two children/,
    );
  });
});

test('a child coordinate adapter cannot hide color math from Skia', async () => {
  await fixture(
    probe.wgsl.replace('return textureSampleLevel(', 'return 0.5 * textureSampleLevel('),
    (build) =>
      assert.rejects(
        build('shade', [...gpu, ...skia], {
          ...local,
          entryPoint: 'filter_local',
          children: [{ name: 'input_image', sample: 'sample_input' }],
        }),
        /unmodified level-zero sample/,
      ),
  );
});

test('only the requested function closure and target impose SkSL rules', async () => {
  await fixture(
    `struct Params { gain:f32 }
@group(1) @binding(0) var<uniform> params:Params;
fn forbidden(p:vec2f)->vec4f{
  return vec4f(dpdx(p.x)*params.gain);
}
fn flat(p:vec2f)->vec4f{return vec4f(p,0.0,1.0);}
@fragment fn a(@location(0) p:vec2f)->@location(0) vec4f{return forbidden(p);}
@fragment fn b(@location(0) p:vec2f)->@location(0) vec4f{return flat(p);}`,
    async (build) => {
      const ok = await build('b', [...gpu, ...skia], { ...local, entryPoint: 'flat' });
      assert.equal(ok.bindings.uniforms.length, 0);
      assert.doesNotMatch(ok.skia.source, /uniform|Derivative/);
      assert.equal(ok.skia.source.match(/float4 f\d+\(/g).length, 1);
      const pass = await build('a', gl);
      assert.match(pass.webgl2.fragment, /dFdx/);
      assert.equal(pass.skia, undefined);
      await assert.rejects(
        build('a', [...gl, ...skia], { ...local, entryPoint: 'forbidden' }),
        /shader\.wgsl:4:\d+: \[skia-runtime\].*Derivative/,
      );
      await assert.rejects(
        build('a', [...gpu, ...skia], { ...local, entryPoint: 'flat' }),
        /fragment must call/,
      );
      await assert.rejects(build('missing'), /shader\.wgsl:1:1: \[skia-runtime\].*missing/);
      await assert.rejects(build('missing', gpu), /\[webgpu-fragment\].*missing/);
    },
  );
});

test('bounded nested loops, branches, vector comparisons and mutable loads compile in Skia', async () => {
  await fixture(
    `fn taps(p:vec2f)->vec4f {
  var sum=vec4f(0.0);
  for(var y = -2; y <= 2; y++){
    for(var x = -2; x <= 2; x++){
      let v = vec2f(f32(x),f32(y));
      if (all(v <= p) && all(v>=vec2f(-1.0))) {
        sum += vec4f(exp(-dot(v,v)));
      }
    }
  }
  return sum / 10.0;
}
fn effect(p:vec2f)->vec4f {
    var value=taps(p);
    let saved=value;
    value+=vec4f(0.5);
    return vec4f(select(saved, value, p.x>0.5).rgb,1.0);
}`,
    async (build) => {
      const { skia } = await build('effect');
      assert.equal(skia.source.match(/for\(/g).length, 2);
      const kit = await createRequire(path.join(root, 'engine/skia-web/package.json'))(
        'canvaskit-wasm',
      )();
      let reason;
      const program = kit.RuntimeEffect.Make(skia.source, (e) => {
        reason = e;
      });
      assert.ok(program, reason);
      const surface = kit.MakeSurface(2, 1);
      const shader = program.makeShader([]);
      const paint = new kit.Paint();
      try {
        paint.setShader(shader);
        const canvas = surface.getCanvas();
        canvas.drawRect(kit.XYWHRect(0, 0, 2, 1), paint);
        const pixels = canvas.readPixels(0, 0, {
          width: 2,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          colorSpace: kit.ColorSpace.SRGB,
          alphaType: kit.AlphaType.Premul,
        });
        // Left pixel sees four taps before the store. Right sees six after it.
        const edge = Math.exp(-1);
        const left = (1 + edge) ** 2 / 10;
        const right = ((1 + edge) * (1 + 2 * edge)) / 10 + 0.5;
        assert.ok(Math.abs(pixels[0] - left * 255) < 1);
        assert.ok(Math.abs(pixels[4] - right * 255) < 1);
      } finally {
        paint.delete();
        shader.delete();
        surface.dispose();
        program.delete();
      }
    },
  );
});

test('a fragment may read its children with other coordinates than Skia through a shared function', async () => {
  const children = [{ name: 'input_image', sample: 'eval_input' }];
  const shader = (fragment, local) => `
@group(0) @binding(0) var input_image:texture_2d<f32>;
@group(0) @binding(1) var input_sampler:sampler;
fn eval_input(at:vec2f)->vec4f{return textureSampleLevel(input_image,input_sampler,at,0.0);}
fn twice(c:vec4f)->vec4f{return c*2.0;}
fn blur(at:vec2f,slack:f32)->vec4f{return twice(eval_input(at+slack));}
fn blur_local(p:vec2f)->vec4f{return ${local};}
@fragment fn shade(@location(0) uv:vec2f)->@location(0) vec4f{return ${fragment};}`;
  const both = [...gpu, ...skia];
  const opts = { ...local, entryPoint: 'blur_local', children };
  await fixture(shader('blur(uv,0.0)', 'blur(p,0.0001)'), async (build) => {
    const effect = await build('shade', both, opts);
    assert.match(effect.wgsl, /fn blur_local/);
    assert.equal(effect.skia.source.match(/\.eval\(/g).length, 1);
  });
  // Sharing a function that reads no child, or the adapter alone, leaves the kernel written twice.
  for (const [fragment, root] of [
    ['twice(eval_input(uv))', 'blur(p,0.0001)'],
    ['eval_input(uv)', 'blur(p,0.0001)'],
    ['blur(uv,0.0)', 'twice(eval_input(p))'],
  ])
    await fixture(shader(fragment, root), (build) =>
      assert.rejects(
        build('shade', both, opts),
        /or one it calls that reads every child/,
        fragment,
      ),
    );
});

test('a module of its own stages is compiled whole and is no effect', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-wgsl-module-'));
  try {
    const base = path.join(temp, 'whole');
    const source = `@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{return vec4f(f32(i));}
@fragment fn fragment()->@location(0) vec4f{return vec4f(1.0);}`;
    const build = (value, text = source) => {
      fs.writeFileSync(base + '.wgsl', text);
      const whole = { schema: 2, source: 'whole.wgsl', assetId: 'Whole' };
      const definition = { ...whole, requiredBackends: ['webgpu-module'], ...value };
      fs.writeFileSync(base + '.effect.json', JSON.stringify(definition));
      return compile(base);
    };
    const entryPoints = ['vertex', 'fragment'];
    assert.deepEqual(await build({ entryPoints }), {
      schema: 1,
      profile: 'urivf-shader-module',
      assetId: 'Whole',
      entryPoints,
      wgsl: source,
    });
    for (const wrong of [
      {},
      { entryPoints: [] },
      { entryPoints: ['a b'] },
      { entryPoints, entryPoint: 'fragment' },
      { entryPoints, schema: 1 },
      { entryPoints, skia: local },
      { entryPoints, requiredBackends: ['webgpu-module', ...gpu] },
    ])
      await assert.rejects(build(wrong), /webgpu-module stands alone/, JSON.stringify(wrong));
    // And an effect has one entry point.
    await assert.rejects(
      build({ entryPoints, entryPoint: 'fragment', requiredBackends: gpu }),
      /whole\.effect\.json:1:1/,
    );
    await assert.rejects(build({ entryPoints: ['vertex'] }), /\[webgpu-module\].*entry points/s);
    await assert.rejects(
      build({ entryPoints }, source.replace('vec4f(1.0)', 'missing')),
      /whole\.wgsl:2:\d+: \[webgpu-module\].*missing/s,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('the WebGL2 translation of schema 2 keeps what its entry point reaches', async () => {
  const source = `
struct Frame { input_size: vec2u, output_size: vec2u, origin: vec2f, scale: f32, time: f32 }
struct Parameters { gain: f32 }
@group(0) @binding(2) var<uniform> frame: Frame;
@group(1) @binding(0) var<uniform> parameters: Parameters;
fn both(v: vec4f) -> vec4f { return v * parameters.gain - -frame.time; }
fn only_first(p: vec2f) -> vec4f { return both(vec4f(p, p)); }
fn only_second(p: vec2f) -> vec4f { return vec4f(p.yx, p); }
@fragment fn first(@location(0) uv: vec2f) -> @location(0) vec4f { return only_first(uv); }
@fragment fn second(@location(0) uv: vec2f) -> @location(0) vec4f { return only_second(uv); }`;
  await fixture(source, async (build) => {
    const { webgl2 } = await build('first', gl);
    const [version, ...rest] = webgl2.fragment.split('\n');
    assert.equal(version, '#version 300 es');
    // One line of statements, and the line break that ends the file.
    assert.equal(rest.length, 2);
    assert.doesNotMatch(rest[0], /only_second|_group_\d|[;{}(),=] | [;{}(),=]|\s{2}/);
    assert.match(rest[0], /vec4 only_first\(vec2 p\)\{/);
    // The bindings name the blocks; the instances are named after where they are bound.
    for (const { name } of webgl2.bindings.uniforms) assert.ok(rest[0].includes(name), name);
    assert.match(rest[0], /uniform Parameters_block_\w+\{Parameters g1b0;\};/);
    assert.match(rest[0], /uniform Frame_block_\w+\{Frame g0b2;\};/);
    assert.match((await build('second', gl)).webgl2.fragment, /only_second/);
  });

  const glsl = [
    '#version 300 es',
    'precision highp float; // comment',
    'uniform Block { Data _group_1_binding_0_fs; };',
    'uniform Other { Data _group_0_binding_2_fs; };',
    'float g0b2 = 1.0;',
    'float unused(float x) { return x; }',
    'float helper(float x) {',
    // A negation after a subtraction keeps its space, or the two would read as a decrement.
    '  if (x > 0.0) { return x - - 1.0; }',
    '  return _group_1_binding_0_fs.a / _group_0_binding_2_fs.a;',
    '}',
    'void main() { color = vec4(helper(1.0)); }',
    '',
  ].join('\n');
  assert.equal(
    compactFragment(glsl),
    '#version 300 es\n' +
      'precision highp float;uniform Block{Data g1b0;};' +
      // A name the shader has already is not taken for an instance.
      'uniform Other{Data _group_0_binding_2_fs;};float g0b2=1.0;' +
      'float helper(float x){if(x>0.0){return x- -1.0;}return g1b0.a/_group_0_binding_2_fs.a;}' +
      'void main(){color=vec4(helper(1.0));}\n',
  );
  assert.throws(() => compactFragment('void main() {'), /Unbalanced/);
  assert.throws(() => compactFragment('float f() { return 1.0; }'), /no main/);
});

test('malformed WGSL, unbounded loops, oversized payloads and programs fail during compilation', async () => {
  await fixture('fn bad(p:vec2f)->vec4f{\nreturn bogus;\n}', (build) =>
    assert.rejects(build('bad'), /shader\.wgsl:2:\d+: \[skia-runtime\].*bogus/s),
  );
  await fixture(
    'fn spin(p:vec2f)->vec4f {var x=0;loop{if(f32(x)>p.x){break;} x++;}return vec4f(f32(x));}',
    (build) => assert.rejects(build('spin'), /bounded for loop/),
  );
  const members = Array.from({ length: 65 }, (_, i) => 'v' + i + ':vec4f,').join('\n');
  await fixture(
    `struct Large{${members}} @group(1) @binding(0) var<uniform> params:Large;fn big(p:vec2f)->vec4f{return params.v0;}`,
    (build) => assert.rejects(build('big'), /256 floats/),
  );
  await fixture(
    'fn big(p:vec2f)->vec4f{var v=p;' + 'v=sin(v);'.repeat(400) + 'return vec4f(v,v);}',
    (build) => assert.rejects(build('big'), /SkSL exceeds 16384/),
  );
  await fixture(
    'struct Large { v:array<vec4f,256> } @group(1) @binding(0) var<uniform> params:Large;' +
      '@fragment fn big(@location(0) p:vec2f)->@location(0) vec4f{return params.v[0];}',
    (build) => assert.rejects(build('big', gl), /WebGL2 effect exceeds its ASCII budget/),
  );
  await fixture(
    '//' +
      'a'.repeat(65536) +
      '\n@fragment fn big(@location(0) p:vec2f)->@location(0) vec4f{return vec4f(p,p);}',
    (build) => assert.rejects(build('big', gpu), /65536/),
  );
});

test('common sources follow the effect and keep the lines of each file in errors', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-wgsl-common-'));
  try {
    const write = (name, text) => fs.writeFileSync(path.join(temp, name), text);
    const define = (value) =>
      write('tint.effect.json', JSON.stringify({ assetId: 'Tint', entryPoint: 'tint', ...value }));
    const build = (source = 'tint.wgsl') =>
      compileEffect(
        path.join(temp, source),
        path.join(temp, 'tint.effect.json'),
        AbortSignal.timeout(1_200_000),
      );
    fs.mkdirSync(path.join(temp, 'common'));
    write('common/color.wgsl', 'fn half_of(c:vec4f)->vec4f {\n  return c * 0.5;\n}\n');
    write(
      'tint.wgsl',
      '@fragment fn tint(@location(0) p:vec2f)->@location(0) vec4f {\n  return half_of(vec4f(p, p));\n}',
    );
    const targets = { requiredBackends: gl, common: ['common/color.wgsl'] };
    define({ schema: 1, ...targets });
    const first = await build();
    assert.match(first.effect.webgl2.fragment, /half_of/);
    assert.equal(first.commonBytes.length, 1);

    // Schema 1 may name a source of another name, and only the one it was given.
    define({ schema: 1, source: 'tint.wgsl', ...targets });
    assert.deepEqual((await build()).effect, first.effect);
    define({ schema: 1, source: 'other.wgsl', ...targets });
    await assert.rejects(build(), /Expected source to be the relative path/);
    for (const common of ['common/color.wgsl', ['tint.wgsl'], ['a.wgsl', 'a.wgsl'], ['a.glsl']]) {
      define({ schema: 2, source: 'tint.wgsl', requiredBackends: gl, common });
      await assert.rejects(build(), /tint\.effect\.json:1:1 .*Expected common/);
    }

    define({ schema: 2, source: 'tint.wgsl', ...targets });
    write('common/color.wgsl', 'fn half_of(c:vec4f)->vec4f {\n  return missing;\n}\n');
    await assert.rejects(build(), /color\.wgsl:2:\d+: \[webgl2-fragment\].*missing/s);
    write('common/color.wgsl', 'fn half_of(c:vec4f)->vec4f {\n  return c;\n}\n');
    write(
      'tint.wgsl',
      '@fragment fn tint(@location(0) p:vec2f)->@location(0) vec4f {\n  return half_of(absent);\n}',
    );
    await assert.rejects(build(), /tint\.wgsl:2:\d+: .*absent/s);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
