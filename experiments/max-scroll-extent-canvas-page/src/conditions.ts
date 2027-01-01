/** Everything that decides what the page shows. Each value is reproducible from the query. */
export interface Conditions {
  readonly mode: Mode;
  /** Scroll range of the scene in CSS px. */
  readonly extent: number;
  readonly height: HeightUnit;
  /** Height added to the surface beyond the viewport unit, in CSS px. */
  readonly extra: number;
  readonly paint: Paint;
  /** Fixed app controls over the scene. */
  readonly controls: Controls;
  /** Outlines the viewport and the safe area. */
  readonly safe: boolean;
  /** Where a text field is painted. */
  readonly field: FieldPlace;
  /** For `window-canvas`: what its canvas holds above and below the viewport, in CSS px. */
  readonly margin: number;
  /** For `window-canvas`: how many canvases take turns. */
  readonly buffers: number;
  /** For `window-canvas`: places the canvas ahead in the direction of the scroll. */
  readonly lead: boolean;
  /** Shows a document-flow ruler beside the painted one. */
  readonly ruler: boolean;
  readonly panel: boolean;
  /** Where the page opens. Simulators and tests use it in place of a drag. */
  readonly at: Position;
}

export const MODES = {
  'inner-canvas': 'Canvas 내부 스크롤 (기준)',
  'fixed-canvas': '고정 Canvas (후보 A)',
  'sticky-canvas': 'Sticky Canvas',
  'fixed-html': '고정 HTML',
  'flow-html': '문서 흐름 HTML',
  'window-canvas': '움직이는 창 Canvas (후보 B)',
  underlay: '고정 Canvas + 문서 띠 (예비안)',
} as const;
export type Mode = keyof typeof MODES;

export const EXTENTS = { '0': '0', '1200': '1200', '4800': '4800' } as const;

export const HEIGHT_UNITS = { dvh: '100dvh', lvh: '100lvh', svh: '100svh' } as const;
export type HeightUnit = keyof typeof HEIGHT_UNITS;

export const EXTRA_HEIGHTS = { '0': '0', '96': '+96' } as const;

export const PAINTS = { surface: '표면 전체', clip: '논리 viewport 클립' } as const;
export type Paint = keyof typeof PAINTS;

export const CONTROLS = {
  none: '없음',
  canvas: '화면 전체 Canvas',
  split: '바마다 Canvas',
} as const;
export type Controls = keyof typeof CONTROLS;

/** The list field needs a canvas that shows the document. */
export const FIELDS = { none: '없음', list: '목록 안', fixed: '하단 고정' } as const;
export type FieldPlace = keyof typeof FIELDS;

/** The smallest one is there to see the edges run out. */
export const MARGINS = { '100': '100', '400': '400', '800': '800' } as const;

export const BUFFERS = { '1': '1장', '2': '2장' } as const;

export const POSITIONS = { start: '상단', middle: '중간', end: '하단' } as const;
export type Position = keyof typeof POSITIONS;
export const POSITION_FRACTIONS: Record<Position, number> = { start: 0, middle: 0.5, end: 1 };

function choose<T extends string>(
  choices: Readonly<Record<T, unknown>>,
  value: string | null,
  fallback: T,
): T {
  return value !== null && Object.hasOwn(choices, value) ? (value as T) : fallback;
}

export function parseConditions(search: string): Conditions {
  const query = new URLSearchParams(search);
  return {
    mode: choose(MODES, query.get('mode'), 'fixed-canvas'),
    extent: Number(choose(EXTENTS, query.get('extent'), '1200')),
    height: choose(HEIGHT_UNITS, query.get('height'), 'dvh'),
    extra: Number(choose(EXTRA_HEIGHTS, query.get('extra'), '0')),
    paint: choose(PAINTS, query.get('paint'), 'surface'),
    controls: choose(CONTROLS, query.get('controls'), 'none'),
    safe: query.get('safe') === '1',
    field: choose(FIELDS, query.get('field'), 'none'),
    margin: Number(choose(MARGINS, query.get('margin'), '400')),
    buffers: Number(choose(BUFFERS, query.get('buffers'), '2')),
    lead: query.get('lead') === '1',
    ruler: query.get('ruler') === '1',
    panel: query.get('panel') !== '0',
    at: choose(POSITIONS, query.get('at'), 'start'),
  };
}

/** Writes the conditions that the mode compares, and the rest only when they are not default. */
export function formatConditions(conditions: Conditions): string {
  const query = new URLSearchParams({
    mode: conditions.mode,
    extent: String(conditions.extent),
    height: conditions.height,
    extra: String(conditions.extra),
    paint: conditions.paint,
  });
  if (conditions.controls !== 'none') query.set('controls', conditions.controls);
  if (conditions.safe) query.set('safe', '1');
  if (conditions.field !== 'none') query.set('field', conditions.field);
  if (conditions.mode === 'window-canvas') {
    query.set('margin', String(conditions.margin));
    query.set('buffers', String(conditions.buffers));
    query.set('lead', conditions.lead ? '1' : '0');
  }
  if (conditions.ruler) query.set('ruler', '1');
  if (!conditions.panel) query.set('panel', '0');
  if (conditions.at !== 'start') query.set('at', conditions.at);
  return `?${query}`;
}
