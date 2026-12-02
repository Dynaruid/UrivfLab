// SPDX-License-Identifier: BSD-3-Clause
(function (insets) {
  const style = document.documentElement?.style;
  if (!style) return;

  const sides = ['top', 'right', 'bottom', 'left'];
  const savedViewport = Symbol.for('urivf.ios-rotation-viewport');
  if (insets) {
    if (!(savedViewport in window)) {
      const viewport = document.querySelector('meta[name="viewport"]');
      const content = viewport?.content;
      window[savedViewport] = null;
      if (content && /\bwidth\s*=\s*device-width\b/i.test(content) && visualViewport?.scale === 1) {
        // WebKit may fit the previous layout to the new width while the web process catches up.
        const descriptors = content
          .split(/[,;]/)
          .filter((value) => !/^\s*(minimum|maximum)-scale\s*=/i.test(value));
        const rotating = [...descriptors, 'minimum-scale=1', 'maximum-scale=1'].join(', ');
        window[savedViewport] = { viewport, content, rotating };
        viewport.content = rotating;
      }
    }
    sides.forEach((side, index) =>
      style.setProperty('--urivf-safe-area-' + side, insets[index] + 'px'),
    );
  } else {
    const saved = window[savedViewport];
    if (saved && saved.viewport.content === saved.rotating) saved.viewport.content = saved.content;
    delete window[savedViewport];
    for (const side of sides) style.removeProperty('--urivf-safe-area-' + side);
  }
  window.dispatchEvent(new Event('urivf:viewport-insets'));
});
