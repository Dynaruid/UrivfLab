// SPDX-License-Identifier: BSD-3-Clause
import { blendModes } from '@urivf/core/ui/paint';
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import type { EngineTextInks } from '../engine/engine.ts';

/**
 * Why palettev cannot draw glyphs with a paint, as the code the module names the refusal by, or
 * zero for a paint that is a color with a fill or a stroke.
 */
function refusal(paint: PaintSnapshot): number {
  if (paint.shader) return 1;
  if (paint.colorFilter || paint.imageFilter || paint.maskFilter || paint.invertColors) return 2;
  return 0;
}

/**
 * palettev draws glyphs with a color, filled or stroked, and blends them as the paint says. The
 * last numbers of a style are the width of its stroke, or NaN, and what the module reads of the
 * paints: zero, why the style cannot be drawn, or eight and the index of the blend mode of the
 * foreground.
 */
export const palettevTextInks: EngineTextInks = Object.freeze({
  add({ foreground, background, backgroundColor }, color) {
    let paints = foreground ? refusal(foreground) : 0;
    // A background is a filled rectangle of one color behind the line.
    const plain = (paint: PaintSnapshot) =>
      !refusal(paint) && paint.blendMode === 'srcOver' && paint.style === 'fill';
    if (!paints && background && !plain(background)) paints = 4;
    if (!paints && foreground && foreground.blendMode !== 'srcOver')
      paints = 8 + blendModes.indexOf(foreground.blendMode);
    return {
      color: foreground ? foreground.color : color,
      background: background ? (paints === 4 ? 0 : background.color) : (backgroundColor ?? 0),
      last: [foreground?.style === 'stroke' ? foreground.strokeWidth : NaN, paints],
    };
  },
  paints: () => undefined,
} satisfies EngineTextInks);
