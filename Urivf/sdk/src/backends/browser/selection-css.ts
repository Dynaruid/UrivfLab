// SPDX-License-Identifier: BSD-3-Clause
import { Color } from '@urivf/core/ui/color';

const previous = new WeakMap<HTMLElement, { background: number | null; foreground: number }>();
export function cssColor(argb: number): string {
  return (
    '#' +
    (argb & 0xffffff).toString(16).padStart(6, '0') +
    (argb >>> 24).toString(16).padStart(2, '0')
  );
}

/** Native selection paints over the canvas. Preserve translucent theme colors and rich text ink. */
export function setSelectionColors(
  element: HTMLElement,
  background: number | null,
  foreground: number,
): void {
  const last = previous.get(element);
  if (last?.background === background && last.foreground === foreground) return;
  previous.set(element, { background, foreground });
  if (background === null) {
    element.style.removeProperty('--urivf-selection-background');
    element.style.removeProperty('--urivf-selection-foreground');
    return;
  }
  const highlight = new Color(background);
  let ink = foreground;
  // Preserve run colors on translucent highlights and keep selected ink legible
  // on strong backgrounds. The DOM supplies the selected glyphs in both cases.
  if (background >>> 24 >= 192) {
    const bg = highlight.computeLuminance();
    const fg = new Color(foreground).computeLuminance();
    if ((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) < 4.5)
      ink = bg > 0.179 ? 0xff000000 : 0xffffffff;
  }
  element.style.setProperty('--urivf-selection-background', cssColor(background));
  element.style.setProperty('--urivf-selection-foreground', cssColor(ink));
}

export function installSelectionStyle(doc: Document): HTMLStyleElement {
  const style = doc.createElement('style');
  const selectors = [
    '[data-urivf-selection-region] span::selection',
    'input[data-urivf-input-carrier]::selection',
    'textarea[data-urivf-input-carrier]::selection',
  ].join(',');
  style.textContent =
    selectors +
    '{background-color:var(--urivf-selection-background,Highlight);' +
    'color:var(--urivf-selection-foreground,HighlightText)}' +
    '@media (forced-colors:active){' +
    selectors +
    '{background-color:Highlight;color:HighlightText}}';
  doc.head.appendChild(style);
  return style;
}
