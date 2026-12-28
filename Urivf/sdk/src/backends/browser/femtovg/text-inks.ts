// SPDX-License-Identifier: BSD-3-Clause
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import type { EngineTextInks } from '../engine/engine.ts';

/**
 * Why femtovg cannot draw glyphs with a paint, as the code the module names the refusal by, or
 * zero for a paint that is a color with a fill or a stroke.
 */
function refusal(paint: PaintSnapshot): number {
  if (paint.shader) return 1;
  if (paint.colorFilter || paint.imageFilter || paint.maskFilter || paint.invertColors) return 2;
  return paint.blendMode === 'srcOver' ? 0 : 3;
}

/**
 * femtovg draws glyphs with a color, filled or stroked. The last numbers of a style are the
 * width of its stroke, or NaN, and why it cannot be drawn, or zero.
 */
export const femtovgTextInks: EngineTextInks = Object.freeze({
  add({ foreground, background, backgroundColor }, color) {
    let unsupported = foreground ? refusal(foreground) : 0;
    // A background is a filled rectangle of one color behind the line.
    if (!unsupported && background && (refusal(background) || background.style !== 'fill'))
      unsupported = 4;
    return {
      color: foreground ? foreground.color : color,
      background: background ? (unsupported ? 0 : background.color) : (backgroundColor ?? 0),
      last: [foreground?.style === 'stroke' ? foreground.strokeWidth : NaN, unsupported],
    };
  },
  paints: () => undefined,
} satisfies EngineTextInks);
