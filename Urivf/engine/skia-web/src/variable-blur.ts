// SPDX-License-Identifier: BSD-3-Clause
import type { CanvasKit, Image, RuntimeEffect, Shader, Surface } from 'canvaskit-wasm';
import type { RuntimeProgramCache } from '@urivf/core/hosting/runtime-program-cache';
import type { VariableBlurFilterSnapshot } from '@urivf/core/ui/paint-effects-data';

const ramp = `
uniform float4 region;
uniform float2 sigmas;
uniform float vertical;
float sigmaAt(float2 point) {
  float2 position = (point - region.xy) / max(region.zw, float2(0.001));
  return mix(sigmas.x, sigmas.y, clamp(vertical > 0.5 ? position.y : position.x, 0.0, 1.0));
}`;

const gaussian =
  ramp +
  `
uniform shader inputImage;
uniform float2 direction;
uniform float pixelsPerUnit;
uniform float deviceScale;
uniform float2 sigmaBand;
uniform float fast;
uniform float sigmaCap;
half4 main(float2 point) {
  half4 center = inputImage.eval(point);
  float sigma = min(sigmaAt(point), sigmaCap);
  float deviceSigma = sigma * deviceScale;
  if (deviceSigma < sigmaBand.x || deviceSigma > sigmaBand.y) return center;
  float workingSigma = sigma * pixelsPerUnit;
  if (workingSigma < 0.2) return center;
  float radius = 3.0 * sigma;
  float count = min(64.0, ceil(3.0 * workingSigma));
  float stepSize = radius / count;
  float z = 3.0 / count;
  float ratio = exp(-0.5 * z * z);
  float ratioStep = ratio * ratio;
  float weight = 1.0;
  float total = 1.0;
  float4 sum = float4(center);
  bool paired = fast > 0.5 && count >= 4.0;
  for (int index = 0; index < 64; ++index) {
    float tap = paired ? 2.0 * float(index) + 1.0 : float(index) + 1.0;
    if (tap > count) break;
    weight *= ratio;
    ratio *= ratioStep;
    float combined = weight;
    float position = tap;
    // Linear sampling combines adjacent weights in a single texture read.
    if (paired && tap + 1.0 <= count) {
      weight *= ratio;
      ratio *= ratioStep;
      combined += weight;
      position += weight / combined;
    }
    float2 offset = direction * (position * stepSize);
    sum += combined * (float4(inputImage.eval(point + offset)) +
                       float4(inputImage.eval(point - offset)));
    total += 2.0 * combined;
  }
  return half4(sum / total);
}`;

const mixLevels =
  ramp +
  `
uniform shader fine;
uniform shader coarse;
uniform float scale;
uniform float2 interval;
uniform float interpolateVariance;
half4 main(float2 point) {
  float sigma = sigmaAt(point) * scale;
  if (sigma <= interval.x) return fine.eval(point);
  if (sigma >= interval.y) return coarse.eval(point);
  float weight = interpolateVariance > 0.5
    ? (sigma * sigma - interval.x * interval.x) /
      (interval.y * interval.y - interval.x * interval.x)
    : (sigma - interval.x) / (interval.y - interval.x);
  return mix(fine.eval(point), coarse.eval(point), half(weight));
}`;

const resample = `
uniform shader inputImage;
uniform float4 texel;
uniform float upsample;
half4 main(float2 point) {
  float2 x = texel.xy;
  float2 y = texel.zw;
  float4 diagonals;
  if (upsample < 0.5) {
    diagonals = float4(inputImage.eval(point + x + y)) +
                float4(inputImage.eval(point + x - y)) +
                float4(inputImage.eval(point - x + y)) +
                float4(inputImage.eval(point - x - y));
    return half4((4.0 * float4(inputImage.eval(point)) + diagonals) / 8.0);
  }
  diagonals = float4(inputImage.eval(point + (x + y) * 0.5)) +
              float4(inputImage.eval(point + (x - y) * 0.5)) +
              float4(inputImage.eval(point - (x - y) * 0.5)) +
              float4(inputImage.eval(point - (x + y) * 0.5));
  float4 edges = float4(inputImage.eval(point + x)) + float4(inputImage.eval(point - x)) +
                 float4(inputImage.eval(point + y)) + float4(inputImage.eval(point - y));
  return half4((2.0 * diagonals + edges) / 12.0);
}`;

// Reconstruction ends at half resolution for depth 2 and quarter resolution thereafter.
const kawaseSigmas = [0, 2, 3.5824, 7.1995, 15.2698, 30.9597, 62.1276, 124.3597] as const;

export function createVariableBlurShader(
  ck: CanvasKit,
  programs: RuntimeProgramCache<RuntimeEffect>,
  surface: Surface,
  capture: Image,
  captureToLocal: number[],
  filter: VariableBlurFilterSnapshot,
): Shader {
  const { bounds, startSigma, endSigma, quality } = filter;
  const vertical = filter.axis === 'vertical';
  const width = capture.width(),
    height = capture.height();
  const localToCapture = ck.Matrix.invert(captureToLocal);
  if (!localToCapture) throw new Error('Variable blur capture transform is singular');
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
  const ownedImages = new Set<Image>();
  const ownedShaders = new Set<Shader>();

  function toLocal(w: number, h: number): number[] {
    return ck.Matrix.multiply(captureToLocal, ck.Matrix.scaled(width / w, height / h));
  }
  function sample(image: Image, matrix = toLocal(image.width(), image.height())): Shader {
    const shader = image.makeShaderOptions(
      ck.TileMode.Clamp,
      ck.TileMode.Clamp,
      ck.FilterMode.Linear,
      ck.MipmapMode.None,
      matrix,
    );
    if (!shader) throw new Error('CanvasKit could not sample the variable blur capture');
    ownedShaders.add(shader);
    return shader;
  }
  function bind(source: string, uniforms: number[], children: Shader[]): Shader {
    const shader = programs.get(source).makeShaderWithChildren(uniforms, children);
    if (!shader) throw new Error('CanvasKit could not bind a variable blur pass');
    ownedShaders.add(shader);
    return shader;
  }
  function raster(shader: Shader, w: number, h: number, matrix = toLocal(w, h)): Image {
    const target = surface.makeSurface({
      width: w,
      height: h,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Premul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!target) throw new Error('CanvasKit could not allocate a variable blur pass');
    try {
      const paint = new ck.Paint();
      try {
        const canvas = target.getCanvas();
        canvas.concat(ck.Matrix.invert(matrix)!);
        paint.setBlendMode(ck.BlendMode.Src);
        paint.setShader(shader);
        canvas.drawPaint(paint);
        const image = target.makeImageSnapshot();
        ownedImages.add(image);
        return image;
      } finally {
        paint.delete();
      }
    } finally {
      target.delete();
    }
  }
  function retire(resource: Image | Shader): void {
    ownedImages.delete(resource as Image);
    ownedShaders.delete(resource as Shader);
    resource.delete();
  }
  function resampled(image: Image, w: number, h: number, upsample: boolean): Image {
    const matrix = toLocal(image.width(), image.height());
    const input = sample(image);
    const pass = bind(
      resample,
      [matrix[0]!, matrix[3]!, matrix[1]!, matrix[4]!, Number(upsample)],
      [input],
    );
    const output = raster(pass, w, h);
    retire(pass);
    retire(input);
    return output;
  }
  function gaussianTarget(w: number, h: number, band: readonly [number, number]) {
    const matrix = toLocal(w, h);
    const full = { w, h, matrix };
    // The second pass samples perpendicular to the ramp. On an axis-aligned
    // capture it never needs a neighbouring row (column for horizontal ramps).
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
    // Keep the original texel grid and the neighbours used by linear sampling.
    const from = Math.max(0, Math.floor(Math.min(a, b)) - 1);
    const to = Math.min(levelLength, Math.ceil(Math.max(a, b)) + 1);
    if (from >= to || (from === 0 && to === levelLength)) return full;
    return {
      w: vertical ? w : to - from,
      h: vertical ? to - from : h,
      matrix: ck.Matrix.multiply(
        matrix,
        ck.Matrix.translated(vertical ? 0 : from, vertical ? from : 0),
      ),
    };
  }
  function gaussianLevel(
    source: Image,
    band: readonly [number, number],
    fast = false,
    sigmaCap = Math.max(startSigma, endSigma),
  ): Shader {
    const w = source.width(),
      h = source.height();
    const firstDirection = vertical ? [0, 1] : [1, 0];
    const secondDirection = vertical ? [1, 0] : [0, 1];
    const pixelsX = Math.hypot((xx * w) / width, (yx * h) / height);
    const pixelsY = Math.hypot((xy * w) / width, (yy * h) / height);
    const pass = (input: Shader, direction: number[], pixelsPerUnit: number) =>
      bind(
        gaussian,
        [...parameters, ...direction, pixelsPerUnit, deviceScale, ...band, Number(fast), sigmaCap],
        [input],
      );

    // Blur along the gradient first. The cross pass then samples a constant sigma.
    const target = gaussianTarget(w, h, band);
    const firstInput = sample(source);
    const along = pass(firstInput, firstDirection, vertical ? pixelsY : pixelsX);
    const intermediate = raster(along, target.w, target.h, target.matrix);
    retire(along);
    retire(firstInput);
    const acrossInput = sample(intermediate, target.matrix);
    const across = pass(acrossInput, secondDirection, vertical ? pixelsX : pixelsY);
    const output = raster(across, target.w, target.h, target.matrix);
    retire(across);
    retire(acrossInput);
    retire(intermediate);
    return sample(output, target.matrix);
  }
  const mix = (fine: Shader, coarse: Shader, low: number, high: number, variance = false) =>
    bind(mixLevels, [...parameters, deviceScale, low, high, Number(variance)], [fine, coarse]);
  const down = (input: Image) =>
    resampled(input, Math.ceil(input.width() / 2), Math.ceil(input.height() / 2), false);

  function adaptive(fast: boolean): Shader {
    const half = down(capture);
    if (maxSigma <= 4) {
      return mix(gaussianLevel(capture, [0, 4], fast), gaussianLevel(half, [2, 8], fast), 2, 4);
    }
    const quarter = down(half);
    if (minSigma >= 8) return gaussianLevel(quarter, [4, maxSigma + 1], fast);
    const fine =
      minSigma >= 4
        ? gaussianLevel(half, [2, 8], fast)
        : mix(gaussianLevel(capture, [0, 4], fast), gaussianLevel(half, [2, 8], fast), 2, 4);
    return mix(fine, gaussianLevel(quarter, [4, maxSigma + 1], fast), 4, 8);
  }
  function kawase(): Shader {
    const detail = gaussianLevel(capture, [0, maxSigma + 1], false, 2 / deviceScale);
    const pyramid = [capture, down(capture)];
    let result = detail;
    for (let depth = 2; depth < kawaseSigmas.length; depth++) {
      pyramid.push(down(pyramid[depth - 1]!));
      const finish = depth === 2 ? 1 : 2;
      let image = pyramid[depth]!;
      for (let level = depth - 1; level >= finish; level--) {
        const size = pyramid[level]!;
        const reconstructed = resampled(image, size.width(), size.height(), true);
        if (image !== pyramid[depth]) retire(image);
        image = reconstructed;
      }
      const upperSigma = kawaseSigmas[depth]!;
      result = mix(result, sample(image), kawaseSigmas[depth - 1]!, upperSigma, true);
      if (maxSigma <= upperSigma) break;
    }
    return result;
  }

  try {
    let result: Shader;
    if (maxSigma < 0.2) result = sample(capture);
    else if (quality === 'full' || (maxSigma <= 2 && quality !== 'quarter'))
      result = gaussianLevel(capture, [0, maxSigma + 1]);
    else if (quality === 'quarter') result = gaussianLevel(down(down(capture)), [0, maxSigma + 1]);
    else if (quality === 'dualKawase') result = kawase();
    else result = adaptive(quality === 'fastAdaptive');
    // Runtime shaders retain their image and shader children.
    ownedShaders.delete(result);
    return result;
  } finally {
    for (const shader of ownedShaders) shader.delete();
    for (const image of ownedImages) image.delete();
  }
}
