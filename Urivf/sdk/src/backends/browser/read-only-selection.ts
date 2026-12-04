// SPDX-License-Identifier: BSD-3-Clause
import { setSelectionColors } from './selection-css.ts';
import type {
  DomSelectionClient,
  DomSelectionParagraph,
  DomSelectionRange,
  DomSelectionRun,
} from '@urivf/core/hosting/interaction';

interface ParagraphNode {
  data: DomSelectionParagraph;
  element: HTMLDivElement;
  content: HTMLDivElement;
  spans: HTMLSpanElement[];
}
interface Endpoint {
  paragraph: ParagraphNode;
  offset: number;
}

/** One real browser selection per View region. Text nodes stay in source order even in bidi lines. */
export class ReadOnlySelection {
  readonly element: HTMLDivElement;
  private edgeFrame = 0;
  private contact: { x: number; y: number; pointer: number } | null = null;
  private readonly paragraphs = new Map<string, ParagraphNode>();
  private owned = false;
  private previousCore = '';
  private live = true;
  private fontRevision = 0;
  private measuredRevision = -1;
  private readonly fontsChanged = () => {
    this.fontRevision++;
    this.update();
  };
  constructor(
    private readonly root: HTMLElement,
    private readonly client: DomSelectionClient,
    private readonly enabled: () => boolean,
  ) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('div');
    this.element.dataset.urivfSelectionRegion = '';
    this.element.tabIndex = -1;
    this.element.style.cssText =
      'position:absolute;inset:0;pointer-events:none;color:transparent;outline:none;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default;';
    root.appendChild(this.element);
    doc.addEventListener('selectionchange', this.changed);
    doc.fonts?.addEventListener('loadingdone', this.fontsChanged);
    this.element.addEventListener('copy', this.copy);
    this.element.addEventListener('keydown', this.key);
    this.element.addEventListener('click', this.tap);
    this.element.addEventListener('pointerdown', this.down);
    doc.addEventListener('pointermove', this.move);
    doc.addEventListener('pointerup', this.up);
    doc.addEventListener('pointercancel', this.up);
  }
  private readonly down = (event: PointerEvent) => {
    if (!event.defaultPrevented && event.button === 0)
      this.contact = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
  };
  private readonly move = (event: PointerEvent) => {
    if (this.contact?.pointer !== event.pointerId) return;
    this.contact.x = event.clientX;
    this.contact.y = event.clientY;
    if (!this.edgeFrame && this.ends() && !this.selection?.isCollapsed) this.edge();
  };
  private readonly up = (event: PointerEvent) => {
    if (this.contact?.pointer === event.pointerId) this.stopEdge();
  };
  private stopEdge() {
    this.contact = null;
    if (this.edgeFrame) this.root.ownerDocument.defaultView!.cancelAnimationFrame(this.edgeFrame);
    this.edgeFrame = 0;
  }
  private readonly edge = () => {
    this.edgeFrame = 0;
    const contact = this.contact,
      selection = this.selection;
    if (
      !contact ||
      !this.enabled() ||
      !selection?.anchorNode ||
      !this.element.contains(selection.anchorNode)
    )
      return;
    let top = Infinity,
      bottom = -Infinity;
    for (const p of this.paragraphs.values()) {
      const { clip } = p.data;
      if (clip.height <= 0 || clip.width <= 0) continue;
      const rect = p.element.getBoundingClientRect(),
        scale = rect.height / p.data.height;
      top = Math.min(top, rect.top + clip.y * scale);
      bottom = Math.max(bottom, rect.top + (clip.y + clip.height) * scale);
    }
    if (bottom - top < 32) return;
    const delta =
      contact.y > bottom - 10
        ? Math.min(24, contact.y - bottom + 11)
        : contact.y < top + 10
          ? Math.max(-24, contact.y - top - 11)
          : 0;
    if (!delta) return;
    const doc = this.element.ownerDocument,
      view = doc.defaultView!;
    const y = Math.max(top + 1, Math.min(bottom - 1, contact.y));
    const target = doc.elementFromPoint(contact.x, y);
    if (!target || !this.element.contains(target)) return;
    target.dispatchEvent(
      new view.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: contact.x,
        clientY: y,
        deltaY: delta,
      }),
    );
    type CaretDocument = Document & { caretRangeFromPoint?(x: number, y: number): Range | null };
    const caret = doc.caretPositionFromPoint?.(contact.x, y);
    const range = !caret && (doc as CaretDocument).caretRangeFromPoint?.(contact.x, y);
    const node = caret?.offsetNode || (range && range.startContainer);
    if (node && this.element.contains(node))
      selection.extend(node, caret?.offset ?? (range ? range.startOffset : 0));
    this.edgeFrame = view.requestAnimationFrame(this.edge);
  };
  private readonly tap = () => this.client.tap?.();
  private get selection() {
    return this.element.ownerDocument.getSelection();
  }
  begin(target: Node, point: { x: number; y: number }): boolean {
    if (!this.enabled()) return false;
    for (const [id, p] of this.paragraphs) {
      if (!p.element.contains(target) || !this.client.hit(id, point)) continue;
      this.client.focus();
      this.element.focus({ preventScroll: true });
      return true;
    }
    return false;
  }
  private endpoint(node: Node | null, offset: number): Endpoint | null {
    if (!node || !this.element.contains(node)) return null;
    for (const p of this.paragraphs.values()) {
      if (!p.element.contains(node)) continue;
      const range = this.element.ownerDocument.createRange();
      range.setStart(p.element, 0);
      range.setEnd(node, offset);
      return { paragraph: p, offset: range.toString().length };
    }
    if (node === this.element) {
      const child = node.childNodes[Math.min(offset, node.childNodes.length - 1)];
      const p = [...this.paragraphs.values()].find((p) => p.element === child);
      if (p)
        return { paragraph: p, offset: offset >= node.childNodes.length ? p.data.text.length : 0 };
    }
    return null;
  }
  private ends() {
    const s = this.selection;
    if (!s?.rangeCount) return null;
    const a = this.endpoint(s.anchorNode, s.anchorOffset),
      f = this.endpoint(s.focusNode, s.focusOffset);
    return a && f ? { a, f } : null;
  }
  private entries() {
    return Array.from(this.element.children, (child) =>
      this.paragraphs.get((child as HTMLElement).dataset.paragraph!)!,
    );
  }
  private selected() {
    const ends = this.ends();
    if (!ends) return null;
    const { a, f } = ends,
      nodes = this.entries();
    const ai = nodes.indexOf(a.paragraph),
      fi = nodes.indexOf(f.paragraph);
    const reverse = ai > fi || (ai === fi && a.offset > f.offset);
    const ranges = new Map<string, DomSelectionRange>();
    let text = '';
    for (let i = Math.min(ai, fi); i <= Math.max(ai, fi); i++) {
      const p = nodes[i]!,
        anchor = i === ai ? a.offset : reverse ? p.data.text.length : 0,
        focus = i === fi ? f.offset : reverse ? 0 : p.data.text.length;
      ranges.set(p.data.id, { anchor, focus });
      text += p.data.text.slice(Math.min(anchor, focus), Math.max(anchor, focus));
    }
    return { ranges, text, reverse };
  }
  private readonly changed = () => {
    if (!this.live || !this.enabled()) return;
    const selection = this.selection;
    if (
      selection?.anchorNode &&
      selection.focusNode &&
      this.element.contains(selection.anchorNode) &&
      !this.element.contains(selection.focusNode)
    ) {
      const before = !!(this.element.compareDocumentPosition(selection.focusNode) & 2);
      const nodes = this.entries(),
        p = before ? nodes[0] : nodes.at(-1);
      if (p) {
        const edge = this.resolve({ paragraph: p, offset: before ? 0 : p.data.text.length });
        selection.extend(edge.node, edge.offset);
      }
    }
    const value = this.selected();
    if (value) {
      this.owned = true;
      for (const [id, p] of this.paragraphs)
        p.data.setDomPaintedSelection?.(value.ranges.get(id) ?? null);
      this.client.change(value.ranges, value.text, value.reverse);
    } else if (this.owned) {
      this.owned = false;
      for (const p of this.paragraphs.values()) p.data.setDomPaintedSelection?.(null);
      this.client.change(new Map(), '', false);
    }
  };
  private readonly copy = (e: ClipboardEvent) => {
    const value = this.selected();
    if (!value || !e.clipboardData) return;
    e.clipboardData.setData('text/plain', value.text);
    e.preventDefault();
  };
  private readonly key = (e: KeyboardEvent) => {
    const selection = this.selection;
    if (
      e.shiftKey &&
      this.ends() &&
      selection?.modify &&
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)
    ) {
      e.preventDefault();
      const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
      selection.modify(
        'extend',
        e.key === 'ArrowUp'
          ? 'backward'
          : e.key === 'ArrowDown'
            ? 'forward'
            : e.key === 'ArrowLeft'
              ? 'left'
              : 'right',
        vertical ? 'line' : e.ctrlKey || e.altKey ? 'word' : 'character',
      );
      return;
    }
    if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) {
      const nodes = this.entries(),
        first = nodes[0],
        last = nodes.at(-1);
      if (first && last) {
        e.preventDefault();
        this.restore(
          { paragraph: first, offset: 0 },
          { paragraph: last, offset: last.data.text.length },
        );
      }
    }
  };
  private resolve({ paragraph: p, offset }: Endpoint) {
    for (let i = 0; i < p.spans.length; i++) {
      const run = p.data.runs[i]!,
        node = p.spans[i]!.firstChild;
      if (node && offset <= run.end) return { node, offset: Math.max(0, offset - run.start) };
    }
    return { node: p.element, offset: p.element.childNodes.length };
  }
  private restore(a: Endpoint, f: Endpoint) {
    const start = this.resolve(a),
      end = this.resolve(f);
    this.selection?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  }
  private measure(span: HTMLSpanElement, run: DomSelectionRun) {
    // Measure natural text and baseline in the same transformed coordinate system.
    span.style.transform = '';
    const baseline = span.ownerDocument.createElement('i');
    baseline.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    // A trailing hard break would put a marker after the text on the next line.
    span.prepend(baseline);
    const box = span.getBoundingClientRect(),
      width = box.width;
    const ascent = baseline.getBoundingClientRect().top - box.top;
    baseline.remove();
    span.style.top = run.baseline - ascent + 'px';
    if (!width || !run.width || Math.abs(width - run.width) < 0.01) return;
    const ratio = run.width / width;
    let original = 0,
      scaled = 0;
    const range = span.ownerDocument.createRange(),
      text = span.firstChild!;
    for (const cluster of run.clusters) {
      range.setStart(text, Math.max(0, cluster.start - run.start));
      range.setEnd(text, Math.min(run.end, cluster.end) - run.start);
      const rect = range.getClientRects()[0];
      if (!rect) continue;
      const left = rect.left - box.left,
        right = rect.right - box.left;
      original = Math.max(
        original,
        Math.abs(run.left + left - cluster.left),
        Math.abs(run.left + right - cluster.right),
      );
      scaled = Math.max(
        scaled,
        Math.abs(run.left + left * ratio - cluster.left),
        Math.abs(run.left + right * ratio - cluster.right),
      );
    }
    if (scaled <= original) span.style.transform = 'scaleX(' + ratio + ')';
  }
  private layout(p: ParagraphNode, data: DomSelectionParagraph) {
    const doc = this.element.ownerDocument;
    for (let i = 0; i < data.runs.length; i++) {
      const run = data.runs[i]!,
        s = run.style;
      let span = p.spans[i];
      if (!span) {
        span = doc.createElement('span');
        span.append(doc.createTextNode(''));
        p.spans.push(span);
        p.content.appendChild(span);
      }
      const value = data.text.slice(run.start, run.end);
      if (span.firstChild!.nodeValue !== value) span.firstChild!.nodeValue = value;
      span.dir = run.direction;
      Object.assign(span.style, {
        position: 'absolute',
        whiteSpace: 'pre',
        unicodeBidi: 'isolate',
        userSelect: 'text',
        webkitUserSelect: 'text',
        transformOrigin: '0 0',
        left: run.left + 'px',
        lineHeight: run.height + 'px',
        fontSize: s.fontSize + 'px',
        fontFamily: [
          ...(s.fontFamilies ?? []).map((f) => doc.defaultView!.CSS.escape(f)),
          'var(--urivf-selection-fallback, sans-serif)',
        ].join(', '),
        fontStyle: s.fontStyle ?? 'normal',
        fontWeight: String(s.fontWeight ?? 400),
        fontSynthesis: 'none',
        letterSpacing: (s.letterSpacing ?? 0) + 'px',
        wordSpacing: (s.wordSpacing ?? 0) + 'px',
        fontFeatureSettings:
          s.fontFeatures?.map((f) => '"' + f.name + '" ' + f.value).join(',') || 'normal',
        fontVariationSettings:
          s.fontVariations?.map((f) => '"' + f.axis + '" ' + f.value).join(',') || 'normal',
      });
      this.measure(span, run);
    }
    while (p.spans.length > data.runs.length) p.spans.pop()!.remove();
  }
  private clear() {
    if (this.ends()) this.selection?.removeAllRanges();
    for (const p of this.paragraphs.values()) p.data.setDomPaintedSelection?.(null);
    this.stopEdge();
    this.owned = false;
    this.previousCore = '';
    this.element.replaceChildren();
    this.paragraphs.clear();
  }
  update(): void {
    if (!this.live) return;
    const data = this.enabled() ? this.client.readParagraphs() : null;
    if (!data) {
      if (this.paragraphs.size) this.clear();
      return;
    }
    const ends = this.ends(),
      retained = ends ? this.selected()?.ranges : undefined;
    const incoming = new Set(data.map((p) => p.id));
    for (const [id, p] of this.paragraphs) {
      if (incoming.has(id)) continue;
      if (retained?.has(id)) {
        p.element.style.clipPath = 'inset(100%)';
        continue;
      }
      p.data.setDomPaintedSelection?.(null);
      p.element.remove();
      this.paragraphs.delete(id);
    }
    let changedLayout = false;
    let previous: ParagraphNode | undefined;
    for (const item of data) {
      let p = this.paragraphs.get(item.id);
      const dirty = !p || p.data.runs !== item.runs || this.measuredRevision !== this.fontRevision;
      if (!p) {
        const element = this.element.ownerDocument.createElement('div');
        element.dataset.paragraph = item.id;
        element.style.cssText =
          'position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:auto;user-select:text;-webkit-user-select:text;touch-action:none;cursor:text;';
        const content = this.element.ownerDocument.createElement('div');
        content.style.cssText =
          'position:absolute;inset:0;user-select:text;-webkit-user-select:text';
        element.appendChild(content);
        p = { element, content, data: item, spans: [] };
        this.paragraphs.set(item.id, p);
        const next = data
          .slice(data.indexOf(item) + 1)
          .map((d) => this.paragraphs.get(d.id))
          .find(Boolean);
        this.element.insertBefore(element, next?.element ?? null);
      } else if (previous && previous.element.compareDocumentPosition(p.element) & 2) {
        previous.element.after(p.element);
        changedLayout = true;
      }
      previous = p;
      const colorsChanged = dirty || p.data.selectionColor !== item.selectionColor;
      if (p.data.setDomPaintedSelection !== item.setDomPaintedSelection) {
        p.data.setDomPaintedSelection?.(null);
        item.setDomPaintedSelection?.(retained?.get(item.id) ?? null);
      }
      p.data = item;
      const { clip, offset } = item;
      p.element.style.width = item.width + 'px';
      p.element.style.height = item.height + 'px';
      p.element.style.clipPath =
        clip.width <= 0 || clip.height <= 0
          ? 'inset(100%)'
          : 'inset(' +
            clip.y +
            'px ' +
            (item.width - clip.x - clip.width) +
            'px ' +
            (item.height - clip.y - clip.height) +
            'px ' +
            clip.x +
            'px)';
      if (dirty) {
        p.element.style.transform = 'none';
        this.layout(p, item);
        changedLayout = true;
      }
      if (colorsChanged) {
        for (const [index, span] of p.spans.entries())
          setSelectionColors(
            span,
            item.selectionColor,
            item.runs[index]!.style.color ?? 0xff000000,
          );
      }
      p.element.style.transform = 'matrix3d(' + item.transform.join(',') + ')';
      p.content.style.transform = 'translate(' + offset.x + 'px,' + offset.y + 'px)';
    }
    this.measuredRevision = this.fontRevision;
    if (
      changedLayout &&
      ends &&
      this.paragraphs.has(ends.a.paragraph.data.id) &&
      this.paragraphs.has(ends.f.paragraph.data.id)
    )
      this.restore(ends.a, ends.f);
    const single = data.length === 1 ? data[0] : undefined;
    const range = single && this.client.readSelection?.();
    const requested =
      single && range
        ? {
            anchor: { id: single.id, offset: range.anchor },
            focus: { id: single.id, offset: range.focus },
          }
        : this.client.readRegionSelection?.();
    const key = requested ? JSON.stringify(requested) : '';
    const changed = key !== this.previousCore;
    this.previousCore = key;
    if (
      changed &&
      requested &&
      this.client.hasFocus?.() &&
      (!this.selection?.rangeCount || ends || this.selection.isCollapsed)
    ) {
      const a = this.paragraphs.get(requested.anchor.id),
        f = this.paragraphs.get(requested.focus.id);
      if (
        a &&
        f &&
        (a !== ends?.a.paragraph ||
          f !== ends?.f.paragraph ||
          requested.anchor.offset !== ends.a.offset ||
          requested.focus.offset !== ends.f.offset)
      )
        this.restore(
          { paragraph: a, offset: requested.anchor.offset },
          { paragraph: f, offset: requested.focus.offset },
        );
    }
  }
  dispose() {
    this.live = false;
    const doc = this.element.ownerDocument;
    doc.removeEventListener('selectionchange', this.changed);
    doc.removeEventListener('pointermove', this.move);
    doc.removeEventListener('pointerup', this.up);
    doc.removeEventListener('pointercancel', this.up);
    doc.fonts?.removeEventListener('loadingdone', this.fontsChanged);
    this.clear();
    this.element.remove();
  }
}
