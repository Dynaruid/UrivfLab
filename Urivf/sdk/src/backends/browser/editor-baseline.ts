// SPDX-License-Identifier: BSD-3-Clause
const fontProperties = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontFeatureSettings',
  'fontVariationSettings',
  'fontSynthesis',
  'lineHeight',
] as const;

/** Measure the browser's first line with the editor's actual fallback fonts. */
export class EditorBaseline {
  private font: readonly string[] = [];
  private text = '';
  private fontRevision = -1;
  private baseline = 0;
  private lineHeight = 0;

  read(
    element: HTMLInputElement | HTMLTextAreaElement,
    end: number,
    height: number,
    fontRevision: number,
  ) {
    const style = element.style;
    const text =
      element.type === 'password' ? '•' : element.value.slice(0, end).replace(/[\r\n]+$/, '');
    if (
      this.text !== text ||
      this.fontRevision !== fontRevision ||
      fontProperties.some((p, i) => style[p] !== this.font[i])
    ) {
      const doc = element.ownerDocument;
      const line = doc.createElement('div');
      const marker = doc.createElement('i');
      line.style.cssText =
        'position:fixed;top:0;left:0;width:max-content;visibility:hidden;pointer-events:none;white-space:pre;';
      for (const property of fontProperties) line.style[property] = style[property];
      line.style.fontFamily = doc.defaultView!.getComputedStyle(element).fontFamily;
      line.lang = element.lang;
      line.dir = element.dir;
      marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      line.append(marker, text);
      doc.body.appendChild(line);
      try {
        const rect = line.getBoundingClientRect();
        this.baseline = marker.getBoundingClientRect().top - rect.top;
        this.lineHeight = rect.height;
        this.text = text;
        this.fontRevision = fontRevision;
        this.font = fontProperties.map((p) => style[p]);
      } finally {
        line.remove();
      }
    }
    return this.baseline + (element.tagName === 'INPUT' ? (height - this.lineHeight) / 2 : 0);
  }
}
