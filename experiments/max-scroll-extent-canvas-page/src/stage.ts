import type { Conditions, Paint } from './conditions.ts';
import { clampOffset, connectDocumentScroll } from './document-scroll.ts';
import { readKeyboard, readSafeArea } from './environment.ts';
import { createMetricsRecorder, type Metrics } from './metrics.ts';
import { createControls } from './controls.ts';
import { createSurface } from './surface.ts';
import { createTextField } from './text-field.ts';

export interface Stage {
  /** Offset to hand to the next stage so that a change of condition keeps the place. */
  readonly offset: number;
  scrollTo(offset: number): void;
  scrollToFraction(fraction: number): void;
  setPaint(paint: Paint): void;
  resetMetrics(): void;
  dispose(): void;
}

/** Connects the document, the surface and the metrics for one set of conditions. */
export function mountStage(conditions: Conditions, onMetrics: (metrics: Metrics) => void): Stage {
  const { extent } = conditions;
  const inner = conditions.mode === 'inner-canvas';
  const targetRange = inner ? 0 : extent;
  let paint = conditions.paint;
  let innerOffset = 0;

  const recorder = createMetricsRecorder();
  const connection = connectDocumentScroll({
    extent: targetRange,
    onFrame(frame) {
      const drawnOffset = inner ? innerOffset : clampOffset(frame.scrollTop, extent);
      const safeArea = readSafeArea();
      const keyboard = readKeyboard(field?.focused ?? false, controls.viewportHeight);
      surface.draw({
        offset: drawnOffset,
        interval: frame.interval,
        paint,
        clientHeight: frame.clientHeight,
        safeArea,
        field: field?.place === 'list' ? field : null,
      });
      controls.draw(safeArea, keyboard);
      onMetrics(
        recorder.record(frame, {
          targetRange,
          drawnOffset,
          surface: surface.element.getBoundingClientRect(),
          safeArea,
          keyboard,
          field: field && { focused: field.focused, value: field.value },
          backingResizes: surface.backingResizes,
          window: surface.window,
        }),
      );
    },
    onIdle: recorder.rest,
  });
  const surface = createSurface(conditions, connection.element);
  const field = createTextField(conditions.field, connection.invalidate);
  const controls = createControls(conditions, field);

  const scrollTo = (offset: number) => {
    if (inner) {
      innerOffset = clampOffset(offset, extent);
      connection.invalidate();
    } else {
      connection.scrollTo(offset);
    }
  };
  const unbindInput =
    inner && surface.canvas
      ? bindInnerScroll(surface.canvas, (delta) => scrollTo(innerOffset + delta))
      : null;

  return {
    get offset() {
      return inner ? innerOffset : connection.scrollTop;
    },
    scrollTo,
    // The real range, so that the end button also shows a range that came out wrong.
    scrollToFraction: (fraction) => scrollTo(fraction * (inner ? extent : connection.range)),
    setPaint(next) {
      paint = next;
      connection.invalidate();
    },
    resetMetrics() {
      recorder.reset();
      connection.invalidate();
    },
    dispose() {
      unbindInput?.();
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
