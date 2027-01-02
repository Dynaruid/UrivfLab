import type { Home } from './conditions.ts';
import { clampOffset, type DocumentScroll, type DocumentScrollFrame } from './document-scroll.ts';
import { watchToolbar } from './environment.ts';

// Candidates C and D. The app moves its own scene and the document only has room to scroll, which is
// what moves the browser's bars. The same finger moves both, each with its own momentum. The
// pointer is cancelled as soon as the browser takes the drag, so the app follows touch events.

/** Room for the document on each side of where it rests. */
const ROOM = 20_000;
export const SPLIT_RANGE = 2 * ROOM;
const SLOP = 10;
/**
 * From here on the direction of a finger is known. Its first moves are less than 1 px and often go
 * astray. Safari starts to scroll at about 10 px and can be kept from it until then, but a fast
 * finger may get there with its next move.
 */
const DIRECTION = 3;
/** Share of the speed that is left after 1 ms, as in a native scroll view. */
const DECELERATION = 0.998;
/** In px/ms. */
const SLOWEST = 0.02;
/** Movement older than this says nothing about the speed of the finger as it lifts, in ms. */
const RECENT = 80;
const TO_TOP = 300;
/** The document counts as still when it moves no more than this in a frame, in CSS px. */
const STILL = 2;

export interface SplitScroll {
  readonly offset: number;
  /** How often the document went to its top without a touch, as after a tap on the status bar. */
  readonly topRequests: number;
  setExtent(extent: number): void;
  scrollTo(offset: number): void;
  /** Moves the scene to where it is in this frame. */
  advance(frame: DocumentScrollFrame): void;
  /** Takes the document back to where it rests. Called at the start and once it has come to rest. */
  rest(): void;
  dispose(): void;
}

export function createSplitScroll(
  connection: () => DocumentScroll,
  initialExtent: number,
  homeAtTop: Home,
): SplitScroll {
  let extent = initialExtent;
  let offset = 0;
  let velocity = 0;
  let animation: { readonly from: number; elapsed: number } | null = null;
  let finger: {
    readonly id: number;
    readonly startX: number;
    readonly startY: number;
    y: number;
    moving: boolean;
    /** Whether the document stays where it is, or null before the direction is known. */
    alone: boolean | null;
  } | null = null;
  const toolbar = watchToolbar();
  let samples: { readonly time: number; readonly y: number }[] = [];
  /** Who is moving the document, until it rests. */
  let mover: 'touch' | 'app' | null = null;
  /** The finger is off the screen, and the document may go on by itself. */
  let released = false;
  let previousTop = 0;
  let topRequests = 0;

  const moveTo = (next: number) => {
    offset = clampOffset(next, extent);
  };
  const listeners = new AbortController();
  const passive = { passive: true, capture: true, signal: listeners.signal };
  window.addEventListener(
    'touchstart',
    (event) => {
      mover = 'touch';
      released = false;
      velocity = 0;
      animation = null;
      const touch = event.changedTouches[0];
      const own = (event.target as Element).closest('.panel, .panel-open, input, [data-slider]');
      if (own || event.touches.length > 1) {
        finger = null;
        return;
      }
      const { identifier: id, clientX: startX, clientY: startY } = touch;
      finger = { id, startX, startY, y: startY, moving: false, alone: null };
      samples = [];
    },
    passive,
  );
  window.addEventListener(
    'touchmove',
    (event) => {
      const touch = [...event.changedTouches].find(({ identifier }) => identifier === finger?.id);
      if (!finger || !touch) return;
      const [dx, dy] = [touch.clientX - finger.startX, touch.clientY - finger.startY];
      // The document only has to move for the toolbar. Left where it is, it does not coast, which
      // would have to be stopped, and a pinned canvas can jump for a frame as that happens.
      if (finger.alone === null && Math.hypot(dx, dy) >= DIRECTION) {
        finger.alone =
          event.cancelable &&
          Math.abs(dy) >= Math.abs(dx) &&
          !toolbar.follows(dy < 0 ? 'down' : 'up');
      }
      if (finger.alone) event.preventDefault();
      if (!finger.moving) {
        if (Math.hypot(dx, dy) < SLOP) return;
        if (Math.abs(dx) > Math.abs(dy)) {
          finger = null;
          return;
        }
        finger.moving = true;
      } else {
        moveTo(offset + finger.y - touch.clientY);
      }
      finger.y = touch.clientY;
      samples.push({ time: event.timeStamp, y: touch.clientY });
      connection().invalidate();
    },
    { ...passive, passive: false },
  );
  const lift = (event: TouchEvent) => {
    if (event.touches.length > 0) return;
    released = true;
    const recent = samples.filter(({ time }) => event.timeStamp - time < RECENT);
    const [first, last] = [recent[0], recent.at(-1)];
    if (finger?.moving && first && last && last.time > first.time) {
      velocity = (first.y - last.y) / (last.time - first.time);
    }
    finger = null;
    connection().invalidate();
  };
  window.addEventListener('touchend', lift, passive);
  window.addEventListener('touchcancel', lift, passive);

  return {
    get offset() {
      return offset;
    },
    get topRequests() {
      return topRequests;
    },
    setExtent(next) {
      extent = next;
      moveTo(offset);
    },
    scrollTo(next) {
      velocity = 0;
      animation = null;
      moveTo(next);
      connection().invalidate();
    },
    advance({ scrollTop, interval }) {
      if (mover === null && scrollTop < previousTop) {
        // Nothing else moves the document up by itself.
        mover = 'app';
        topRequests++;
        animation = { from: offset, elapsed: 0 };
        // Stopped before it gets there, because the page color would show behind the status bar at
        // the top. Only a smooth move ends the one of Safari, and a short one, since a pinned canvas
        // jumps for a frame at the end of a long one. `rest` then takes the document back.
        if (homeAtTop === 'middle') connection().smoothTo(scrollTop - 1);
      }
      const moved = scrollTop - previousTop;
      if (released && scrollTop > 0 && Math.abs(moved) > STILL) {
        // Only the scene coasts. While the document does, Safari takes a touch as the end of that and
        // sends the page no event, so the scene would not follow the next finger. Once is enough, and
        // a pinned canvas can jump for a frame each time.
        released = false;
        connection().smoothTo(scrollTop + Math.sign(moved));
      }
      previousTop = scrollTop;
      const elapsed = interval ?? 0;
      if (animation) {
        animation.elapsed += elapsed;
        const left = 1 - Math.min(animation.elapsed / TO_TOP, 1);
        moveTo(animation.from * left ** 3);
        if (left === 0) animation = null;
      } else if (velocity !== 0) {
        moveTo(offset + velocity * elapsed);
        velocity *= DECELERATION ** elapsed;
        if (Math.abs(velocity) < SLOWEST || offset === 0 || offset === extent) velocity = 0;
      }
      if (animation || velocity !== 0) connection().invalidate();
    },
    rest() {
      if (finger) return;
      mover = null;
      released = false;
      // The document needs room both ways, and it must not be at the top, where a tap on the status
      // bar would do nothing. With the scene at its top it may be there too. Then it bounces with the
      // scene and reloads when pulled, but Safari shows nothing of a page above its start.
      const home = offset === 0 && homeAtTop === 'top' ? 0 : ROOM;
      if (connection().scrollTop === home) return;
      mover = 'app';
      previousTop = home;
      connection().scrollTo(home);
    },
    dispose() {
      listeners.abort();
      toolbar.dispose();
    },
  };
}
