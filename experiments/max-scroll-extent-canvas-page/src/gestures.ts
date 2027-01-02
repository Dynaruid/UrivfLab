import type { Conditions } from './conditions.ts';
import type { SafeArea } from './environment.ts';
import type { PaintLayer } from './layer.ts';

// One transparent canvas over the whole viewport that takes every touch, as the canvas of an app
// does. It tells a tap, a long press, a horizontal drag and a pinch apart from pointer events and
// leaves the vertical drag to the browser. A vertical slider needs that direction for itself, so
// an element with its own `touch-action` lies over it.

const SLOP = 10;
const LONG_PRESS = 500;
const GAP = 8;
const INSET = 24;
const TILE_HEIGHT = 56;
/** Below the fixed title. */
const TOP = 72;
const TILES = ['tap', 'press', 'drag'] as const;
type Tile = (typeof TILES)[number];

export interface GestureCounts {
  readonly taps: number;
  /** Taps beside the tiles, on the list. */
  readonly listTaps: number;
  readonly longPresses: number;
  readonly drags: number;
  /** Where the horizontal drags have moved their tile, in CSS px. */
  readonly dragged: number;
  readonly slides: number;
  /** 0 at the top of the slider and 100 at its bottom. */
  readonly slider: number;
  readonly pinches: number;
  readonly pinchScale: number;
  readonly downs: number;
  readonly ups: number;
  readonly cancels: number;
  /** Whether touch events go on after the browser has taken the pointer. */
  readonly touchMovesAfterCancel: number;
}

const NO_COUNTS: GestureCounts = {
  taps: 0,
  listTaps: 0,
  longPresses: 0,
  drags: 0,
  dragged: 0,
  slides: 0,
  slider: 50,
  pinches: 0,
  pinchScale: 1,
  downs: 0,
  ups: 0,
  cancels: 0,
  touchMovesAfterCancel: 0,
};

interface Contact {
  readonly tile: Tile | null;
  readonly startX: number;
  readonly startY: number;
  x: number;
  y: number;
  /** What the contact has turned into, after which it can become nothing else. */
  kind: 'pending' | 'drag' | 'done';
  timer: number;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface Gestures {
  readonly counts: GestureCounts;
  reset(): void;
  place(safe: SafeArea): void;
  paint(context: CanvasRenderingContext2D, width: number, height: number, safe: SafeArea): void;
  dispose(): void;
}

export function createGestures(
  { touch }: Conditions,
  { canvas }: PaintLayer,
  onChange: () => void,
): Gestures {
  let counts = NO_COUNTS;
  const change = (next: Partial<GestureCounts>) => {
    counts = { ...counts, ...next };
    onChange();
  };

  Object.assign(canvas.style, { touchAction: 'pan-y', userSelect: 'none' });
  canvas.style.setProperty('-webkit-user-select', 'none');
  canvas.style.setProperty('-webkit-touch-callout', 'none');
  const slider = document.createElement('div');
  slider.dataset.slider = '';
  Object.assign(slider.style, { position: 'fixed', zIndex: '3', touchAction: 'none' });
  document.body.append(slider);

  let safeArea: SafeArea = { top: 0, right: 0, bottom: 0, left: 0 };
  const layout = (width: number) => {
    const left = safeArea.left + INSET;
    const column = (width - left - safeArea.right - INSET - GAP) / 2;
    const top = safeArea.top + TOP;
    const tiles = TILES.map((tile, index): [Tile, Box] => [
      tile,
      { left, top: top + index * (TILE_HEIGHT + GAP), width: column, height: TILE_HEIGHT },
    ]);
    const height = TILES.length * (TILE_HEIGHT + GAP) - GAP;
    return { tiles, track: { left: left + column + GAP, top, width: column, height } };
  };

  const contacts = new Map<number, Contact>();
  let pinchStart: number | null = null;
  let cancelled = false;
  const spread = () => {
    const [a, b] = contacts.values();
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const finish = (contact: Contact) => {
    clearTimeout(contact.timer);
    contact.kind = 'done';
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  const listen = <K extends 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel'>(
    target: HTMLElement,
    type: K,
    listener: (event: PointerEvent) => void,
  ) => target.addEventListener(type, listener, { signal });

  listen(canvas, 'pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId);
    const { clientX: x, clientY: y } = event;
    const hit = layout(canvas.getBoundingClientRect().width).tiles.find(
      ([, box]) =>
        x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height,
    );
    const contact: Contact = {
      tile: hit?.[0] ?? null,
      startX: x,
      startY: y,
      x,
      y,
      kind: 'pending',
      timer: 0,
    };
    contact.timer = setTimeout(() => {
      finish(contact);
      if (contact.tile === 'press') change({ longPresses: counts.longPresses + 1 });
    }, LONG_PRESS);
    contacts.set(event.pointerId, contact);
    if (contacts.size === 2) {
      for (const each of contacts.values()) finish(each);
      pinchStart = spread();
    }
    cancelled = false;
    change({ downs: counts.downs + 1 });
  });
  listen(canvas, 'pointermove', (event) => {
    const contact = contacts.get(event.pointerId);
    if (!contact) return;
    const moved = event.clientX - contact.x;
    contact.x = event.clientX;
    contact.y = event.clientY;
    if (pinchStart !== null && contacts.size === 2) {
      change({ pinchScale: spread() / pinchStart });
      return;
    }
    if (contact.kind === 'drag') {
      change({ dragged: counts.dragged + moved });
      return;
    }
    const [dx, dy] = [contact.x - contact.startX, contact.y - contact.startY];
    if (contact.kind === 'done' || Math.hypot(dx, dy) < SLOP) return;
    finish(contact);
    if (contact.tile === 'drag' && Math.abs(dx) > Math.abs(dy)) {
      contact.kind = 'drag';
      change({ drags: counts.drags + 1, dragged: counts.dragged + dx });
    }
  });
  const end = (event: PointerEvent, completed: boolean) => {
    const contact = contacts.get(event.pointerId);
    if (!contact) return;
    const tapped = completed && contact.kind === 'pending';
    const pinched = completed && pinchStart !== null;
    finish(contact);
    contacts.delete(event.pointerId);
    if (contacts.size < 2) pinchStart = null;
    cancelled = !completed;
    change({
      ups: counts.ups + Number(completed),
      cancels: counts.cancels + Number(!completed),
      taps: counts.taps + Number(tapped && contact.tile === 'tap'),
      listTaps: counts.listTaps + Number(tapped && contact.tile === null),
      pinches: counts.pinches + Number(pinched),
    });
  };
  listen(canvas, 'pointerup', (event) => end(event, true));
  listen(canvas, 'pointercancel', (event) => end(event, false));
  canvas.addEventListener(
    'touchmove',
    () => {
      if (cancelled) change({ touchMovesAfterCancel: counts.touchMovesAfterCancel + 1 });
    },
    { passive: true, signal },
  );

  if (touch !== 'pass') {
    // What Urivf does on iOS at the start of every touch.
    canvas.addEventListener('touchstart', (event) => event.preventDefault(), {
      capture: true,
      passive: false,
      signal,
    });
  }
  if (touch === 'shield') {
    // Keeps the touch from the listener above without removing it.
    window.addEventListener(
      'touchstart',
      (event) => {
        if (event.target === canvas) event.stopPropagation();
      },
      { capture: true, passive: true, signal },
    );
  }

  let sliding: number | null = null;
  const slide = (event: PointerEvent) => {
    const { top, height } = slider.getBoundingClientRect();
    const position = ((event.clientY - top) / height) * 100;
    return Math.min(Math.max(position, 0), 100);
  };
  listen(slider, 'pointerdown', (event) => {
    sliding = event.pointerId;
    slider.setPointerCapture(event.pointerId);
    change({ slides: counts.slides + 1, slider: slide(event) });
  });
  listen(slider, 'pointermove', (event) => {
    if (event.pointerId === sliding) change({ slider: slide(event) });
  });
  for (const type of ['pointerup', 'pointercancel'] as const) {
    listen(slider, type, () => {
      sliding = null;
    });
  }

  return {
    get counts() {
      return counts;
    },
    reset() {
      counts = NO_COUNTS;
    },
    place(safe) {
      safeArea = safe;
      const { track } = layout(canvas.getBoundingClientRect().width);
      for (const [name, value] of Object.entries(track)) {
        slider.style.setProperty(name, `${value}px`);
      }
    },
    paint(context, width) {
      const { tiles, track } = layout(width);
      const labels: Record<Tile, string> = {
        tap: `탭 ${counts.taps}`,
        press: `길게 ${counts.longPresses}`,
        drag: `가로 ${Math.round(counts.dragged)}`,
      };
      context.font = '600 16px system-ui, sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      for (const [tile, box] of tiles) {
        context.fillStyle = 'rgb(255 255 255 / 90%)';
        context.fillRect(box.left, box.top, box.width, box.height);
        context.fillStyle = '#111111';
        context.fillText(labels[tile], box.left + box.width / 2, box.top + box.height / 2);
      }
      context.fillStyle = 'rgb(255 255 255 / 90%)';
      context.fillRect(track.left, track.top, track.width, track.height);
      context.fillStyle = '#007aff';
      const knob = track.top + (track.height * counts.slider) / 100;
      context.fillRect(track.left, knob - 3, track.width, 6);
      context.fillStyle = '#111111';
      const center = track.left + track.width / 2;
      context.fillText(`세로 ${Math.round(counts.slider)}`, center, track.top + 20);
    },
    dispose() {
      listeners.abort();
      for (const { timer } of contacts.values()) clearTimeout(timer);
      slider.remove();
    },
  };
}
