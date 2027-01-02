import { EXTENTS, type Paint } from './conditions.ts';
import type { SafeArea } from './environment.ts';
import type { TextField } from './text-field.ts';

// Canvas and HTML draw the same scene in the same content coordinates: bands of BAND px with
// their index and coordinate, running on past both ends, and a line at each end of the content.

const BAND = 48;
/** Part of the surface outside the logical viewport on each side, before the safe area. */
const STRIP = 48;
/** Bands before the content start that HTML prepares for the top strip. */
const LEADING_BANDS = 4;
const RULER_WIDTH = 44;
const RULER_STEP = 12;

/** The page color appears in no band, so a toolbar tinted by it is told apart from real pixels. */
export const COLORS = {
  page: '#00695c',
  dark: '#111111',
  light: '#ffd60a',
  edge: '#e60026',
  ruler: '#ffffff',
  tick: '#000000',
} as const;
const LABEL_FONT = '600 18px ui-monospace, Menlo, monospace';
const RULER_FONT = '700 12px ui-monospace, Menlo, monospace';

export interface SceneFrame {
  /** Content offset at the top of the logical viewport, in CSS px. */
  readonly offset: number;
  /** Scroll range of the scene. It can change while the page is open. */
  readonly extent: number;
  /** Time since the previous frame in ms, or null when the page was at rest. */
  readonly interval: number | null;
  readonly paint: Paint;
  readonly clientHeight: number;
  readonly safeArea: SafeArea;
  /** Painted at its place in the content, on a canvas that shows the document. */
  readonly field: TextField | null;
}

export interface SceneGeometry {
  readonly width: number;
  readonly height: number;
  readonly stripTop: number;
  readonly stripBottom: number;
  /** Logical viewport height plus the scroll range. */
  readonly contentLength: number;
}

export function measure(
  width: number,
  height: number,
  extra: number,
  frame: SceneFrame,
): SceneGeometry {
  const stripTop = STRIP + frame.safeArea.top;
  const stripBottom = STRIP + frame.safeArea.bottom + extra;
  return {
    width,
    height,
    stripTop,
    stripBottom,
    contentLength: height - stripTop - stripBottom + frame.extent,
  };
}

const bandColor = (index: number) => (index % 2 === 0 ? COLORS.dark : COLORS.light);
const labelColor = (index: number) => (index % 2 === 0 ? COLORS.light : COLORS.dark);
const bandLabel = (index: number) => `${index} · ${index * BAND}px`;

/** Fits the backing to the CSS size and DPR. Returns whether it had to be replaced. */
export function fitBacking(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  const { canvas } = context;
  const backingWidth = Math.round(width * devicePixelRatio);
  const backingHeight = Math.round(height * devicePixelRatio);
  const resized = canvas.width !== backingWidth || canvas.height !== backingHeight;
  if (resized) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }
  context.setTransform(backingWidth / width, 0, 0, backingHeight / height, 0, 0);
  return resized;
}

/** Paints the part of the scene that a canvas shows, with content coordinate 0 at `origin`. */
export function paintScene(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  origin: number,
  contentLength: number,
  ruler: boolean,
): void {
  const first = Math.floor(-origin / BAND);
  const last = Math.floor((height - origin) / BAND);

  context.textBaseline = 'middle';
  for (let index = first; index <= last; index++) {
    const top = origin + index * BAND;
    context.fillStyle = bandColor(index);
    context.fillRect(0, top, width, BAND);
    context.fillStyle = labelColor(index);
    context.font = LABEL_FONT;
    context.fillText(bandLabel(index), RULER_WIDTH * 2 + 12, top + BAND / 2);
  }

  if (ruler) paintRuler(context, height, origin);

  context.fillStyle = COLORS.edge;
  context.fillRect(0, origin - 2, width, 4);
  context.fillRect(0, origin + contentLength - 2, width, 4);
}

/** Paints a ruler along the left side of a canvas with its coordinate 0 at `origin`. */
export function paintRuler(
  context: CanvasRenderingContext2D,
  height: number,
  origin: number,
): void {
  context.textBaseline = 'middle';
  context.fillStyle = COLORS.ruler;
  context.fillRect(0, 0, RULER_WIDTH, height);
  context.fillStyle = COLORS.tick;
  context.font = RULER_FONT;
  const last = Math.floor((height - origin) / BAND);
  for (let index = Math.floor(-origin / BAND); index <= last; index++) {
    const top = origin + index * BAND;
    context.fillRect(0, top, RULER_WIDTH, 3);
    for (let y = RULER_STEP; y < BAND; y += RULER_STEP) {
      context.fillRect(0, top + y, RULER_WIDTH / 2, 1);
    }
    context.fillText(String(index), RULER_WIDTH / 2 + 2, top + BAND / 2);
  }
}

/** In a part of the screen that a keyboard covers when the page is at its start. */
const FIELD_TOP = 10 * BAND + 2;
const FIELD_INSET = 24;

/** Paints the list field on a canvas with content coordinate 0 at `origin`. */
export function paintField(
  context: CanvasRenderingContext2D,
  { field, safeArea }: SceneFrame,
  { width, stripTop }: SceneGeometry,
  origin: number,
): void {
  if (!field) return;
  const left = safeArea.left + FIELD_INSET;
  const fieldWidth = width - left - safeArea.right - FIELD_INSET;
  field.moveTo(left, stripTop + FIELD_TOP, fieldWidth);
  field.paint(context, left, origin + FIELD_TOP, fieldWidth);
}

export function paintClip(
  context: CanvasRenderingContext2D,
  { width, height, stripTop, stripBottom }: SceneGeometry,
): void {
  context.fillStyle = COLORS.page;
  context.fillRect(0, 0, width, stripTop);
  context.fillRect(0, height - stripBottom, width, stripBottom);
}

export function block(style: Partial<CSSStyleDeclaration>): HTMLDivElement {
  const element = document.createElement('div');
  Object.assign(element.style, { position: 'absolute', left: '0', right: '0', ...style });
  return element;
}

/** Enough bands for any range and viewport height, so neither rebuilds them when it changes. */
function trailingBand(): number {
  const extent = Math.max(...Object.keys(EXTENTS).map(Number));
  return Math.ceil((extent + Math.max(screen.height, 1400)) / BAND);
}

export function createHtmlScene(
  container: HTMLElement,
  ruler: boolean,
  coverPosition: 'absolute' | 'fixed',
) {
  const clip = block({ top: '0', bottom: '0', overflow: 'clip' });
  const content = block({});
  const end = block({ height: '4px', background: COLORS.edge });
  for (let index = -LEADING_BANDS; index <= trailingBand(); index++) {
    const band = block({
      top: `${index * BAND}px`,
      height: `${BAND}px`,
      paddingLeft: `${RULER_WIDTH * 2 + 12}px`,
      background: bandColor(index),
      color: labelColor(index),
      font: LABEL_FONT,
      lineHeight: `${BAND}px`,
    });
    band.textContent = bandLabel(index);
    content.append(band);
  }
  if (ruler) content.append(createRuler(0));
  content.append(block({ top: '-2px', height: '4px', background: COLORS.edge }), end);
  clip.append(content);
  container.append(clip);
  const covers = createCovers(container, coverPosition);

  return {
    draw(geometry: SceneGeometry, offset: number, paint: Paint) {
      content.style.top = `${geometry.stripTop}px`;
      content.style.transform = offset === 0 ? '' : `translateY(${-offset}px)`;
      end.style.top = `${geometry.contentLength - 2}px`;
      covers.draw(geometry, paint);
    },
  };
}

/**
 * Hides the strips outside the logical viewport. Document-flow content can only be clipped to
 * the viewport by something that stays in place, so its covers are `fixed`.
 */
export function createCovers(container: HTMLElement, position: 'absolute' | 'fixed') {
  const top = block({ position, top: '0', background: COLORS.page });
  const bottom = block({ position, bottom: '0', background: COLORS.page });
  container.append(top, bottom);
  return {
    draw(geometry: SceneGeometry, paint: Paint) {
      top.style.height = `${geometry.stripTop}px`;
      bottom.style.height = `${geometry.stripBottom}px`;
      top.hidden = bottom.hidden = paint !== 'clip';
    },
  };
}

function createRuler(left: number): HTMLElement {
  const ticks = [
    `linear-gradient(${COLORS.tick} 0 3px, transparent 3px) 0 0 / 100% ${BAND}px`,
    `linear-gradient(${COLORS.tick} 0 1px, transparent 1px) 0 0 / 50% ${RULER_STEP}px repeat-y`,
    COLORS.ruler,
  ];
  const last = trailingBand();
  const ruler = block({
    top: `${-LEADING_BANDS * BAND}px`,
    left: `${left}px`,
    right: 'auto',
    width: `${RULER_WIDTH}px`,
    height: `${(LEADING_BANDS + last + 1) * BAND}px`,
    background: ticks.join(', '),
    color: COLORS.tick,
    font: RULER_FONT,
    lineHeight: `${BAND}px`,
  });
  for (let index = -LEADING_BANDS; index <= last; index++) {
    const label = block({
      top: `${(index + LEADING_BANDS) * BAND}px`,
      left: `${RULER_WIDTH / 2 + 2}px`,
    });
    label.textContent = String(index);
    ruler.append(label);
  }
  return ruler;
}

/** Kept clear of the edges of the viewport, where Safari samples fixed elements for its bars. */
const FIXED_RULER = { first: 3, count: 8 };

/** Stays in place on the screen, beside a painted ruler that is meant to stay there too. */
export function createFixedRuler(): HTMLElement {
  const { first, count } = FIXED_RULER;
  const element = block({
    position: 'fixed',
    top: `${first * BAND}px`,
    height: `${count * BAND}px`,
    right: 'auto',
    width: `${RULER_WIDTH * 2}px`,
    overflow: 'clip',
    zIndex: '1',
    pointerEvents: 'none',
  });
  const content = block({ top: `${-first * BAND}px` });
  content.append(createRuler(RULER_WIDTH));
  element.append(content);
  return element;
}

/** Moves with the document itself. Its distance from the painted ruler is the scene's delay. */
export function createFlowRuler(extentElement: HTMLElement) {
  const element = block({
    top: '0',
    bottom: '0',
    right: 'auto',
    width: `${RULER_WIDTH * 2}px`,
    overflow: 'clip',
    zIndex: '1',
    pointerEvents: 'none',
  });
  const content = block({});
  content.append(createRuler(RULER_WIDTH));
  element.append(content);
  extentElement.append(element);
  return {
    element,
    place(stripTop: number) {
      content.style.top = `${stripTop}px`;
    },
  };
}
