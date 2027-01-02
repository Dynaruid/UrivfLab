// The part meant to move to Urivf later. It knows the document and nothing about React or painting.

/** Document values read together in one animation frame. */
export interface DocumentScrollFrame {
  /** Time since the previous frame of the same activity, or null for the first one. */
  readonly interval: number | null;
  /** As the browser reports it. A bounce goes below 0 or beyond the range. */
  readonly scrollTop: number;
  /** `scrollHeight - clientHeight`, the range the document really has. */
  readonly range: number;
  readonly clientHeight: number;
}

export interface DocumentScrollOptions {
  /** Range the document should have, in CSS px. */
  readonly extent: number;
  /** `none` keeps the document from bouncing and from reloading when it is pulled at its top. */
  readonly overscroll: 'auto' | 'none';
  /** False when its place says nothing about the scene, which would not follow a drag of it. */
  readonly scrollbar: boolean;
  onFrame(frame: DocumentScrollFrame): void;
  /** Called with the last frame once events have stopped. */
  onIdle(frame: DocumentScrollFrame): void;
}

export interface DocumentScroll {
  /** The in-flow element that gives the document its height. */
  readonly element: HTMLElement;
  readonly range: number;
  readonly scrollTop: number;
  /** Changes the range and keeps the place as far as the new range has it. */
  setExtent(extent: number): void;
  scrollTo(offset: number): void;
  /**
   * Leaves the move to the browser. On iOS this alone ends a coasting. After a plain write the
   * document coasts on from the place that was written.
   */
  smoothTo(offset: number): void;
  /** Writes `scrollTop` in every frame until a touch or another move takes over. */
  animateTo(offset: number, duration: number): void;
  /** Requests a frame for a change that no document event reports. */
  invalidate(): void;
  /** Removes the element and listeners and restores what was changed. */
  dispose(): void;
}

/** Frames keep running this long after the last event, so intervals cover a whole activity. */
const IDLE_DELAY = 150;

export function clampOffset(offset: number, extent: number): number {
  return Math.min(Math.max(offset, 0), extent);
}

export function connectDocumentScroll(options: DocumentScrollOptions): DocumentScroll {
  const root = document.scrollingElement as HTMLElement;
  const element = document.createElement('div');
  element.id = 'scroll-extent';
  element.ariaHidden = 'true';
  element.style.position = 'relative';

  let request = 0;
  let resized = false;
  let activeUntil = 0;
  let previousTime: number | null = null;
  let { extent } = options;
  let animation: { from: number; to: number; duration: number; start: number | null } | null = null;

  const readRange = () => root.scrollHeight - root.clientHeight;
  const applyHeight = () => {
    element.style.height = `${root.clientHeight + extent}px`;
  };

  const tick = (time: number) => {
    request = 0;
    if (resized) {
      resized = false;
      applyHeight();
    }
    if (animation) {
      // Before the position is read, so that the scene is drawn where this frame puts it.
      animation.start ??= time;
      const progress = Math.min((time - animation.start) / animation.duration, 1);
      const eased = 1 - (1 - progress) ** 3;
      root.scrollTop = animation.from + (animation.to - animation.from) * eased;
      if (progress === 1) animation = null;
      else activeUntil = time + IDLE_DELAY;
    }
    const frame: DocumentScrollFrame = {
      interval: previousTime === null ? null : time - previousTime,
      scrollTop: root.scrollTop,
      range: readRange(),
      clientHeight: root.clientHeight,
    };
    previousTime = time;
    options.onFrame(frame);
    if (time < activeUntil) {
      request ||= requestAnimationFrame(tick);
    } else {
      previousTime = null;
      options.onIdle(frame);
    }
  };

  const invalidate = () => {
    activeUntil = performance.now() + IDLE_DELAY;
    request ||= requestAnimationFrame(tick);
  };
  const resize = () => {
    resized = true;
    invalidate();
  };

  const scrollRestoration = history.scrollRestoration;
  history.scrollRestoration = 'manual';
  const { overscrollBehaviorY, scrollbarWidth } = root.style;
  if (options.overscroll === 'none') root.style.overscrollBehaviorY = 'none';
  if (!options.scrollbar) root.style.scrollbarWidth = 'none';
  document.body.prepend(element);
  applyHeight();

  const listeners = new AbortController();
  const passive = { passive: true, signal: listeners.signal };
  document.addEventListener('scroll', invalidate, passive);
  window.addEventListener('resize', resize, passive);
  window.visualViewport?.addEventListener('resize', resize, passive);
  window.visualViewport?.addEventListener('scroll', invalidate, passive);
  // Safari opens a page from its back/forward cache at the top when `scrollRestoration` is manual.
  let leftAt = 0;
  window.addEventListener(
    'pagehide',
    () => {
      leftAt = root.scrollTop;
    },
    passive,
  );
  window.addEventListener(
    'pageshow',
    (event) => {
      if (!event.persisted) return;
      applyHeight();
      // Safari goes to the top once more after this event.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          root.scrollTop = leftAt;
          invalidate();
        }),
      );
    },
    passive,
  );
  window.addEventListener(
    'touchstart',
    () => {
      animation = null;
    },
    { ...passive, capture: true },
  );
  invalidate();

  return {
    element,
    get range() {
      return readRange();
    },
    get scrollTop() {
      return root.scrollTop;
    },
    setExtent(next) {
      if (next === extent) return;
      extent = next;
      applyHeight();
      invalidate();
    },
    scrollTo(offset) {
      animation = null;
      root.scrollTop = offset;
      invalidate();
    },
    smoothTo(offset) {
      animation = null;
      root.scrollTo({ top: offset, behavior: 'smooth' });
      invalidate();
    },
    animateTo(offset, duration) {
      animation = { from: root.scrollTop, to: offset, duration, start: null };
      invalidate();
    },
    invalidate,
    dispose() {
      listeners.abort();
      cancelAnimationFrame(request);
      element.remove();
      history.scrollRestoration = scrollRestoration;
      root.style.overscrollBehaviorY = overscrollBehaviorY;
      root.style.scrollbarWidth = scrollbarWidth;
    },
  };
}
