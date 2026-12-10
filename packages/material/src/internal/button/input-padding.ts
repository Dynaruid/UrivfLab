// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/button_style_button.dart and button.dart
// Revision: 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  managedBoxLayout,
  registerTaffyBox,
} from '@urivf/core/internal/framework/rendering/taffy-tree';
import {
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import { SingleChildRenderObjectWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget, BuildContext } from '@urivf/core/framework/widgets/framework';
import { RenderShiftedBox } from '@urivf/core/framework/rendering/shifted-box';
import type { HitTestEntry, TextBaseline } from '@urivf/core/framework/rendering/object';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import type { Size, Offset, TransformMatrix } from '@urivf/core/ui/geometry';
import { contains, identity, multiply } from '@urivf/core/ui/geometry';
type PaddingAxis = 'horizontal' | 'vertical';

export class ButtonInputPadding extends SingleChildRenderObjectWidget {
  constructor(
    readonly minSize: Size,
    child: Widget,
    readonly groupAxis: PaddingAxis | null = null,
  ) {
    super(child);
  }
  createRenderObject(): RenderButtonInputPadding {
    return new RenderButtonInputPadding(this.minSize, this.groupAxis);
  }
  updateRenderObject(_context: BuildContext, render: RenderButtonInputPadding): void {
    render.minSize = this.minSize;
    render.groupAxis = this.groupAxis;
  }
}
export class RenderButtonInputPadding extends RenderShiftedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderButtonInputPadding';
  static {
    registerTaffyBox(this.prototype, (node) => ({
      minimum: { width: node.minSize.width, height: node.minSize.height },
    }));
  }
  constructor(
    private minimum: Size,
    public groupAxis: PaddingAxis | null = null,
  ) {
    super();
  }
  get minSize(): Size {
    return this.minimum;
  }
  set minSize(value: Size) {
    if (value.width === this.minimum.width && value.height === this.minimum.height) return;
    this.assertCanMutateLayoutProperty();
    this.minimum = value;
    this.markNeedsLayout();
  }
  /** @dartParam height double
   * @dartReturn double */
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? yield* readLayout(
            this.requiredLayoutSession.stackIntrinsic([
              yield* readLayout(this.child.getMinIntrinsicWidth(height)),
              this.minimum.width,
            ]),
          )
        : 0;
    });
  }
  /** @dartParam height double
   * @dartReturn double */
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? yield* readLayout(
            this.requiredLayoutSession.stackIntrinsic([
              yield* readLayout(this.child.getMaxIntrinsicWidth(height)),
              this.minimum.width,
            ]),
          )
        : 0;
    });
  }
  /** @dartParam width double
   * @dartReturn double */
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? yield* readLayout(
            this.requiredLayoutSession.stackIntrinsic([
              yield* readLayout(this.child.getMinIntrinsicHeight(width)),
              this.minimum.height,
            ]),
          )
        : 0;
    });
  }
  /** @dartParam width double
   * @dartReturn double */
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? yield* readLayout(
            this.requiredLayoutSession.stackIntrinsic([
              yield* readLayout(this.child.getMaxIntrinsicHeight(width)),
              this.minimum.height,
            ]),
          )
        : 0;
    });
  }
  private placement(constraints: BoxConstraints, child: Size) {
    return this.requiredLayoutSession.buttonPadding({
      bounds: taffyBounds(constraints),
      minimum: this.minimum,
      child,
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    const managed = managedBoxLayout(this, constraints, true, this.requiredLayoutSession);
    if (managed !== undefined) return managed;
    return layoutSteps(this, function* () {
      const size = yield* readLayout(this.child?.getDryLayout(constraints));
      return size
        ? (yield* readLayout(this.placement(constraints, size))).size
        : { width: 0, height: 0 };
    });
  }
  /** @dartReturn double? */
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const child = this.child,
        value = (yield* readLayout(child?.getDryBaseline(constraints, baseline))) ?? null;
      if (!child || value === null) return null;
      const childSize = yield* readLayout(child.getDryLayout(constraints));
      return value + (yield* readLayout(this.placement(constraints, childSize))).offset.y;
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    const managed = managedBoxLayout(this, constraints, false, this.requiredLayoutSession);
    if (managed !== undefined) return managed;
    return layoutSteps(this, function* () {
      const child = this.child;
      if (!child) return { width: 0, height: 0 };
      yield* readLayout(child.layout(constraints, { parentUsesSize: true }));
      const result = yield* readLayout(this.placement(constraints, child.size));
      child.layoutOffset = result.offset;
      return result.size;
    });
  }
  protected fallbackHitPoint(_position: Offset, size: Size): Offset {
    return { x: size.width / 2, y: size.height / 2 };
  }
  override hitTest(
    position: Offset,
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    if (!contains({ x: 0, y: 0, ...this.size }, position)) return false;
    if (this.groupAxis === null && super.hitTest(position, result, toLocal)) return true;
    const child = this.child;
    if (!child) return false;
    const point =
      this.groupAxis === 'horizontal'
        ? { x: position.x - child.layoutOffset.x, y: child.size.height / 2 }
        : this.groupAxis === 'vertical'
          ? { x: child.size.width / 2, y: position.y - child.layoutOffset.y }
          : this.fallbackHitPoint(position, child.size);
    return child.hitTest(point, result, multiply([0, 0, 0, 0, point.x, point.y], toLocal));
  }
}
RenderShiftedBox._registerGeometryLayoutSemantics(RenderButtonInputPadding.prototype);
