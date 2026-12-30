// SPDX-License-Identifier: BSD-3-Clause
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { Paint } from '@urivf/core/ui/paint';
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import type { FrameBuildToken, PaintCommand, ResourceId, ViewOwner } from '@urivf/core/ui/types';
import type { EngineTextInks } from '../engine/engine.ts';

/** The frame of the paints of a text is never drawn, so it belongs to no view. */
export const graphiteTextInkOwner: ViewOwner = Object.freeze({ id: 'text-paints', generation: 1 });
const token: FrameBuildToken = Object.freeze({
  owner: graphiteTextInkOwner,
  metrics: Object.freeze({
    logicalWidth: 1,
    logicalHeight: 1,
    physicalWidth: 1,
    physicalHeight: 1,
    scale: 1,
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
  }),
  sequence: 1,
});

const fill = (color: number): PaintSnapshot => new Paint({ color: color >>> 0 }).snapshot();

/**
 * Skia draws glyphs with a paint, so each style that names one is followed by both of its
 * paints: the foreground at twice its index and the background after it. The last numbers of a
 * style are that index, or NaN, and whether the text sits on its ideographic baseline.
 */
export function graphiteTextInks(stored: (image: ResourceId) => number): EngineTextInks {
  const paints: PaintSnapshot[] = [];
  return {
    add({ foreground, background, backgroundColor = 0, textBaseline }, color) {
      const pair = foreground || background ? paints.length / 2 : NaN;
      if (foreground || background)
        paints.push(foreground ?? fill(color), background ?? fill(backgroundColor));
      return {
        color: foreground ? foreground.color : color,
        background: background ? background.color : backgroundColor,
        last: [pair, textBaseline === 'ideographic' ? 1 : 0],
      };
    },
    paints() {
      if (!paints.length) return;
      const commands: PaintCommand[] = paints.map((paint) => ({ op: 'drawPaint', paint }));
      return encodeFrame(
        { token, commands, resources: [], estimatedBytes: 0 },
        // The module reads images from the view's store, which knows no generations.
        (image) => ({ id: stored(image), generation: image.generation }),
        // It holds no program a paint could run, and refuses the text of one that names any.
        { format: 'web', programs: () => 1, sksl: true },
      );
    },
  };
}
