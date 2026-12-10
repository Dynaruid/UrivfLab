// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Adapted from Flutter rendering/proxy_box.dart at the recorded pin.
import { layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { invariant } from '../../foundation/errors.ts';
import { RenderProxyBox } from './boxes.ts';
import { managedBoxLayout, registerTaffyBox, taffyRule } from './taffy-tree.ts';
import type { RenderBox, RenderObject, TextBaseline, HitTestEntry } from './object.ts';
import type { BoxConstraints } from './constraints.ts';
import type { Size, Offset, TransformMatrix } from '../../ui/geometry.ts';
import type { SemanticsNode, Rect } from '../../ui/types.ts';
import type { PaintingContext } from '../painting/context.ts';
export interface RenderOffstageOptions {
  readonly offstage?: boolean;
  readonly child?: RenderBox<RenderObject>;
}
export class RenderOffstage extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderOffstage';
  static {
    registerTaffyBox(this.prototype, (node) =>
      node.offstage ? { rule: taffyRule({ offstage: true }) } : {},
    );
  }
  private _offstage: boolean;
  constructor({ offstage = true, child }: RenderOffstageOptions = {}) {
    invariant(typeof offstage === 'boolean', 'invalid-offstage', 'offstage must be boolean');
    super();
    this._offstage = offstage;
    if (child) this.insert(child);
  }
  get offstage(): boolean {
    return this._offstage;
  }
  set offstage(value: boolean) {
    this.assertCanMutateLayoutProperty();
    invariant(typeof value === 'boolean', 'invalid-offstage', 'offstage must be boolean');
    if (this._offstage === value) return;
    this._offstage = value;
    this.markNeedsLayoutForSizedByParentChange();
  }
  override get sizedByParent(): boolean {
    return this.offstage;
  }
  override get isDisplayed(): boolean {
    return !this.offstage && super.isDisplayed;
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    const parentComputeMinIntrinsicWidth = super.computeMinIntrinsicWidth.bind(this);
    return layoutSteps(this, function* () {
      return this.offstage ? 0 : yield* readLayout(parentComputeMinIntrinsicWidth(height));
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicWidth = super.computeMaxIntrinsicWidth.bind(this);
    return layoutSteps(this, function* () {
      return this.offstage ? 0 : yield* readLayout(parentComputeMaxIntrinsicWidth(height));
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    const parentComputeMinIntrinsicHeight = super.computeMinIntrinsicHeight.bind(this);
    return layoutSteps(this, function* () {
      return this.offstage ? 0 : yield* readLayout(parentComputeMinIntrinsicHeight(width));
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicHeight = super.computeMaxIntrinsicHeight.bind(this);
    return layoutSteps(this, function* () {
      return this.offstage ? 0 : yield* readLayout(parentComputeMaxIntrinsicHeight(width));
    });
  }
  protected override computeDistanceToActualBaseline(b: TextBaseline): LayoutResult<number | null> {
    const parentComputeDistanceToActualBaseline = super.computeDistanceToActualBaseline.bind(this);
    return layoutSteps(this, function* () {
      return this.offstage ? null : yield* readLayout(parentComputeDistanceToActualBaseline(b));
    });
  }
  protected override computeDryBaseline(
    c: BoxConstraints,
    b: TextBaseline,
  ): LayoutResult<number | null> {
    const parentComputeDryBaseline = super.computeDryBaseline.bind(this);
    return layoutSteps(this, function* () {
      return this.offstage ? null : yield* readLayout(parentComputeDryBaseline(c, b));
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    const parentComputeDryLayout = super.computeDryLayout.bind(this);
    return layoutSteps(this, function* () {
      return this.offstage ? c.smallest : yield* readLayout(parentComputeDryLayout(c));
    });
  }
  protected override performResize(): LayoutResult<void> {
    const parentPerformResize = super.performResize.bind(this);
    return layoutSteps(this, function* () {
      invariant(
        this.offstage,
        'invalid-offstage-resize',
        'Only offstage boxes resize independently',
      );
      yield* readLayout(parentPerformResize());
    });
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    const parentPerformLayout = super.performLayout.bind(this);
    return layoutSteps(this, function* () {
      if (!this.offstage) return yield* readLayout(parentPerformLayout(c));
      const managed = managedBoxLayout(this, c, false, this.requiredLayoutSession);
      if (managed !== undefined) return managed;
      if (this.child) {
        yield* readLayout(this.child.layout(c));
        this.child.layoutOffset = { x: 0, y: 0 };
      }
      return this.size;
    });
  }
  override hitTest(position: Offset, result: HitTestEntry[], toLocal?: TransformMatrix): boolean {
    return !this.offstage && super.hitTest(position, result, toLocal);
  }
  paintsChild(child: RenderBox<RenderObject>): boolean {
    invariant(
      child.parent === this,
      'invalid-offstage-child',
      'Painted child must belong to this Offstage',
    );
    return !this.offstage;
  }
  override paint(context: PaintingContext): void {
    if (!this.offstage) super.paint(context);
  }
  visitChildrenForSemantics(visitor: (child: RenderObject) => void): void {
    if (!this.offstage && this.child) visitor(this.child);
  }
  override collectSemantics(output: SemanticsNode[], matrix?: TransformMatrix, clip?: Rect): void {
    if (!this.offstage) super.collectSemantics(output, matrix, clip);
  }
}
RenderProxyBox._registerGeometryLayoutSemantics(RenderOffstage.prototype);
RenderProxyBox._registerInputGeometryHooks(RenderOffstage.prototype, undefined, false);
