import { watchAfterTouch } from './after-touch.ts';
import { isSplit, type Conditions, type Paint } from './conditions.ts';
import { clampOffset, connectDocumentScroll } from './document-scroll.ts';
import { readKeyboard, readSafeArea } from './environment.ts';
import { createMetricsRecorder, type Metrics } from './metrics.ts';
import { createControls } from './controls.ts';
import { createSplitScroll, SPLIT_RANGE } from './split-scroll.ts';
import { createSurface } from './surface.ts';
import { createTextField } from './text-field.ts';

export interface Stage {
  /** Offset to hand to the next stage so that a change of condition keeps the place. */
  readonly offset: number;
  scrollTo(offset: number): void;
  animateTo(offset: number, duration: number): void;
  scrollToFraction(fraction: number): void;
  /** Changes the range of the scene and the document while they stay connected. */
  setExtent(extent: number): void;
  setPaint(paint: Paint): void;
  resetMetrics(): void;
  dispose(): void;
}

/** Connects the document, the surface and the metrics for one set of conditions. */
export function mountStage(conditions: Conditions, onMetrics: (metrics: Metrics) => void): Stage {
  let { extent } = conditions;
  const inner = conditions.mode === 'inner-canvas';
  const split = isSplit(conditions.mode)
    ? createSplitScroll(() => connection, extent, conditions.home)
    : null;
  const documentRange = () => (inner ? 0 : split ? SPLIT_RANGE : extent);
  let paint = conditions.paint;
  let innerOffset = 0;

  const recorder = createMetricsRecorder();
  const connection = connectDocumentScroll({
    extent: documentRange(),
    overscroll: conditions.overscroll,
    scrollbar: !split,
    onFrame(frame) {
      split?.advance(frame);
      const drawnOffset = ownOffset() ?? clampOffset(frame.scrollTop, extent);
      const safeArea = readSafeArea();
      const keyboard = readKeyboard(field?.focused ?? false, controls.viewportHeight);
      surface.draw({
        offset: drawnOffset,
        extent,
        interval: frame.interval,
        paint,
        clientHeight: frame.clientHeight,
        safeArea,
        field: field?.place === 'list' ? field : null,
      });
      controls.draw(safeArea, keyboard);
      onMetrics(
        recorder.record(frame, {
          targetRange: documentRange(),
          drawnOffset,
          surface: surface.element.getBoundingClientRect(),
          safeArea,
          keyboard,
          field: field && { focused: field.focused, value: field.value },
          gestures: controls.gestures,
          topRequests: split?.topRequests ?? null,
          backingResizes: surface.backingResizes,
          window: surface.window,
        }),
      );
    },
    onIdle(frame) {
      recorder.rest(frame);
      split?.rest();
    },
  });
  const surface = createSurface(conditions, connection.element);
  const field = createTextField(conditions.field, connection.invalidate);
  const controls = createControls(conditions, field, connection.invalidate);
  /** Where the scene is when the document does not decide it. */
  const ownOffset = () => (inner ? innerOffset : split ? split.offset : null);

  const scrollTo = (offset: number) => {
    if (inner) {
      innerOffset = clampOffset(offset, extent);
      connection.invalidate();
    } else if (split) {
      split.scrollTo(offset);
    } else {
      connection.scrollTo(offset);
    }
  };
  const setExtent = (next: number) => {
    extent = next;
    innerOffset = clampOffset(innerOffset, extent);
    split?.setExtent(extent);
    connection.setExtent(documentRange());
    connection.invalidate();
  };
  const unwatch = watchAfterTouch(
    conditions.after,
    {
      connection,
      get extent() {
        return extent;
      },
      setExtent,
    },
    (record) => {
      recorder.afterTouch(record);
      connection.invalidate();
    },
  );
  // Before the first frame, which would otherwise show the page at its start.
  split?.rest();
  const unbindInput =
    inner && surface.canvas
      ? bindInnerScroll(surface.canvas, (delta) => scrollTo(innerOffset + delta))
      : null;

  return {
    get offset() {
      return ownOffset() ?? connection.scrollTop;
    },
    scrollTo,
    animateTo(offset, duration) {
      if (ownOffset() === null) connection.animateTo(offset, duration);
      else scrollTo(offset);
    },
    setExtent,
    // The real range, so that the end button also shows a range that came out wrong.
    scrollToFraction: (fraction) =>
      scrollTo(fraction * (ownOffset() === null ? connection.range : extent)),
    setPaint(next) {
      paint = next;
      connection.invalidate();
    },
    resetMetrics() {
      recorder.reset();
      controls.reset();
      connection.invalidate();
    },
    dispose() {
      unbindInput?.();
      unwatch();
      split?.dispose();
      controls.dispose();
      field?.dispose();
      surface.dispose();
      connection.dispose();
      recorder.dispose();
    },
  };
}

/** The baseline: a drag or wheel moves the painted scene while the document stays put. */
function bindInnerScroll(canvas: HTMLCanvasElement, scrollBy: (delta: number) => void) {
  const listeners = new AbortController();
  const { signal } = listeners;
  let pointer: number | null = null;
  let previousY = 0;
  canvas.addEventListener(
    'pointerdown',
    (event) => {
      if (pointer !== null) return;
      pointer = event.pointerId;
      previousY = event.clientY;
      canvas.setPointerCapture(pointer);
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== pointer) return;
      scrollBy(previousY - event.clientY);
      previousY = event.clientY;
    },
    { signal },
  );
  const release = (event: PointerEvent) => {
    if (event.pointerId === pointer) pointer = null;
  };
  canvas.addEventListener('pointerup', release, { signal });
  canvas.addEventListener('pointercancel', release, { signal });
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      scrollBy(event.deltaY);
    },
    { passive: false, signal },
  );
  return () => listeners.abort();
}
