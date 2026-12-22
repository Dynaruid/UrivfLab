// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Adapted from Flutter rendering/error.dart at the recorded pin.
import { RenderBox } from './object.ts';
import { type BoxConstraints, taffyBounds } from './constraints.ts';
import type { PaintingContext } from '../painting/context.ts';
import type { Offset } from '../../ui/geometry.ts';
import type { ErrorSurface } from './layout-failure.ts';
import { EdgeInsets } from '../painting/edge-insets.ts';
import { FlutterError } from '../../foundation/flutter-error.ts';
import type { Rect, ResourceId, TextLayout, TextLayoutService } from '../../ui/types.ts';
import type { ResourceRegistry } from '../../hosting/resources.ts';
export interface ErrorBoxTextStyle {
  readonly color: number;
  readonly fontSize: number;
}
export interface ErrorBoxOptions {
  readonly text?: TextLayoutService;
  readonly resources?: ResourceRegistry;
  readonly font?: ResourceId;
  readonly scale?: number;
}
/** Emergency paragraph rendering uses the low-level text service, never TextPainter or widgets. */
export class RenderErrorBox extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderErrorBox';
  static padding = EdgeInsets.fromLTRB(64, 96, 64, 12);
  static minimumWidth = 200;
  private static color: number | undefined;
  static get backgroundColor(): number {
    return this.color ?? (FlutterError.debugMode ? 0xf0900000 : 0xf0c0c0c0);
  }
  static set backgroundColor(value: number) {
    this.color = value;
  }
  private static style: ErrorBoxTextStyle | undefined;
  static get textStyle(): ErrorBoxTextStyle {
    return (
      this.style ??
      (FlutterError.debugMode
        ? { color: 0xffffff66, fontSize: 14 }
        : { color: 0xff303030, fontSize: 18 })
    );
  }
  static set textStyle(value: ErrorBoxTextStyle) {
    this.style = value;
  }
  static paragraphStyle: { readonly textDirection: 'ltr' | 'rtl'; readonly textAlign: 'left' } = {
    textDirection: 'ltr',
    textAlign: 'left',
  };
  private readonly surface: ErrorSurface;
  constructor(
    readonly message = '',
    options: ErrorBoxOptions = {},
  ) {
    super();
    this.surface = errorSurface(message, options);
  }
  override get sizedByParent(): boolean {
    return true;
  }
  protected override computeMaxIntrinsicWidth(_height: number): number {
    return 100000;
  }
  protected override computeMaxIntrinsicHeight(_width: number): number {
    return 100000;
  }
  protected override computeDryLayout(c: BoxConstraints) {
    return this.requiredLayoutSession.measuredSize({
      bounds: taffyBounds(c),
      natural: { width: 100000, height: 100000 },
    });
  }
  protected override hitTestSelf(_position: Offset): boolean {
    return true;
  }
  override paint(context: PaintingContext): void {
    this.surface.paint(context, { x: 0, y: 0, ...this.size });
  }
  override dispose(): void {
    try {
      super.dispose();
    } finally {
      if (this.debugDisposed) this.surface.dispose();
    }
  }
}
/** The error box as a drawing, for a render object that failed and keeps its place in the tree. */
export function errorSurface(message: string, options: ErrorBoxOptions = {}): ErrorSurface {
  return new ParagraphErrorSurface(message, options);
}
class ParagraphErrorSurface implements ErrorSurface {
  private readonly capturedStyle: ErrorBoxTextStyle = { ...RenderErrorBox.textStyle };
  private readonly capturedDirection = RenderErrorBox.paragraphStyle.textDirection;
  private paragraph: TextLayout | undefined;
  private width: number | undefined;
  constructor(
    private readonly message: string,
    private readonly options: ErrorBoxOptions,
  ) {}
  paint(context: PaintingContext, bounds: Rect): void {
    try {
      context.rect(bounds, RenderErrorBox.backgroundColor);
      const { text, resources, font } = this.options;
      if (!this.message || !text || !resources || !font) return;
      let width = bounds.width,
        left = bounds.x,
        top = bounds.y;
      const padding = RenderErrorBox.padding;
      if (width > padding.left + RenderErrorBox.minimumWidth + padding.right) {
        width -= padding.left + padding.right;
        left += padding.left;
      }
      if (this.width !== width || !this.paragraph || !resources.has(this.paragraph.resource)) {
        const next = text.layout({
          text: this.message,
          width,
          font,
          fontSize: this.capturedStyle.fontSize,
          color: this.capturedStyle.color,
          locale: 'en',
          direction: this.capturedDirection,
          scale: this.options.scale ?? 1,
        });
        const old = this.paragraph;
        this.paragraph = next;
        this.width = width;
        if (old && resources.has(old.resource)) resources.releaseProducer(old.resource);
      }
      if (bounds.height > padding.top + this.paragraph.height + padding.bottom) top += padding.top;
      const clipped = top - bounds.y + this.paragraph.height > bounds.height;
      if (clipped) {
        context.save();
        context.clipRect(bounds);
      }
      context.paragraph(this.paragraph.resource, left, top);
      if (clipped) context.restore();
    } catch {
      /* The original emergency surface deliberately suppresses secondary paint/text failures. */
    }
  }
  dispose(): void {
    const paragraph = this.paragraph;
    this.paragraph = undefined;
    this.width = undefined;
    if (paragraph && this.options.resources?.has(paragraph.resource))
      this.options.resources.releaseProducer(paragraph.resource);
  }
}
