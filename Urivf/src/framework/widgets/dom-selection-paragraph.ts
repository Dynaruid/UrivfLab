// SPDX-License-Identifier: BSD-3-Clause
import type {
  DomSelectionParagraph,
  DomSelectionRange,
  DomSelectionRun,
} from '../../hosting/interaction.ts';
import type { TextLayout } from '../../ui/types.ts';
import { fullTransform } from '../../ui/geometry.ts';
import { Rect } from '../../ui/rect.ts';
import { Offset } from '../../ui/offset.ts';
import { mergeTextRunStyle, paragraphFontVariations } from '../../ui/text-builder.ts';
import type { TextPainter } from '../painting/text-painter.ts';
import { RenderBox, type RenderObject, type HitTestEntry } from '../rendering/object.ts';
import { visibleSelectionBounds } from './text-selection-toolbar-anchors.ts';

const layouts = new WeakMap<TextLayout, readonly DomSelectionRun[]>();
const paintOwners = new WeakMap<TextPainter, (range: DomSelectionRange | null) => void>();

export function domSelectionPaintOwner(box: RenderBox, painter: TextPainter) {
  let owner = paintOwners.get(painter);
  if (!owner) {
    owner = (range) => {
      if (painter._setDomPaintedSelection(range) && box.attached && !box.debugDisposed)
        box.markNeedsPaint();
    };
    paintOwners.set(painter, owner);
  }
  return owner;
}
function shape(painter: TextPainter, layout: TextLayout): readonly DomSelectionRun[] | null {
  const { input, lines } = layout;
  // Inline controls keep their source gesture recognizers.
  if (painter.text?.visitChildren((span) => !('recognizer' in span && span.recognizer)) === false)
    return null;
  const cached = layouts.get(layout);
  if (cached) return cached;
  if (!painter.hasGlyphBoundarySupport || input.placeholders?.length || layout.overflow)
    return null;
  const runs: DomSelectionRun[] = [];
  const styles = input.runs ?? [];
  let lineIndex = 0,
    styleIndex = 0;
  const family = painter._paragraphContext.text.fontFamily?.(input.font);
  for (let i = 0; i < input.text.length;) {
    while (lineIndex + 1 < lines.length && i >= lines[lineIndex + 1]!.start) lineIndex++;
    const line = lines[lineIndex];
    if (!line) return null;
    while (styles[styleIndex] && styles[styleIndex]!.end <= i) styleIndex++;
    const source = styles[styleIndex];
    const style = mergeTextRunStyle(
      input.style,
      source && source.start <= i ? source.style : undefined,
    );
    const first = painter.getGlyphInfoAt(i);
    // CanvasKit may omit a hard break from its glyphs. Preserve that UTF-16 unit.
    if (!first && !/[\r\n]/.test(input.text[i]!)) return null;
    const direction = first?.direction ?? input.direction;
    let left = first?.bounds.x ?? line.bounds.x + line.bounds.width;
    let right = left + (first?.bounds.width ?? 0);
    const start = i;
    const clusters = first ? [{ start: i, end: first.end, left, right }] : [];
    i = Math.min(input.text.length, Math.max(i + 1, first?.end ?? i + 1));
    const limit = Math.min(
      lines[lineIndex + 1]?.start ?? input.text.length,
      source ? (start < source.start ? source.start : source.end) : input.text.length,
    );
    while (i < limit) {
      const glyph = painter.getGlyphInfoAt(i);
      if (!glyph || glyph.isEllipsis || glyph.end <= i || glyph.direction !== direction) break;
      clusters.push({
        start: i,
        end: glyph.end,
        left: glyph.bounds.x,
        right: glyph.bounds.x + glyph.bounds.width,
      });
      left = Math.min(left, glyph.bounds.x);
      right = Math.max(right, glyph.bounds.x + glyph.bounds.width);
      i = glyph.end;
    }
    runs.push({
      clusters,
      start,
      end: i,
      left,
      width: right - left,
      baseline: line.baseline,
      height: line.height ?? line.bounds.height,
      direction,
      style: {
        ...style,
        color: style.foreground?.color ?? style.color ?? input.color ?? 0xffeef5ff,
        fontFamilies: [...new Set([...(style.fontFamilies ?? []), ...(family ? [family] : [])])],
        fontSize: (style.fontSize ?? input.fontSize) * (input.textScale ?? 1),
        fontVariations: paragraphFontVariations(style),
      },
    });
  }
  layouts.set(layout, runs);
  return runs;
}
export function domSelectionParagraph(
  id: string,
  box: RenderBox,
  painter: TextPainter,
  viewport: Rect,
  selectionColor: number | null,
  offset = Offset.zero,
): DomSelectionParagraph | null {
  if (!box.attached || !box.hasSize || box.needsLayout || painter._needsLayout) return null;
  const layout = painter._layoutSnapshot(),
    runs = shape(painter, layout);
  if (!runs) return null;
  const visible = visibleSelectionBounds(box, viewport);
  const start = box.globalToLocal(visible.topLeft),
    end = box.globalToLocal(visible.bottomRight);
  return {
    id,
    setDomPaintedSelection: domSelectionPaintOwner(box, painter),
    text: layout.input.text,
    selectionColor,
    runs,
    ...box.size,
    transform: fullTransform(box.getTransformTo(null)),
    offset: new Offset(offset.dx + painter._paintOffset, offset.dy),
    clip: visible.isEmpty ? Rect.zero : Rect.fromLTRB(start.x, start.y, end.x, end.y),
  };
}
export function paragraphHit(box: RenderBox, point: { x: number; y: number }): boolean {
  let root: RenderObject = box;
  while (root.parent) root = root.parent;
  if (!(root instanceof RenderBox) || root.needsLayout || !root.hasSize) return false;
  const hits: HitTestEntry[] = [];
  root.hitTest(root.globalToLocal(point), hits);
  // An interactive ancestor (for example, a button around Text) owns the tap.
  if (
    hits.some(
      (hit) =>
        hit.target instanceof RenderBox &&
        hit.target !== box &&
        (hit.target.semantics?.role === 'button' || hit.target.semantics?.isLink),
    )
  )
    return false;
  return hits.some((entry) => entry.target === box);
}

export function bindSingleDomSelection(
  context: import('./framework.ts').BuildContext,
  options: {
    readonly id: string;
    readonly read: () => {
      box: RenderBox;
      painter: TextPainter;
      selectionColor: number | null;
      offset?: Offset;
    } | null;
    readonly readSelection: () => { anchor: number; focus: number };
    readonly change: (range: { anchor: number; focus: number }) => void;
    readonly focus: () => void;
    readonly hasFocus: () => boolean;
    readonly tap?: () => void;
    readonly ownership: (active: boolean) => void;
  },
) {
  const host = context.services.nativeSelectionContextMenu;
  if (!host?.bindReadOnly) return;
  const binding = host.bindReadOnly(context.services.owner, {
    readParagraphs: () => {
      const source = options.read(),
        { logicalWidth, logicalHeight } = context.services.readMetrics();
      const paragraph =
        source &&
        domSelectionParagraph(
          options.id,
          source.box,
          source.painter,
          Rect.fromLTWH(0, 0, logicalWidth, logicalHeight),
          source.selectionColor,
          source.offset,
        );
      options.ownership(!!paragraph);
      return paragraph ? [paragraph] : null;
    },
    hit: (_, p) => {
      const source = options.read();
      return !!source && paragraphHit(source.box, p);
    },
    focus: options.focus,
    ...(options.tap ? { tap: options.tap } : {}),
    hasFocus: options.hasFocus,
    readSelection: options.readSelection,
    change: (ranges) => {
      const range = ranges.get(options.id);
      if (range) options.change(range);
      else if (options.hasFocus()) {
        const focus = options.readSelection().focus;
        options.change({ anchor: focus, focus });
      }
    },
  });
  const policy = host.observeMenuPolicy?.(() => options.ownership(false));
  return {
    dispose: () => {
      policy?.dispose();
      binding.dispose();
      options.ownership(false);
    },
  };
}
