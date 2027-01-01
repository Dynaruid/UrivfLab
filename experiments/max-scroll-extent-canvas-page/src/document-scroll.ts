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
  onFrame(frame: DocumentScrollFrame): void;
  /** Called with the last frame once events have stopped. */
  onIdle(frame: DocumentScrollFrame): void;
}

export interface DocumentScroll {
  /** The in-flow element that gives the document its height. */
  readonly element: HTMLElement;
  readonly range: number;
  readonly scrollTop: number;
  scrollTo(offset: number): void;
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

  const readRange = () => root.scrollHeight - root.clientHeight;
  const applyHeight = () => {
    element.style.height = `${root.clientHeight + options.extent}px`;
  };

  const tick = (time: number) => {
    request = 0;
    if (resized) {
      resized = false;
      applyHeight();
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
  document.body.prepend(element);
  applyHeight();

  const listeners = new AbortController();
  const passive = { passive: true, signal: listeners.signal };
  document.addEventListener('scroll', invalidate, passive);
  window.addEventListener('resize', resize, passive);
  window.visualViewport?.addEventListener('resize', resize, passive);
  window.visualViewport?.addEventListener('scroll', invalidate, passive);
  invalidate();

  return {
    element,
    get range() {
      return readRange();
    },
    get scrollTop() {
      return root.scrollTop;
    },
    scrollTo(offset) {
      root.scrollTop = offset;
      invalidate();
    },
    invalidate,
    dispose() {
      listeners.abort();
      cancelAnimationFrame(request);
      element.remove();
      history.scrollRestoration = scrollRestoration;
    },
  };
}
