// SPDX-License-Identifier: BSD-3-Clause
import type { ViewMetrics } from '../ui/types.ts';
import type { PlatformViewDrawRange } from './platform-views.ts';

/** Metrics of a view drawn on a browser canvas. */
export interface WebSurfaceMetrics extends ViewMetrics {
  /** Physical pixels between the retained canvas origin and the view's left edge. */
  readonly physicalRasterOffsetX?: number;
}

/** Surface options every Web renderer honors. */
export interface WebSurfaceOptions {
  /** Optional backing scale limit. Layout and input continue to use the View's metrics. */
  readonly maxRasterScale?: number;
  /** Enables capacity reuse for a display that clips pixels to its independent viewport. */
  readonly retainedBackingPixelLimit?: number;
}

export function webBackingSize(
  metrics: Pick<
    WebSurfaceMetrics,
    'scale' | 'physicalWidth' | 'physicalHeight' | 'physicalRasterOffsetX'
  >,
  maxRasterScale = Infinity,
) {
  const offset = metrics.physicalRasterOffsetX ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new RangeError('Web raster offset must be a nonnegative physical pixel count');
  const scale = Math.min(metrics.scale, maxRasterScale),
    ratio = scale / metrics.scale,
    left = Math.round(offset * ratio);
  return {
    scale,
    left,
    width: left + Math.max(1, Math.round(metrics.physicalWidth * ratio)),
    height: Math.max(1, Math.round(metrics.physicalHeight * ratio)),
  };
}

export interface WebBackingSize {
  readonly width: number;
  readonly height: number;
}

/**
 * The backing store for a view that needs `wanted` pixels, when a display keeps its backing
 * across resizes. `current` is the backing it has, drawn at the same raster scale; `limit` is
 * the largest width and height the GPU accepts and `pixelLimit` the pixel budget.
 */
export function retainedBackingSize(
  wanted: WebBackingSize,
  current: WebBackingSize | undefined,
  limit: WebBackingSize,
  pixelLimit: number,
): WebBackingSize {
  const { width, height } = wanted;
  if (!current) return wanted;
  // Give back an oversized buffer once the view needs less than half of it.
  const budget = Math.min(pixelLimit, width * height * 2);
  if (width <= current.width && height <= current.height) {
    return current.width * current.height <= budget
      ? { width: current.width, height: current.height }
      : wanted;
  }
  // Reserve a little room on the growing axes to avoid an allocation per drag step.
  const growsWidth = width > current.width,
    growsHeight = height > current.height;
  const retainedWidth = growsWidth
    ? Math.max(width, Math.ceil(current.width * 1.25))
    : current.width;
  const retainedHeight = growsHeight
    ? Math.max(height, Math.ceil(current.height * 1.25))
    : current.height;
  const fits = (w: number, h: number) => w <= limit.width && h <= limit.height && w * h <= budget;
  // A diagonal drag can shrink one axis just before growing it again.
  if (fits(retainedWidth, retainedHeight)) return { width: retainedWidth, height: retainedHeight };
  const nextWidth = growsWidth ? retainedWidth : width;
  const nextHeight = growsHeight ? retainedHeight : height;
  return fits(nextWidth, nextHeight) ? { width: nextWidth, height: nextHeight } : wanted;
}

/**
 * A frame split across platform-view layers: the background range draws on the display canvas
 * and each layer's range on its own foreground canvas. Core has no DOM types, so the renderer
 * names its canvas type.
 */
export interface WebDisplayComposition<Canvas = unknown> {
  readonly background: PlatformViewDrawRange;
  readonly layers: readonly { canvas: Canvas; range: PlatformViewDrawRange }[];
}
