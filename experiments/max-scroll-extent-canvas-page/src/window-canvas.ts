import type { Conditions } from './conditions.ts';
import { createLayers, type PaintLayer } from './layer.ts';
import { block, createCovers, measure, paintField, paintScene, type SceneFrame } from './scene.ts';
import type { Surface } from './surface.ts';

// Candidate B. The list is painted in document coordinates on a canvas that lies in the document,
// so the browser moves its pixels and a late frame does not make the list trail the finger. The
// canvas is a window on the document: a viewport with a margin above and below. Only when the
// viewport has moved far enough inside it is a window painted for the new place.
//
// Two canvases take turns. Both show the same document, so where they overlap they show the same
// pixels. The one in front covers the viewport while the other is moved and painted behind it,
// and comes to the front a frame later. A move whose place and pixels reach the screen in
// different frames then stays hidden. With one canvas such a move would be visible.

export interface WindowStats {
  /** How often a canvas was moved and painted. */
  readonly moves: number;
  /**
   * Visible px that no canvas covered when the last frame began. The screen may have scrolled
   * further than the script knew, so this is a lower bound.
   */
  readonly uncovered: number;
}

/** A window moves when the viewport has used up this part of its margin. */
const MOVE_AFTER = 1 / 4;
/** A moving window is placed where the viewport will be after this time, in ms, ... */
const LEAD_TIME = 100;
/** ... but keeps at least a quarter of its margin behind, for a scroll that turns around. */
const MAX_LEAD = 3 / 4;
/** Page pixels that Safari shows above the viewport, behind the status bar. */
const ABOVE_VIEWPORT = 60;

interface DocumentWindow {
  readonly layer: PaintLayer;
  readonly canvas: HTMLCanvasElement;
  /** Document coordinate of its top edge, or null while it has not been used. */
  top: number | null;
}

export function createWindowSurface(
  { margin, buffers, lead, layer: kind }: Conditions,
  extentElement: HTMLElement,
): Surface {
  // Keeps a window that reaches beyond the document from adding to the scroll range.
  // The order of the canvases among themselves must not put them above the covers.
  const clip = block({ top: '0', bottom: '0', overflow: 'clip', isolation: 'isolate' });
  const windows = createLayers(kind, buffers).map((layer): DocumentWindow => {
    const { canvas } = layer;
    // The large viewport does not change with the toolbar, and so neither does the backing.
    Object.assign(canvas.style, {
      position: 'absolute',
      left: '0',
      width: '100%',
      height: `calc(100lvh + ${2 * margin}px)`,
      visibility: 'hidden',
    });
    clip.append(canvas);
    return { layer, canvas, top: null };
  });
  extentElement.append(clip);
  const covers = createCovers(extentElement, 'fixed');

  let front = windows[0];
  /** Painted in the last frame and waiting to come to the front. */
  let next: DocumentWindow | null = null;
  let painted = '';
  let previousOffset = 0;
  let backingResizes = 0;
  let moves = 0;
  let uncovered = 0;

  const bringToFront = (target: DocumentWindow) => {
    front = target;
    for (const { canvas } of windows) canvas.style.zIndex = canvas === target.canvas ? '1' : '0';
  };

  return {
    element: extentElement,
    canvas: null,
    get backingResizes() {
      return backingResizes;
    },
    get window() {
      return { moves, uncovered };
    },
    draw(frame: SceneFrame) {
      const { width, height } = front.canvas.getBoundingClientRect();
      const geometry = measure(width, frame.clientHeight, 0, frame);
      covers.draw(geometry, frame.paint);

      const paint = (target: DocumentWindow, top: number) => {
        target.top = top;
        target.canvas.style.top = `${top}px`;
        target.canvas.style.visibility = 'visible';
        const { context } = target.layer;
        if (target.layer.fit(width, height)) backingResizes++;
        const origin = geometry.stripTop - top;
        paintScene(context, width, height, origin, geometry.contentLength, false);
        paintField(context, frame, geometry, origin);
        target.layer.present();
      };

      const tops = windows.flatMap(({ top }) => (top === null ? [] : [top]));
      const visibleEnd = frame.offset + height - 2 * margin;
      uncovered = tops.length
        ? uncoveredLength(
            Math.max(frame.offset - ABOVE_VIEWPORT, 0),
            Math.min(visibleEnd, frame.clientHeight + frame.extent),
            tops,
            height,
          )
        : 0;

      // A new size or content is painted where the windows are. Scrolling alone paints nothing.
      const content = [
        width,
        height,
        devicePixelRatio,
        geometry.stripTop,
        geometry.contentLength,
        frame.field?.revision,
      ];
      if (painted !== content.join()) {
        painted = content.join();
        for (const target of windows) if (target.top !== null) paint(target, target.top);
      }

      const velocity = frame.interval ? (frame.offset - previousOffset) / frame.interval : 0;
      previousOffset = frame.offset;
      const reach = margin * MAX_LEAD;
      const ahead = lead ? Math.min(Math.max(velocity * LEAD_TIME, -reach), reach) : 0;
      const top = Math.round(frame.offset + ahead) - margin;
      if (front.top === null) {
        // All of them at once, so that no backing is allocated during a scroll.
        for (const target of windows) paint(target, top);
        return;
      }
      if (next) {
        bringToFront(next);
        next = null;
      }
      // At rest the whole margin is made available for whatever direction comes next.
      const slack = velocity === 0 ? 0 : margin * MOVE_AFTER;
      if (front.top !== null && Math.abs(top - front.top) <= slack) return;
      const behind = windows.find((candidate) => candidate !== front);
      paint(behind ?? front, top);
      moves++;
      next = behind ?? null;
    },
    dispose() {
      extentElement.replaceChildren();
      for (const { layer } of windows) layer.dispose();
    },
  };
}

function uncoveredLength(from: number, to: number, tops: number[], height: number): number {
  let reached = from;
  let missing = 0;
  for (const top of tops.toSorted((a, b) => a - b)) {
    if (top > reached) missing += Math.min(top, to) - reached;
    reached = Math.max(reached, Math.min(top + height, to));
    if (reached >= to) return missing;
  }
  return missing + to - reached;
}
