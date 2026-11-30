// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Adapted from dart:ui ImageFilter; native descriptions are recorded values.
import { freezeImageFilter } from './paint-effects-data.ts';
import type {
  ImageFilterSnapshot,
  TileMode,
  FilterQuality,
  VariableBlurQuality,
} from './paint-effects-data.ts';
import type { Rect } from './types.ts';
import { encodeWebGL2Effect } from './webgl2-effect.ts';
import type { WebGL2EffectAssets } from './webgl2-effect.ts';
export type { VariableBlurQuality } from './paint-effects-data.ts';
export type { WebGL2EffectAssets } from './webgl2-effect.ts';
const passthrough =
  'uniform shader inputImage; half4 main(float2 p) { return inputImage.eval(p); }';
const variableBlurSource = `
uniform shader inputImage;
uniform float4 region;
uniform float4 sigmas;
uniform float axis;
half4 main(float2 point) {
  float2 location = (point - region.xy) / max(region.zw, float2(0.001));
  float t = axis < 0.0 ? 0.0 : clamp(axis < 0.5 ? location.x : location.y, 0.0, 1.0);
  float2 sigma = mix(sigmas.xy, sigmas.zw, t);
  half4 total = half4(0);
  float weightSum = 0;
  for (int y = -2; y <= 2; ++y) {
    for (int x = -2; x <= 2; ++x) {
      float2 tap = float2(float(x), float(y));
      float2 samplePoint = point + tap * sigma * 1.25;
      if (all(greaterThanEqual(samplePoint, region.xy)) &&
          all(lessThan(samplePoint, region.xy + region.zw))) {
        float weight = exp(-0.78125 * dot(tap, tap));
        total += inputImage.eval(samplePoint) * half(weight);
        weightSum += weight;
      }
    }
  }
  return weightSum > 0.0 ? total / half(weightSum) : half4(0);
}`;
export abstract class ImageFilter {
  protected constructor() {}
  abstract snapshot(): ImageFilterSnapshot;
  static blur({
    sigmaX = 0,
    sigmaY = 0,
    tileMode = null,
    bounds = null,
  }: {
    readonly sigmaX?: number;
    readonly sigmaY?: number;
    readonly tileMode?: TileMode | null;
    readonly bounds?: Rect | null;
  } = {}): ImageFilter {
    return new ValueImageFilter({ kind: 'blur', sigmaX, sigmaY, tileMode, bounds });
  }
  static dilate({
    radiusX = 0,
    radiusY = 0,
  }: { readonly radiusX?: number; readonly radiusY?: number } = {}): ImageFilter {
    return new ValueImageFilter({ kind: 'dilate', radiusX, radiusY });
  }
  static erode({
    radiusX = 0,
    radiusY = 0,
  }: { readonly radiusX?: number; readonly radiusY?: number } = {}): ImageFilter {
    return new ValueImageFilter({ kind: 'erode', radiusX, radiusY });
  }
  static matrix(
    matrix4: ArrayLike<number>,
    { filterQuality = 'medium' }: { readonly filterQuality?: FilterQuality } = {},
  ): ImageFilter {
    return new ValueImageFilter({ kind: 'matrix', matrix: Array.from(matrix4), filterQuality });
  }
  static compose({
    outer,
    inner,
  }: {
    readonly outer: ImageFilter;
    readonly inner: ImageFilter;
  }): ImageFilter {
    return new ComposeImageFilter(outer, inner);
  }
  static get isShaderFilterSupported(): boolean {
    return false;
  }
  /** Runtime SkSL layer filters are available on the CanvasKit host. */
  static get isRuntimeFilterSupported(): boolean {
    return true;
  }
  static shader(
    program: { readonly source: string; readonly uniforms: readonly number[] },
    options: { readonly bounds: Rect; readonly samplingRadius?: number },
  ): ImageFilter;
  static shader(_fragmentShader: unknown): never;
  static shader(
    program: unknown,
    options?: { readonly bounds: Rect; readonly samplingRadius?: number },
  ): ImageFilter {
    if (
      !options ||
      !program ||
      typeof program !== 'object' ||
      !('source' in program) ||
      typeof program.source !== 'string' ||
      !('uniforms' in program) ||
      !Array.isArray(program.uniforms)
    )
      throw new TypeError('A SkSL layer filter requires source, float uniforms and bounds');
    return new ValueImageFilter({
      kind: 'runtimeFilter',
      source: program.source,
      uniforms: program.uniforms,
      bounds: options.bounds,
      samplingRadius: options.samplingRadius ?? 0,
    });
  }
  /** Run a compiled WGSL fragment over a display backdrop. Provide SkSL for isolated layers. */
  static webGL2Backdrop(
    assets: WebGL2EffectAssets,
    {
      bounds,
      samplingRadius = 0,
      parameters = new Uint8Array(),
      time = 0,
      fallback = { source: passthrough, uniforms: [] },
    }: {
      readonly bounds: Rect;
      readonly samplingRadius?: number;
      readonly parameters?: Uint8Array;
      readonly time?: number;
      readonly fallback?: { readonly source: string; readonly uniforms: readonly number[] };
    },
  ): ImageFilter {
    return new ValueImageFilter({
      kind: 'runtimeFilter',
      webGL2: encodeWebGL2Effect(assets, parameters, time),
      source: fallback.source,
      uniforms: fallback.uniforms,
      bounds,
      samplingRadius,
    });
  }
  /** An axis-aligned sigma ramp. Omit quality to use the original 25-tap kernel. */
  static variableBlur({
    bounds,
    startSigma,
    endSigma,
    axis = 'vertical',
    quality,
  }: {
    readonly bounds: Rect;
    readonly startSigma: number;
    readonly endSigma: number;
    readonly axis?: 'horizontal' | 'vertical';
    readonly quality?: VariableBlurQuality;
  }): ImageFilter {
    if (startSigma < 0 || endSigma < 0) throw new RangeError('Blur sigma must be nonnegative');
    if (quality !== undefined)
      return new ValueImageFilter({
        kind: 'variableBlur',
        bounds,
        startSigma,
        endSigma,
        axis,
        quality,
      });
    return boundedBlur(
      bounds,
      startSigma,
      startSigma,
      endSigma,
      endSigma,
      axis === 'horizontal' ? 0 : 1,
    );
  }
  get debugShortDescription(): string {
    return this.snapshot().kind;
  }
}
/** @internal Convert a bounds-normalized Gaussian to the same scene sampling filter. */
export function boundedBlur(
  bounds: Rect,
  x: number,
  y: number,
  xEnd = x,
  yEnd = y,
  axis = -1,
): ImageFilter {
  return ImageFilter.shader(
    {
      source: variableBlurSource,
      uniforms: [bounds.x, bounds.y, bounds.width, bounds.height, x, y, xEnd, yEnd, axis],
    },
    { bounds, samplingRadius: Math.max(x, y, xEnd, yEnd) * 2.5 },
  );
}
class ValueImageFilter extends ImageFilter {
  private readonly description: ImageFilterSnapshot;
  constructor(value: ImageFilterSnapshot) {
    super();
    this.description = freezeImageFilter(value);
  }
  snapshot(): ImageFilterSnapshot {
    return this.description;
  }
}
/** Source native composition is lazy and retained after its first conversion. */
class ComposeImageFilter extends ImageFilter {
  private nativeDescription: ImageFilterSnapshot | undefined;
  constructor(
    private readonly outer: ImageFilter,
    private readonly inner: ImageFilter,
  ) {
    super();
  }
  snapshot(): ImageFilterSnapshot {
    return (this.nativeDescription ??= freezeImageFilter({
      kind: 'compose',
      outer: this.outer.snapshot(),
      inner: this.inner.snapshot(),
    }));
  }
}
