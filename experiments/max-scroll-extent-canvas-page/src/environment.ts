/** `env(safe-area-inset-*)` in CSS px. */
export interface SafeArea {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export function readSafeArea(): SafeArea {
  const style = getComputedStyle(document.documentElement);
  const read = (edge: keyof SafeArea) =>
    Number.parseFloat(style.getPropertyValue(`--safe-${edge}`)) || 0;
  return { top: read('top'), right: read('right'), bottom: read('bottom'), left: read('left') };
}

/**
 * What an open keyboard takes from the layout viewport, in CSS px. Safari may cover its lower part
 * or move it up, so that its lower end meets the keyboard and the upper part leaves the screen.
 */
export interface Keyboard {
  readonly height: number;
  /** The part of `height` that left the screen at the top. */
  readonly above: number;
  /** The part of `height` that is covered at the bottom. */
  readonly below: number;
}

/**
 * The visual viewport also shrinks in a pinch zoom, so only the time a field is edited without
 * zoom counts as a keyboard.
 */
export function readKeyboard(editing: boolean, viewportHeight: number): Keyboard {
  const viewport = window.visualViewport;
  if (!editing || !viewport || Math.abs(viewport.scale - 1) > 0.01) {
    return { height: 0, above: 0, below: 0 };
  }
  const height = Math.max(0, viewportHeight - viewport.height);
  const above = Math.min(Math.max(0, viewport.offsetTop), height);
  return { height, above, below: height - above };
}
