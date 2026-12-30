// SPDX-License-Identifier: BSD-3-Clause
// A blur whose strength runs along one axis of its bounds, with the passes the Ganesh renderer
// draws for one (`engine/skia-web/src/variable-blur.ts`) and the same SkSL.
import { blendModes } from '@urivf/core/ui/paint';
import type { VariableBlurFilterSnapshot } from '@urivf/core/ui/paint-effects-data';
import resample from '../assets/shaders/blur_resample.sksl';
import gaussianPass from '../assets/shaders/variable_blur.sksl';
import mixLevelsPass from '../assets/shaders/variable_blur_mix.sksl';
import ramp from '../assets/shaders/variable_blur_ramp.sksl';
import { PaintError } from './paint.ts';
import type { Arena, RuntimeProgram } from './paint.ts';
import { invert3, multiply3, scale3, translate3 } from './scene.ts';
import type { Matrix, Scene } from './scene.ts';

const gaussian = ramp + '\n' + gaussianPass;
const mixLevels = ramp + '\n' + mixLevelsPass;

/** Reconstruction ends at half resolution for depth 2 and quarter resolution thereafter. */
const kawaseSigmas = [0, 2, 3.5824, 7.1995, 15.2698, 30.9597, 62.1276, 124.3597] as const;

/** The SkSL the blur runs, for a surface that checks its effects before it draws. */
export const variableBlurSources = [resample, gaussian, mixLevels] as const;

interface Level {
  readonly image: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The shader of a variable blur of `capture`, an image of the pixels under it. Shaders go to
 * `arena`; images are the scene's.
 */
export function variableBlurShader(
  scene: Scene,
  arena: Arena,
  effect: (source: string) => RuntimeProgram,
  capture: Level,
  captureToLocal: Matrix,
  filter: VariableBlurFilterSnapshot,
): number {
  const { skia } = scene,
    { m } = skia;
  const { bounds, startSigma, endSigma, quality } = filter;
  const vertical = filter.axis === 'vertical';
  const { width, height } = capture;
  const localToCapture = invert3(captureToLocal);
  if (!localToCapture) throw new PaintError('Variable blur capture transform is singular');
  const xx = localToCapture[0]!,
    xy = localToCapture[1]!;
  const yx = localToCapture[3]!,
    yy = localToCapture[4]!;
  const scaleX = Math.hypot(xx, yx);
  const scaleY = Math.hypot(xy, yy);
  const axisAligned =
    xy === 0 &&
    yx === 0 &&
    localToCapture[6] === 0 &&
    localToCapture[7] === 0 &&
    localToCapture[8] === 1;
  const rampTranslation = localToCapture[vertical ? 5 : 2]!;
  const deviceScale = vertical ? scaleY : scaleX;
  const maxSigma = Math.max(startSigma, endSigma) * deviceScale;
  const minSigma = Math.min(startSigma, endSigma) * deviceScale;
  const parameters = [
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    startSigma,
    endSigma,
    Number(vertical),
  ];

  const toLocal = (w: number, h: number): number[] =>
    multiply3(captureToLocal, scale3(width / w, height / h));
  const sample = (level: Level, matrix = toLocal(level.width, level.height)): number =>
    arena.take(scene.sample(level.image, 0, true, matrix));
  const bind = (source: string, uniforms: readonly number[], children: readonly number[]) => {
    const program = effect(source);
    if (program.floats !== uniforms.length)
      throw new PaintError('A variable blur pass does not take its uniforms');
    return arena.take(
      skia.own(
        'ref',
        m._sk_runtime_effect_make_shader(
          program.pointer,
          skia.floats(uniforms),
          uniforms.length,
          skia.ints(children),
          children.length,
          0,
        ),
        'variable blur pass',
      ),
    );
  };
  /** Draws a shader over a surface of its own, whose pixels `matrix` maps to local space. */
  const raster = (shader: number, w: number, h: number, matrix = toLocal(w, h)): Level => {
    const inverse = invert3(matrix);
    if (!inverse) throw new PaintError('Variable blur pass transform is singular');
    const surface = skia.own('ref', m._sk_offscreen_new(w, h), `${w}x${h} blur pass`);
    try {
      const paint = skia.own('paint', m._sk_paint_new(), 'paint');
      try {
        const canvas = m._sk_offscreen_canvas(surface);
        m._sk_canvas_set_matrix(
          canvas,
          ...(inverse as [number, number, number, number, number, number, number, number, number]),
        );
        // The pass replaces what the surface held.
        m._sk_paint_set_blend_mode(paint, blendModes.indexOf('src'));
        m._sk_paint_set_shader(paint, shader);
        m._sk_canvas_draw_paint(canvas, paint);
        return { image: scene.snapshot({ surface }), width: w, height: h };
      } finally {
        skia.drop(paint);
      }
    } finally {
      skia.drop(surface);
    }
  };
  const resampled = (level: Level, w: number, h: number, upsample: boolean): Level => {
    const matrix = toLocal(level.width, level.height);
    const pass = bind(
      resample,
      [matrix[0]!, matrix[3]!, matrix[1]!, matrix[4]!, Number(upsample)],
      [sample(level)],
    );
    return raster(pass, w, h);
  };
  const gaussianTarget = (w: number, h: number, band: readonly [number, number]) => {
    const matrix = toLocal(w, h);
    const full = { w, h, matrix };
    // The second pass samples across the ramp. On a capture along the axes it never needs a
    // neighbouring row (column for horizontal ramps).
    if (!axisAligned) return full;
    const origin = vertical ? bounds.y : bounds.x;
    const length = vertical ? bounds.height : bounds.width;
    if (length < 0.001) return full;
    const start = startSigma * deviceScale,
      delta = (endSigma - startSigma) * deviceScale;
    const levelLength = vertical ? h : w;
    const scale = levelLength / (vertical ? height : width);
    const axisScale = vertical ? yy : xx;
    const levelPixel = (t: number) =>
      ((origin + length * Math.max(0, Math.min(1, t))) * axisScale + rampTranslation) * scale;
    const a = levelPixel(delta === 0 ? 0 : (band[0] - start) / delta);
    const b = levelPixel(delta === 0 ? 1 : (band[1] - start) / delta);
    // Keep the original texel grid and the neighbours linear sampling reads.
    const from = Math.max(0, Math.floor(Math.min(a, b)) - 1);
    const to = Math.min(levelLength, Math.ceil(Math.max(a, b)) + 1);
    if (from >= to || (from === 0 && to === levelLength)) return full;
    return {
      w: vertical ? w : to - from,
      h: vertical ? to - from : h,
      matrix: multiply3(matrix, translate3(vertical ? 0 : from, vertical ? from : 0)),
    };
  };
  const gaussianLevel = (
    source: Level,
    band: readonly [number, number],
    fast = false,
    sigmaCap = Math.max(startSigma, endSigma),
  ): number => {
    const w = source.width,
      h = source.height;
    const firstDirection = vertical ? [0, 1] : [1, 0];
    const secondDirection = vertical ? [1, 0] : [0, 1];
    const pixelsX = Math.hypot((xx * w) / width, (yx * h) / height);
    const pixelsY = Math.hypot((xy * w) / width, (yy * h) / height);
    const pass = (input: number, direction: readonly number[], pixelsPerUnit: number) =>
      bind(
        gaussian,
        [...parameters, ...direction, pixelsPerUnit, deviceScale, ...band, Number(fast), sigmaCap],
        [input],
      );
    // Blur along the gradient first. The cross pass then samples a constant sigma.
    const target = gaussianTarget(w, h, band);
    const along = pass(sample(source), firstDirection, vertical ? pixelsY : pixelsX);
    const intermediate = raster(along, target.w, target.h, target.matrix);
    const across = pass(
      sample(intermediate, target.matrix),
      secondDirection,
      vertical ? pixelsX : pixelsY,
    );
    return sample(raster(across, target.w, target.h, target.matrix), target.matrix);
  };
  const mix = (fine: number, coarse: number, low: number, high: number, variance = false) =>
    bind(mixLevels, [...parameters, deviceScale, low, high, Number(variance)], [fine, coarse]);
  const down = (input: Level) =>
    resampled(input, Math.ceil(input.width / 2), Math.ceil(input.height / 2), false);

  const adaptive = (fast: boolean): number => {
    const half = down(capture);
    if (maxSigma <= 4)
      return mix(gaussianLevel(capture, [0, 4], fast), gaussianLevel(half, [2, 8], fast), 2, 4);
    const quarter = down(half);
    if (minSigma >= 8) return gaussianLevel(quarter, [4, maxSigma + 1], fast);
    const fine =
      minSigma >= 4
        ? gaussianLevel(half, [2, 8], fast)
        : mix(gaussianLevel(capture, [0, 4], fast), gaussianLevel(half, [2, 8], fast), 2, 4);
    return mix(fine, gaussianLevel(quarter, [4, maxSigma + 1], fast), 4, 8);
  };
  const kawase = (): number => {
    const detail = gaussianLevel(capture, [0, maxSigma + 1], false, 2 / deviceScale);
    const pyramid = [capture, down(capture)];
    let result = detail;
    for (let depth = 2; depth < kawaseSigmas.length; depth++) {
      pyramid.push(down(pyramid[depth - 1]!));
      const finish = depth === 2 ? 1 : 2;
      let image = pyramid[depth]!;
      for (let level = depth - 1; level >= finish; level--) {
        const size = pyramid[level]!;
        image = resampled(image, size.width, size.height, true);
      }
      const upperSigma = kawaseSigmas[depth]!;
      result = mix(result, sample(image), kawaseSigmas[depth - 1]!, upperSigma, true);
      if (maxSigma <= upperSigma) break;
    }
    return result;
  };

  if (maxSigma < 0.2) return sample(capture);
  if (quality === 'full' || (maxSigma <= 2 && quality !== 'quarter'))
    return gaussianLevel(capture, [0, maxSigma + 1]);
  if (quality === 'quarter') return gaussianLevel(down(down(capture)), [0, maxSigma + 1]);
  if (quality === 'dualKawase') return kawase();
  return adaptive(quality === 'fastAdaptive');
}
