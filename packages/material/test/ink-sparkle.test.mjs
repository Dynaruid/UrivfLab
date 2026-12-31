// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { Column, SizedBox } from '@urivf/core/framework/widgets/basic';
import { Canvas } from '@urivf/core/ui/canvas';
import { Color } from '@urivf/core/ui/color';
import { InkSparkle, InkWell, Scaffold } from '@urivf/material/widgets';
import effect from '../src/effects/ink-sparkle.effect.ts';
import { sparkle } from './ink-sparkle-frames.mjs';
import { mountApp } from './support.mjs';

const timeout = 1_200_000;

/** Flutter's uniforms in the order of their locations, and the floats of each. */
const flutter = [
  ['u_color', 4],
  // u_alpha, u_sparkle_alpha, u_blur and u_radius_scale, which Flutter packs into one vector.
  ['u_composite_1', 4],
  ['u_center', 2],
  ['u_max_radius', 1],
  ['u_resolution_scale', 2],
  ['u_noise_scale', 2],
  ['u_noise_phase', 1],
  ['u_circle1', 2],
  ['u_circle2', 2],
  ['u_circle3', 2],
  ['u_rotation1', 2],
  ['u_rotation2', 2],
  ['u_rotation3', 2],
];

/** Collects the runtime shaders painted until the test ends. */
function shaders(t) {
  const painted = [];
  const { drawRect, drawPaint } = Canvas.prototype;
  const watch = (paint) => {
    const shader = paint.snapshot().shader;
    if (shader?.kind === 'runtime') painted.push(shader);
  };
  Canvas.prototype.drawRect = function (rect, paint) {
    watch(paint);
    return drawRect.call(this, rect, paint);
  };
  Canvas.prototype.drawPaint = function (paint) {
    watch(paint);
    return drawPaint.call(this, paint);
  };
  t.after(() => Object.assign(Canvas.prototype, { drawRect, drawPaint }));
  return painted;
}

/** Frames hold 32-bit floats, and the recorded ones six decimals. */
const near = (actual, expected, label) =>
  assert.ok(
    Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)),
    `${label}: ${actual}, expected ${expected}`,
  );

test('the build gives InkSparkle the uniforms of Flutter in their order', () => {
  const { bindings, source } = effect.skia;
  assert.deepEqual(
    bindings.uniforms.map(({ sourceName, floatCount }) => [sourceName, floatCount]),
    flutter,
  );
  assert.deepEqual(
    bindings.uniforms.map(({ floatOffset }) => floatOffset),
    [0, 4, 8, 10, 11, 13, 15, 16, 18, 20, 22, 24, 26],
  );
  assert.equal(bindings.floatCount, 28);
  assert.deepEqual(bindings.children, []);
  assert.equal(effect.skia.coordinates, 'local');
  assert.match(source, /^uniform float4 u0;\nuniform float4 u1;\nuniform float2 u2;\n/);
});

test(
  'a splash with the fixed seed spreads, sparkles and ends as before',
  { timeout },
  async (t) => {
    const painted = shaders(t);
    const { width, height, position, color, duration, frames } = sparkle;
    const view = await mountApp(
      t,
      new Scaffold({
        body: new Column(
          [
            new InkWell({
              onTap() {},
              splashFactory: InkSparkle.constantTurbulenceSeedSplashFactory,
              splashColor: new Color(color),
              child: new SizedBox(width, height),
            }),
          ],
          { crossAlign: 'start' },
        ),
      }),
    );
    assert.deepEqual(painted, [], 'nothing is painted before the touch');

    let now = 0;
    const frameAt = async (at) => {
      painted.length = 0;
      await view.pump(at - now);
      now = at;
      return painted;
    };
    view.pointer('down', ...position);
    const [first, ...more] = await frameAt(0);
    assert.deepEqual(more, [], 'one splash paints once a frame');
    // The shader is the module the build wrote from the WGSL, for Skia and for the passes.
    assert.equal(first.source, effect.skia.source);
    assert.equal(JSON.parse(first.gpu).wgsl.source, effect.wgsl);
    assert.equal(first.uniforms.length, 28);
    // At the touch: no radius or opacity yet, the seed as the noise phase, and the reach of the box.
    assert.deepEqual(first.uniforms.slice(4, 10), [0, 0, 1, 0, ...position]);
    near(first.uniforms[10], (Math.hypot(width, height) / 2) * 2.3, 'target radius');
    near(first.uniforms[15], 1.337, 'noise phase');

    for (const { at, uniforms } of frames) {
      const [shader, ...others] = await frameAt(at);
      assert.deepEqual(others, [], `one paint at ${at} ms`);
      assert.equal(shader.source, effect.skia.source);
      assert.equal(shader.uniforms.length, uniforms.length);
      for (const [index, value] of uniforms.entries())
        near(shader.uniforms[index], value, `float ${index} at ${at} ms`);
    }
    // The wave reaches the middle of the box and full size before the splash fades out.
    const by = (at) => frames.find((frame) => frame.at === at).uniforms;
    assert.deepEqual(by(200).slice(8, 10), [width / 2, height / 2]);
    assert.ok(by(16)[7] < by(100)[7] && by(100)[7] < by(200)[7] && by(200)[7] < by(400)[7]);
    assert.equal(by(600)[7], 1);
    assert.deepEqual(by(100).slice(4, 6), [1, 1]);
    assert.ok(by(400)[4] < by(400)[5], 'the sparkles outlast the wave');

    const [last, ...after] = await frameAt(duration);
    assert.deepEqual(after, []);
    assert.deepEqual(last.uniforms.slice(4, 8), [0, 0, 1, 1], 'the last frame is transparent');
    assert.deepEqual(await frameAt(duration + 16), [], 'the finished splash paints nothing');
    view.pointer('up', ...position);
    await view.pumpAndSettle(16, 120);
    assert.deepEqual(await frameAt(duration + 2000), []);
  },
);
