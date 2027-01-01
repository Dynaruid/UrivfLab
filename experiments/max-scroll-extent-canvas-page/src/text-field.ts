import type { FieldPlace } from './conditions.ts';

// A text field whose box, text, selection and caret are painted on a canvas. A canvas cannot
// open a keyboard, so a real input without visible parts lies exactly over the painted field. It
// takes the tap, the focus and the IME, and what it holds is painted.

export const FIELD_HEIGHT = 44;
const PADDING = 14;
const FONT = '400 17px system-ui, sans-serif';
const COLORS = {
  box: '#ffffff',
  border: '#8e8e93',
  focus: '#007aff',
  selection: '#b3d7ff',
  text: '#111111',
  hint: '#8e8e93',
} as const;
const HINTS: Record<Exclude<FieldPlace, 'none'>, string> = {
  list: '목록 입력창',
  fixed: '고정 입력창',
};

export interface TextField {
  readonly place: Exclude<FieldPlace, 'none'>;
  readonly focused: boolean;
  readonly value: string;
  /** Changes with everything that the painted field shows. */
  readonly revision: number;
  /** Lays the input over the painted field: in document or layout viewport coordinates. */
  moveTo(left: number, top: number, width: number): void;
  paint(context: CanvasRenderingContext2D, left: number, top: number, width: number): void;
  dispose(): void;
}

export function createTextField(place: FieldPlace, onChange: () => void): TextField | null {
  if (place === 'none') return null;
  const hint = HINTS[place];
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'text-field';
  input.autocomplete = 'off';
  input.autocapitalize = 'off';
  input.spellcheck = false;
  input.enterKeyHint = 'done';
  input.setAttribute('aria-label', hint);
  Object.assign(input.style, {
    position: place === 'list' ? 'absolute' : 'fixed',
    height: `${FIELD_HEIGHT}px`,
    padding: `0 ${PADDING}px`,
    font: FONT,
  });
  document.body.append(input);

  let revision = 0;
  const change = () => {
    revision++;
    onChange();
  };
  const listeners = new AbortController();
  const { signal } = listeners;
  for (const type of ['input', 'focus', 'blur', 'select', 'keyup', 'pointerup']) {
    input.addEventListener(type, change, { signal });
  }
  document.addEventListener(
    'selectionchange',
    () => {
      if (document.activeElement === input) change();
    },
    { signal },
  );
  input.addEventListener(
    'keydown',
    (event) => {
      // The Enter that ends an IME composition belongs to the IME.
      if (event.key === 'Enter' && !event.isComposing) input.blur();
    },
    { signal },
  );

  return {
    place,
    get focused() {
      return document.activeElement === input;
    },
    get value() {
      return input.value;
    },
    get revision() {
      return revision;
    },
    moveTo(left, top, width) {
      input.style.left = `${left}px`;
      input.style.top = `${top}px`;
      input.style.width = `${width}px`;
    },
    paint(context, left, top, width) {
      const focused = document.activeElement === input;
      const middle = top + FIELD_HEIGHT / 2;
      context.save();
      context.beginPath();
      context.roundRect(left + 1, top + 1, width - 2, FIELD_HEIGHT - 2, 10);
      context.fillStyle = COLORS.box;
      context.fill();
      context.lineWidth = 2;
      context.strokeStyle = focused ? COLORS.focus : COLORS.border;
      context.stroke();

      context.font = FONT;
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      const { value } = input;
      const start = input.selectionStart ?? value.length;
      const end = input.selectionEnd ?? value.length;
      const before = (index: number) => context.measureText(value.slice(0, index)).width;
      const room = width - 2 * PADDING;
      // A long text shows the part around the caret, as the input does.
      const origin = left + PADDING - Math.max(0, (focused ? before(end) : 0) - room);
      context.beginPath();
      context.rect(left + PADDING - 1, top, room + 2, FIELD_HEIGHT);
      context.clip();
      if (focused && start !== end) {
        context.fillStyle = COLORS.selection;
        context.fillRect(origin + before(start), middle - 12, before(end) - before(start), 24);
      }
      context.fillStyle = value ? COLORS.text : COLORS.hint;
      context.fillText(value || hint, origin, middle);
      if (focused && start === end) {
        context.fillStyle = COLORS.focus;
        context.fillRect(origin + before(end) - 1, middle - 12, 2, 24);
      }
      context.restore();
    },
    dispose() {
      listeners.abort();
      input.remove();
    },
  };
}
