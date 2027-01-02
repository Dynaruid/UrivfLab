// SPDX-License-Identifier: BSD-3-Clause
import type { WebApplication } from '@urivf/sdk/frontend/dom/application';

const query = new URLSearchParams(location.search);

/** Adds the page of expandable-view-page.ts to the tabs. */
export const scrollLab = query.has('scrollLab');
/** Draws a ruler on the canvas and a fixed one beside it. */
export const ruler = query.get('ruler') === '1';

interface LabPosition {
  readonly pixels: number;
  readonly maxScrollExtent: number;
}

interface LabSource {
  position(): LabPosition | undefined;
  presses(): number;
}

/** Read together in one frame. */
interface LabSample {
  readonly time: number;
  readonly pixels: number | null;
  readonly maxScrollExtent: number | null;
  readonly scrollTop: number;
  readonly innerHeight: number;
}

interface LabSummary {
  readonly frames: number;
  /** Of the time between two frames, in ms. */
  readonly p95: number | null;
  /** How often the drawing surface was made anew. */
  readonly surfaces: number;
  readonly samples: readonly LabSample[];
}

declare global {
  interface Window {
    scrollLab?: {
      readonly metrics: WebApplication['view']['currentMetrics'] | undefined;
      readonly rendering: WebApplication['rendering'] | undefined;
      readonly presses: number;
      read(): LabSample;
      start(): void;
      stop(): LabSummary;
    };
  }
}

let view: WebApplication['view'] | undefined;
let application: WebApplication | undefined;

/** Called when the app is ready, also after it was opened again. */
export function watchApplication(next: WebApplication): void {
  application = next;
  view = next.view;
}

const BAND = 48;

/** Kept clear of the edges of the viewport, where Safari samples fixed elements for its bars. */
function fixedRuler(): HTMLElement {
  const element = document.createElement('div');
  element.ariaHidden = 'true';
  element.style.cssText = `position:fixed;z-index:1;top:${3 * BAND}px;left:44px;width:44px;pointer-events:none`;
  for (let index = 3; index < 11; index++) {
    const row = document.createElement('div');
    row.textContent = String(index);
    row.style.cssText = `box-sizing:border-box;height:${BAND}px;border-top:3px solid #000;background:#fff;color:#000;font:12px system-ui`;
    element.append(row);
  }
  return element;
}

/** Publishes the numbers of the list and the document for a test or the web inspector. */
export function connectScrollLab(source: LabSource): () => void {
  let request = 0;
  let samples: LabSample[] = [];
  let surfaces = 0;
  const read = (time = performance.now()): LabSample => {
    const position = source.position();
    return {
      time,
      pixels: position?.pixels ?? null,
      maxScrollExtent: position?.maxScrollExtent ?? null,
      scrollTop: document.scrollingElement!.scrollTop,
      innerHeight,
    };
  };
  const tick = (time: number) => {
    samples.push(read(time));
    request = requestAnimationFrame(tick);
  };
  const lab: NonNullable<Window['scrollLab']> = {
    get metrics() {
      return view?.currentMetrics;
    },
    get rendering() {
      return application?.rendering;
    },
    get presses() {
      return source.presses();
    },
    read: () => read(),
    start() {
      cancelAnimationFrame(request);
      samples = [];
      surfaces = view?.currentMetrics.nativeSurfaceGeneration ?? 0;
      request = requestAnimationFrame(tick);
    },
    stop() {
      cancelAnimationFrame(request);
      const intervals = samples
        .slice(1)
        .map(({ time }, index) => time - samples[index]!.time)
        .sort((left, right) => left - right);
      return {
        frames: samples.length,
        p95: intervals[Math.floor(intervals.length * 0.95)] ?? null,
        surfaces: (view?.currentMetrics.nativeSurfaceGeneration ?? 0) - surfaces,
        samples,
      };
    },
  };
  window.scrollLab = lab;
  const element = ruler ? fixedRuler() : undefined;
  if (element) document.body.append(element);
  return () => {
    cancelAnimationFrame(request);
    element?.remove();
    if (window.scrollLab === lab) delete window.scrollLab;
  };
}
