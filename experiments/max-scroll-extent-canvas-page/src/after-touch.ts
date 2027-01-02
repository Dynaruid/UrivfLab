import type { AfterTouch } from './conditions.ts';
import type { DocumentScroll } from './document-scroll.ts';

// A change that the app makes while the document still coasts. It comes a fixed time after a
// finger has lifted, so a device shows it without a hand on the panel.

const DELAY = 150;
/** Long enough for a coasting that went on regardless to show. */
const SETTLED = 1100;
const DISTANCE = 1200;
const DURATION = 400;

export interface AfterTouchRecord {
  readonly action: AfterTouch;
  /** How far the document moved between the touch and the change. 0 when it was at rest. */
  readonly coasting: number;
  readonly before: number;
  /** Where the change should leave the document. */
  readonly expected: number;
  readonly nextFrame: number;
  readonly settled: number;
}

export interface AfterTouchTarget {
  readonly connection: DocumentScroll;
  readonly extent: number;
  setExtent(extent: number): void;
}

export function watchAfterTouch(
  action: AfterTouch,
  target: AfterTouchTarget,
  onRecord: (record: AfterTouchRecord) => void,
) {
  const listeners = new AbortController();
  const { signal } = listeners;
  const { connection } = target;
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

  const act = async () => {
    // Not from one frame to the next: Safari tells the page a new place only about every 100 ms
    // while its toolbar moves.
    const earlier = connection.scrollTop;
    await wait(DELAY);
    if (signal.aborted) return;
    const before = connection.scrollTop;
    const coasting = before - earlier;
    let expected = before;
    if (action !== 'grow' && action !== 'shrink') {
      // Against the direction of the coasting, so the two cannot be taken for each other.
      const away = before - Math.sign(coasting || 1) * DISTANCE;
      expected = Math.min(Math.max(away, 0), connection.range);
      if (action === 'jump') connection.scrollTo(expected);
      else if (action === 'smooth') connection.smoothTo(expected);
      else connection.animateTo(expected, DURATION);
    } else {
      const extent = target.extent + (action === 'grow' ? DISTANCE : -DISTANCE);
      target.setExtent(Math.max(extent, 0));
      expected = Math.min(before, connection.range);
    }
    await frame();
    await frame();
    const nextFrame = connection.scrollTop;
    await wait(SETTLED);
    if (signal.aborted) return;
    onRecord({ action, coasting, before, expected, nextFrame, settled: connection.scrollTop });
  };

  if (action !== 'none') {
    window.addEventListener(
      'touchend',
      (event) => {
        const own = (event.target as Element).closest('.panel, .panel-open');
        if (!own && event.touches.length === 0) void act();
      },
      { passive: true, capture: true, signal },
    );
  }
  return () => listeners.abort();
}
