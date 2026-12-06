// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { RuntimeProgramCache } from '@urivf/core/hosting/runtime-program-cache';
import { createVariableBlurShader } from '../engine/skia-web/dist/variable-blur.js';

test('adaptive blur keeps the capture texel grid when rendering only the used sigma bands', async (t) => {
  const ck = await CanvasKitInit();
  const width = 111,
    height = 103;
  const info = {
    width,
    height,
    colorType: ck.ColorType.RGBA_8888,
    colorSpace: ck.ColorSpace.SRGB,
    alphaType: ck.AlphaType.Premul,
  };
  const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
    i % 4 === 3
      ? 255
      : (Math.floor(i / 4) * 17 + Math.floor(i / (4 * width)) * 23 + (i % 4) * 11) % 251,
  );
  const capture = ck.MakeImage(info, pixels, width * 4);
  const surface = ck.MakeSurface(width, height);
  const programs = new RuntimeProgramCache(
    (source) => ck.RuntimeEffect.Make(source),
    (p) => p.delete(),
  );
  t.after(() => {
    programs.dispose();
    capture.delete();
    surface.dispose();
  });

  function render(axis, startSigma, endSigma, matrix) {
    const bounds = { x: 2.25, y: 14.5, width: 36.5, height: 31.75 };
    const filter = {
      kind: 'variableBlur',
      axis,
      bounds,
      startSigma,
      endSigma,
      quality: 'fastAdaptive',
    };
    let passPixels = 0;
    const targets = {
      makeSurface(info) {
        passPixels += info.width * info.height;
        return surface.makeSurface(info);
      },
    };
    const shader = createVariableBlurShader(ck, programs, targets, capture, matrix, filter);
    const paint = new ck.Paint();
    const canvas = surface.getCanvas();
    canvas.clear(ck.TRANSPARENT);
    canvas.save();
    try {
      canvas.concat(ck.Matrix.invert(matrix));
      paint.setShader(shader);
      canvas.drawRect(ck.XYWHRect(bounds.x, bounds.y, bounds.width, bounds.height), paint);
      return { pixels: canvas.readPixels(0, 0, info), passPixels };
    } finally {
      canvas.restore();
      paint.delete();
      shader.delete();
    }
  }
  for (const [axis, start, end] of [
    ['vertical', 16, 0],
    ['horizontal', 0, 12],
  ]) {
    const matrix = [0.5, 0, -2.25, 0, 0.5, 8.125, 0, 0, 1];
    const cropped = render(axis, start, end, matrix);
    // A subpixel shear selects the general transform path without moving a texel appreciably.
    matrix[1] = 1e-12;
    const reference = render(axis, start, end, matrix);
    assert.ok(cropped.passPixels < reference.passPixels / 2);
    assert.ok(reference.pixels.some((v, i) => i % 4 === 0 && v > 0));
    assert.ok(cropped.pixels.every((v, i) => Math.abs(v - reference.pixels[i]) <= 1));
  }
});
