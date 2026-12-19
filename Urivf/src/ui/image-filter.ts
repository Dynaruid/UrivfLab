// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Adapted from dart:ui ImageFilter; native descriptions are recorded values.
import boundedBlurSource from '../../assets/shaders/bounded_blur.sksl';
import passthrough from '../../assets/shaders/passthrough.sksl';
import { freezeImageFilter } from './paint-effects-data.ts';
import type {
  ImageFilterSnapshot,
  TileMode,
  FilterQuality,
  VariableBlurQuality,
} from './paint-effects-data.ts';
import type { Rect } from './types.ts';
import boundedBlurEffect from './effects/bounded-blur.effect.ts';
import { encodeGpuEffect, encodeWebGL2Effect, encodeWebGL2OnlyEffect } from './webgl2-effect.ts';
import type { EffectAsset, WebGL2EffectAssets } from './webgl2-effect.ts';
export type { VariableBlurQuality } from './paint-effects-data.ts';
export type { EffectAsset, WebGL2EffectAssets } from './webgl2-effect.ts';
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
  /**
   * An SkSL layer filter. `effect` is its WGSL counterpart compiled by `urivf-wgsl`, which
   * renderers without SkSL run instead: its parameter block holds the float uniforms in order.
   */
  static shader(
    program: {
      readonly source: string;
      readonly uniforms: readonly number[];
      readonly effect?: EffectAsset;
    },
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
    const effect = 'effect' in program ? (program.effect as EffectAsset | undefined) : undefined;
    return new ValueImageFilter({
      kind: 'runtimeFilter',
      source: program.source,
      uniforms: program.uniforms,
      ...(effect ? { gpu: encodeGpuEffect(effect, program.uniforms.length) } : {}),
      bounds: options.bounds,
      samplingRadius: options.samplingRadius ?? 0,
    });
  }
  /**
   * Run a compiled WGSL fragment over a display backdrop. Provide SkSL for isolated layers.
   *
   * Pass the compiler's `effect.json` so renderers on WebGPU can run the WGSL itself; the
   * WebGL2 files alone serve WebGL2 renderers only.
   */
  static webGL2Backdrop(
    assets: WebGL2EffectAssets | EffectAsset,
    {
      bounds,
      samplingRadius = 0,
      resolutionScale = 1,
      parameters = new Uint8Array(),
      time = 0,
      fallback = { source: passthrough, uniforms: [] },
    }: {
      readonly bounds: Rect;
      readonly samplingRadius?: number;
      /** Fraction of the capture dimensions used for fragment output, in (0, 1]. */
      readonly resolutionScale?: number;
      readonly parameters?: Uint8Array;
      readonly time?: number;
      readonly fallback?: { readonly source: string; readonly uniforms: readonly number[] };
    },
  ): ImageFilter {
    const effect = 'wgsl' in assets ? assets : undefined;
    const webgl2 = effect ? effect.webgl2 : (assets as WebGL2EffectAssets);
    return new ValueImageFilter({
      kind: 'runtimeFilter',
      webGL2: encodeWebGL2Effect(webgl2, parameters, time, resolutionScale),
      gpu: effect ? encodeGpuEffect(effect) : encodeWebGL2OnlyEffect(webgl2),
      gpuInput: { bytes: Array.from(parameters), time, resolutionScale },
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
      source: boundedBlurSource,
      uniforms: [bounds.x, bounds.y, bounds.width, bounds.height, x, y, xEnd, yEnd, axis],
      effect: boundedBlurEffect,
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
