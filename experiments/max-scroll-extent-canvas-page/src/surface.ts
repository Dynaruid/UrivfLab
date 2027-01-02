import type { Conditions } from './conditions.ts';
import { createLayers } from './layer.ts';
import { createPinnedSurface } from './pinned-canvas.ts';
import {
  createFlowRuler,
  createHtmlScene,
  measure,
  paintClip,
  paintField,
  paintScene,
  type SceneFrame,
} from './scene.ts';
import { createWindowSurface, type WindowStats } from './window-canvas.ts';

export interface Surface {
  /** The element whose place on the screen is the place of the surface. */
  readonly element: HTMLElement;
  readonly canvas: HTMLCanvasElement | null;
  readonly backingResizes: number;
  /** Only for a canvas that moves with the document. */
  readonly window: WindowStats | null;
  draw(frame: SceneFrame): void;
  dispose(): void;
}

export function createSurface(conditions: Conditions, extentElement: HTMLElement): Surface {
  if (conditions.mode === 'flow-html') return createFlowSurface(extentElement);
  if (conditions.mode === 'window-canvas') return createWindowSurface(conditions, extentElement);
  if (conditions.mode === 'pinned-canvas') return createPinnedSurface(conditions, extentElement);
  return createHostSurface(conditions, extentElement);
}

/** The document element itself carries the scene, so the browser alone moves it. */
function createFlowSurface(extentElement: HTMLElement): Surface {
  const scene = createHtmlScene(extentElement, false, 'fixed');
  return {
    element: extentElement,
    canvas: null,
    backingResizes: 0,
    window: null,
    draw(frame) {
      const { width } = extentElement.getBoundingClientRect();
      scene.draw(measure(width, frame.clientHeight, 0, frame), 0, frame.paint);
    },
    dispose() {
      extentElement.replaceChildren();
    },
  };
}

/** A viewport-sized host that stays in place while the scene inside follows the offset. */
function createHostSurface(conditions: Conditions, extentElement: HTMLElement): Surface {
  const { mode, extra } = conditions;
  // In these the document does not move with the scene, so it has no delay to show.
  const ruler = conditions.ruler && mode !== 'inner-canvas' && mode !== 'split-scroll';
  const host = document.createElement('div');
  host.id = 'surface';
  host.style.position = mode === 'sticky-canvas' ? 'sticky' : 'fixed';
  host.style.height = `calc(100${conditions.height} + ${extra}px)`;
  // The document carries the same scene underneath. It shows wherever Safari cuts the host off.
  const underlay = mode === 'underlay' ? createFlowSurface(extentElement) : null;
  if (mode === 'sticky-canvas') extentElement.append(host);
  else document.body.append(host);

  const flowRuler = ruler ? createFlowRuler(extentElement) : null;
  const html = mode === 'fixed-html' ? createHtmlScene(host, ruler, 'absolute') : null;
  const layer = html ? null : createLayers(conditions.layer, 1)[0];
  const canvas = layer?.canvas ?? null;
  if (canvas) {
    // A drag inside the canvas must not reach the document in the baseline.
    if (mode === 'inner-canvas') canvas.style.touchAction = 'none';
    host.append(canvas);
  }

  let backingResizes = 0;
  return {
    element: host,
    canvas,
    get backingResizes() {
      return backingResizes;
    },
    window: null,
    draw(frame) {
      const { width, height } = host.getBoundingClientRect();
      const geometry = measure(width, height, extra, frame);
      underlay?.draw(frame);
      flowRuler?.place(geometry.stripTop);
      html?.draw(geometry, frame.offset, frame.paint);
      if (!layer) return;
      const { context } = layer;
      if (layer.fit(width, height)) backingResizes++;
      const origin = geometry.stripTop - frame.offset;
      paintScene(context, width, height, origin, geometry.contentLength, ruler);
      paintField(context, frame, geometry, origin);
      if (frame.paint === 'clip') paintClip(context, geometry);
      layer.present();
    },
    dispose() {
      host.remove();
      layer?.dispose();
      underlay?.dispose();
      flowRuler?.element.remove();
    },
  };
}
