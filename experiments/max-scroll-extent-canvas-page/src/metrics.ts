import type { Conditions } from './conditions.ts';
import type { DocumentScrollFrame } from './document-scroll.ts';
import type { Keyboard, SafeArea } from './environment.ts';
import type { WindowStats } from './window-canvas.ts';

export interface FieldState {
  readonly focused: boolean;
  readonly value: string;
}

export interface Metrics {
  /** Range the document should have in this mode. */
  readonly targetRange: number;
  readonly range: number;
  readonly scrollTop: number;
  readonly drawnOffset: number;
  readonly surfaceTop: number;
  readonly surfaceHeight: number;
  readonly clientHeight: number;
  readonly innerHeight: number;
  readonly visualViewport: {
    readonly height: number;
    readonly offsetTop: number;
    readonly scale: number;
  } | null;
  readonly safeArea: SafeArea;
  readonly keyboard: Keyboard;
  readonly field: FieldState | null;
  readonly devicePixelRatio: number;
  readonly pointerCancels: number;
  readonly backingResizes: number;
  /** For a canvas that moves with the document. `uncovered` is the largest seen since a reset. */
  readonly window: WindowStats | null;
  /** 95th percentile of the time between frames while the page is active, in ms. */
  readonly frameTimeP95: number | null;
  readonly frameSamples: number;
  /**
   * The furthest `scrollTop` the page came to rest at, by `innerHeight`. Safari changes
   * `innerHeight` with its toolbar, so each toolbar state keeps its own end.
   */
  readonly restingEnds: Readonly<Record<string, number>>;
}

declare global {
  interface Window {
    scrollLab?: {
      readonly conditions: Conditions;
      readonly metrics: Metrics | null;
      /** Clears the counters and frame times before a recording. */
      reset(): void;
    };
  }
}

const MAX_SAMPLES = 1200;

interface DrawnState {
  readonly targetRange: number;
  readonly drawnOffset: number;
  readonly surface: DOMRect;
  readonly safeArea: SafeArea;
  readonly keyboard: Keyboard;
  readonly field: FieldState | null;
  readonly backingResizes: number;
  readonly window: WindowStats | null;
}

export function createMetricsRecorder() {
  let intervals: number[] = [];
  let pointerCancels = 0;
  let resizesBeforeReset = 0;
  let backingResizes = 0;
  let movesBeforeReset = 0;
  let moves = 0;
  let uncovered = 0;
  let restingEnds: Record<string, number> = {};
  let touching = false;

  const listeners = new AbortController();
  const passive = { passive: true, capture: true, signal: listeners.signal };
  window.addEventListener('pointercancel', () => pointerCancels++, passive);
  const trackTouch = (event: TouchEvent) => {
    touching = event.touches.length > 0;
  };
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) {
    window.addEventListener(type, trackTouch, passive);
  }

  return {
    record(frame: DocumentScrollFrame, drawn: DrawnState): Metrics {
      if (frame.interval !== null) {
        intervals.push(frame.interval);
        if (intervals.length > MAX_SAMPLES) intervals.shift();
      }
      backingResizes = drawn.backingResizes;
      moves = drawn.window?.moves ?? 0;
      uncovered = Math.max(uncovered, drawn.window?.uncovered ?? 0);
      const sorted = intervals.toSorted((a, b) => a - b);
      const viewport = window.visualViewport;
      return {
        targetRange: drawn.targetRange,
        range: frame.range,
        scrollTop: frame.scrollTop,
        drawnOffset: drawn.drawnOffset,
        surfaceTop: drawn.surface.top,
        surfaceHeight: drawn.surface.height,
        clientHeight: frame.clientHeight,
        innerHeight: window.innerHeight,
        visualViewport: viewport && {
          height: viewport.height,
          offsetTop: viewport.offsetTop,
          scale: viewport.scale,
        },
        safeArea: drawn.safeArea,
        keyboard: drawn.keyboard,
        field: drawn.field,
        devicePixelRatio: window.devicePixelRatio,
        pointerCancels,
        backingResizes: backingResizes - resizesBeforeReset,
        window: drawn.window && { moves: moves - movesBeforeReset, uncovered },
        frameTimeP95: sorted.length > 0 ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
        frameSamples: sorted.length,
        restingEnds,
      };
    },
    /** A finger that holds a bounce still also stops events, so it is not a resting place. */
    rest(frame: DocumentScrollFrame): void {
      const key = String(window.innerHeight);
      if (touching || frame.scrollTop <= (restingEnds[key] ?? 0)) return;
      restingEnds = { ...restingEnds, [key]: frame.scrollTop };
    },
    reset(): void {
      intervals = [];
      pointerCancels = 0;
      resizesBeforeReset = backingResizes;
      movesBeforeReset = moves;
      uncovered = 0;
      restingEnds = {};
    },
    dispose(): void {
      listeners.abort();
    },
  };
}

const px = (value: number) => String(Math.round(value * 100) / 100);

export function formatSafeArea({ top, right, bottom, left }: SafeArea): string {
  return [top, right, bottom, left].map(px).join(' / ');
}

export function formatMetrics(metrics: Metrics): string {
  const viewport = metrics.visualViewport;
  const ends = Object.entries(metrics.restingEnds).map(([height, end]) => `${height}→${px(end)}`);
  const rows: [string, string][] = [
    ['범위 목표/실제', `${px(metrics.targetRange)} / ${px(metrics.range)}`],
    ['scrollTop/그림', `${px(metrics.scrollTop)} / ${px(metrics.drawnOffset)}`],
    ['표면 top/높이', `${px(metrics.surfaceTop)} / ${px(metrics.surfaceHeight)}`],
    ['client/inner', `${px(metrics.clientHeight)} / ${px(metrics.innerHeight)}`],
    [
      'visualViewport',
      viewport
        ? `${px(viewport.height)} +${px(viewport.offsetTop)} ×${px(viewport.scale)}`
        : '없음',
    ],
    ['safe area 상우하좌', formatSafeArea(metrics.safeArea)],
    ...(metrics.field
      ? [
          ['키보드 위+아래', `${px(metrics.keyboard.above)} + ${px(metrics.keyboard.below)}`],
          ['입력', `${metrics.field.focused ? '포커스' : '없음'} "${metrics.field.value}"`],
        ].map(([name, value]) => [name, value] as [string, string])
      : []),
    ['DPR', px(metrics.devicePixelRatio)],
    ['pointercancel', String(metrics.pointerCancels)],
    ['백킹 리사이즈', String(metrics.backingResizes)],
    ...(metrics.window
      ? [
          ['창 이동/빈 px', `${metrics.window.moves} / ${px(metrics.window.uncovered)}`] as [
            string,
            string,
          ],
        ]
      : []),
    [
      '프레임 p95',
      metrics.frameTimeP95 === null
        ? '-'
        : `${metrics.frameTimeP95.toFixed(1)}ms (${metrics.frameSamples})`,
    ],
    ['멈춘 끝 (inner→top)', ends.join(', ') || '-'],
  ];
  return rows.map(([name, value]) => `${name}: ${value}`).join('\n');
}
