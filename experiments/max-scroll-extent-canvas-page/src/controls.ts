import type { Conditions } from './conditions.ts';
import type { Keyboard, SafeArea } from './environment.ts';
import { createGestures, type GestureCounts } from './gestures.ts';
import { createLayers, type PaintLayer } from './layer.ts';
import { formatSafeArea } from './metrics.ts';
import { FIELD_HEIGHT, type TextField } from './text-field.ts';

// What stays in place over the scrolling scene: a title and a floating tab bar inside the safe
// area, and on request the outlines of the viewport and the safe area. The controls are painted
// either on one transparent canvas over the whole viewport or on one canvas for each control.
// Comparing the two tells whether the transparent part changes what Safari shows behind its bars.

const INSET = 24;
const BARS = [
  { edge: 'top', offset: 12, height: 44, label: '고정 제목' },
  { edge: 'bottom', offset: 12, height: 56, label: '고정 탭 바' },
] as const;
type Bar = (typeof BARS)[number];
const FIELD_OFFSET = 12;

/** In no other part of the scene. */
const VIEWPORT_COLOR = '#00e5ff';
const SAFE_AREA_COLOR = '#ff00c8';
const KEYBOARD_COLOR = '#39ff14';
const OUTLINE = 4;

interface FixedCanvas {
  readonly layer: PaintLayer;
  place?(safe: SafeArea, keyboard: Keyboard): void;
  paint(
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    safe: SafeArea,
    keyboard: Keyboard,
  ): void;
}

export function createControls(
  conditions: Conditions,
  field: TextField | null,
  onChange: () => void,
) {
  const { controls, safe } = conditions;
  const createLayer = () => createLayers(conditions.layer, 1)[0];
  const fixedField = field?.place === 'fixed' ? field : null;
  // A fixed field takes the place of the tab bar.
  const bars = BARS.filter(({ edge }) => edge === 'top' || !fixedField);
  const canvases: FixedCanvas[] =
    controls === 'split' ? bars.map((bar) => createBarCanvas(createLayer(), bar)) : [];
  const viewport =
    controls === 'canvas' || safe || field
      ? createViewportCanvas(createLayer(), controls === 'canvas' ? bars : [], safe, fixedField)
      : null;
  if (viewport) canvases.push(viewport);
  for (const { layer } of canvases) {
    layer.canvas.dataset.controls = '';
    Object.assign(layer.canvas.style, { position: 'fixed', zIndex: '2', pointerEvents: 'none' });
    document.body.append(layer.canvas);
  }
  // The baseline scrolls with its own touches.
  const gestures =
    conditions.gestures && conditions.mode !== 'inner-canvas'
      ? createGestureCanvas(createLayer(), conditions, onChange)
      : null;
  if (gestures) canvases.push(gestures.fixed);
  return {
    get viewportHeight() {
      return viewport?.layer.canvas.getBoundingClientRect().height ?? window.innerHeight;
    },
    get gestures(): GestureCounts | null {
      return gestures?.counts ?? null;
    },
    reset() {
      gestures?.reset();
    },
    draw(safeArea: SafeArea, keyboard: Keyboard) {
      for (const { layer, place, paint } of canvases) {
        place?.(safeArea, keyboard);
        const { width, height } = layer.canvas.getBoundingClientRect();
        layer.fit(width, height);
        layer.context.clearRect(0, 0, width, height);
        paint(layer.context, width, height, safeArea, keyboard);
        layer.present();
      }
    },
    dispose() {
      gestures?.dispose();
      for (const { layer } of canvases) {
        layer.canvas.remove();
        layer.dispose();
      }
    },
  };
}

/**
 * Distance of a bar from its edge of the layout viewport. The title stays in sight when the
 * browser pans to an edited field. The tab bar stays behind the keyboard, as in native apps.
 */
function barInset({ edge, offset }: Bar, safe: SafeArea, keyboard: Keyboard): number {
  return offset + (edge === 'top' ? Math.max(safe.top, keyboard.above) : safe.bottom);
}

function createGestureCanvas(layer: PaintLayer, conditions: Conditions, onChange: () => void) {
  const { canvas } = layer;
  canvas.dataset.gestures = '';
  Object.assign(canvas.style, {
    position: 'fixed',
    zIndex: '2',
    top: '0',
    left: '0',
    width: '100%',
    height: '100dvh',
  });
  document.body.append(canvas);
  const gestures = createGestures(conditions, layer, onChange);
  const fixed: FixedCanvas = { layer, place: gestures.place, paint: gestures.paint };
  return {
    fixed,
    get counts() {
      return gestures.counts;
    },
    reset: gestures.reset,
    dispose: gestures.dispose,
  };
}

function createViewportCanvas(
  layer: PaintLayer,
  bars: readonly Bar[],
  outlines: boolean,
  field: TextField | null,
): FixedCanvas {
  const { canvas } = layer;
  Object.assign(canvas.style, { top: '0', left: '0', width: '100%', height: '100dvh' });
  return {
    layer,
    paint(context, width, height, safe, keyboard) {
      const left = safe.left + INSET;
      const barWidth = width - left - safe.right - INSET;
      for (const bar of bars) {
        const inset = barInset(bar, safe, keyboard);
        const top = bar.edge === 'top' ? inset : height - inset - bar.height;
        paintBar(context, bar, left, top, barWidth);
      }
      if (outlines) paintOutlines(context, width, height, safe, keyboard);
      if (field) {
        const bottom = Math.max(safe.bottom, keyboard.below) + FIELD_OFFSET;
        const top = height - bottom - FIELD_HEIGHT;
        field.moveTo(left, top, barWidth);
        field.paint(context, left, top, barWidth);
      }
    },
  };
}

function createBarCanvas(layer: PaintLayer, bar: Bar): FixedCanvas {
  const { style } = layer.canvas;
  Object.assign(style, {
    left: `calc(${INSET}px + var(--safe-left))`,
    width: `calc(100% - ${2 * INSET}px - var(--safe-left) - var(--safe-right))`,
    height: `${bar.height}px`,
  });
  return {
    layer,
    place(safe, keyboard) {
      style[bar.edge] = `${barInset(bar, safe, keyboard)}px`;
    },
    paint: (context, width) => paintBar(context, bar, 0, 0, width),
  };
}

function paintBar(
  context: CanvasRenderingContext2D,
  { height, label }: Bar,
  left: number,
  top: number,
  width: number,
): void {
  context.beginPath();
  context.roundRect(left, top, width, height, height / 2);
  context.fillStyle = 'rgb(255 255 255 / 85%)';
  context.fill();
  paintLabel(context, label, left + width / 2, top + height / 2);
}

/**
 * The lines lie inside what they outline. Dashes on the solid line mean that the viewport and the
 * safe area agree. An open keyboard adds an outline of what it leaves visible.
 */
function paintOutlines(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  safe: SafeArea,
  keyboard: Keyboard,
): void {
  const outline = (color: string, { top, right, bottom, left }: SafeArea) => {
    context.lineWidth = OUTLINE;
    context.strokeStyle = color;
    context.strokeRect(
      left + OUTLINE / 2,
      top + OUTLINE / 2,
      width - left - right - OUTLINE,
      height - top - bottom - OUTLINE,
    );
  };
  outline(SAFE_AREA_COLOR, safe);
  context.setLineDash([12, 12]);
  outline(VIEWPORT_COLOR, { top: 0, right: 0, bottom: 0, left: 0 });
  context.setLineDash([]);
  const visible = {
    ...safe,
    top: Math.max(safe.top, keyboard.above),
    bottom: Math.max(safe.bottom, keyboard.below),
  };
  const size = ({ top, right, bottom, left }: SafeArea) =>
    `${Math.round(width - left - right)} × ${Math.round(height - top - bottom)}`;
  const lines = [
    `viewport ${Math.round(width)} × ${Math.round(height)}`,
    `safe area ${size(safe)}`,
    `상/우/하/좌 ${formatSafeArea(safe)}`,
  ];
  if (keyboard.height > 0) {
    outline(KEYBOARD_COLOR, visible);
    const [taken, above, below] = [keyboard.height, keyboard.above, keyboard.below].map(Math.round);
    lines.push(`키보드 ${taken} (위 ${above}, 아래 ${below})`, `남은 영역 ${size(visible)}`);
  }

  const center = (visible.left + width - visible.right) / 2;
  // Below the title.
  const boxTop = visible.top + 68;
  const boxHeight = lines.length * 22 + 8;
  context.fillStyle = 'rgb(255 255 255 / 90%)';
  context.fillRect(center - 105, boxTop, 210, boxHeight);
  lines.forEach((line, index) => paintLabel(context, line, center, boxTop + 15 + index * 22));
}

function paintLabel(context: CanvasRenderingContext2D, label: string, x: number, y: number): void {
  context.fillStyle = '#111111';
  context.font = '600 16px system-ui, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label, x, y);
}
