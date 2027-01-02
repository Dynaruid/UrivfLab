import type { Conditions } from './conditions.ts';
import { createLayers } from './layer.ts';
import {
  block,
  createFixedRuler,
  measure,
  paintClip,
  paintRuler,
  paintScene,
  type SceneGeometry,
} from './scene.ts';
import type { Surface } from './surface.ts';

// Candidate D. The canvas lies in the document, so Safari shows it behind its bars. A scroll-driven
// animation (`pin` in index.css) takes back what the document scrolls, so the canvas stays in place
// on the screen. Safari 26.4 and later move it where they scroll, without waiting for script.

/** Reaches behind the status bar above the viewport and the toolbar below it, in CSS px. */
const BLEED = 120;

export function createPinnedSurface(conditions: Conditions, extentElement: HTMLElement): Surface {
  // Without the clip the canvas would make the document longer at its end.
  const clip = block({ top: `${-BLEED}px`, bottom: '0', overflow: 'clip', isolation: 'isolate' });
  const layer = createLayers(conditions.layer, 1)[0];
  const { canvas, context } = layer;
  canvas.className = 'pinned';
  Object.assign(canvas.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    height: `calc(100lvh + ${2 * BLEED}px)`,
  });
  clip.append(canvas);
  extentElement.append(clip);
  const fixedRuler = conditions.ruler ? createFixedRuler() : null;
  if (fixedRuler) document.body.append(fixedRuler);

  let backingResizes = 0;
  return {
    element: canvas,
    canvas,
    get backingResizes() {
      return backingResizes;
    },
    window: null,
    draw(frame) {
      const { width, height } = canvas.getBoundingClientRect();
      if (layer.fit(width, height)) backingResizes++;
      const viewport = measure(width, frame.clientHeight, 0, frame);
      // The same scene, with the strips reaching on to the ends of the canvas.
      const geometry: SceneGeometry = {
        ...viewport,
        height,
        stripTop: BLEED + viewport.stripTop,
        stripBottom: height - BLEED - frame.clientHeight + viewport.stripBottom,
      };
      const origin = geometry.stripTop - frame.offset;
      paintScene(context, width, height, origin, geometry.contentLength, false);
      if (frame.paint === 'clip') paintClip(context, geometry);
      // Does not scroll, so it moves on the screen only when the canvas does.
      if (fixedRuler) paintRuler(context, height, BLEED);
      layer.present();
    },
    dispose() {
      clip.remove();
      fixedRuler?.remove();
      layer.dispose();
    },
  };
}
