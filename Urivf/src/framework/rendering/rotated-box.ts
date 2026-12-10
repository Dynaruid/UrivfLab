// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Adapted from Flutter rendering/rotated_box.dart at the recorded upstream pin.
import { layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { PublishedLayoutValue } from './layout-context.ts';
import { invariant } from '../../foundation/errors.ts';
import { Matrix4 } from '../../math/matrix4.ts';
import {
  captureTransform,
  identity,
  inversePaintTransform,
  multiply,
  transform,
  fullTransform,
} from '../../ui/geometry.ts';
import type { Size, Offset, TransformMatrix } from '../../ui/geometry.ts';
import { RenderBox } from './object.ts';
import type { RenderObject, TextBaseline, HitTestEntry } from './object.ts';
import { BoxConstraints, taffyBounds } from './constraints.ts';
import type { PaintingContext } from '../painting/context.ts';

export interface RenderRotatedBoxOptions {
  readonly quarterTurns: number;
  readonly child?: RenderBox<RenderObject>;
}
function turns(value: number): number {
  invariant(
    Number.isSafeInteger(value),
    'invalid-quarter-turns',
    'Quarter turns must be a safe integer',
  );
  return value === 0 ? 0 : value;
}
export class RenderRotatedBox extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderRotatedBox';
  private _quarterTurns: number;
  private readonly paintMatrix = new PublishedLayoutValue<TransformMatrix | undefined>(undefined);
  protected override get childCountLimit(): number {
    return 1;
  }
  constructor({ quarterTurns, child }: RenderRotatedBoxOptions) {
    const value = turns(quarterTurns);
    super();
    this._quarterTurns = value;
    if (child) this.insert(child);
  }
  get child(): RenderBox<RenderObject> | undefined {
    return this.children[0];
  }
  set child(value: RenderBox<RenderObject> | undefined) {
    this.assertCanMutateLayoutProperty();
    this.setChildren(value ? [value] : []);
  }
  get quarterTurns(): number {
    return this._quarterTurns;
  }
  set quarterTurns(value: number) {
    this.assertCanMutateLayoutProperty();
    value = turns(value);
    if (this._quarterTurns === value) return;
    this._quarterTurns = value;
    this.markNeedsLayout();
  }
  private rotation(c: BoxConstraints, child: Size | null = null) {
    return this.requiredLayoutSession.rotatedBox({
      turns: this.quarterTurns,
      bounds: taffyBounds(c),
      child,
    });
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? (yield* readLayout(this.rotation(new BoxConstraints()))).vertical
          ? yield* readLayout(this.child.getMinIntrinsicHeight(height))
          : yield* readLayout(this.child.getMinIntrinsicWidth(height))
        : 0;
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? (yield* readLayout(this.rotation(new BoxConstraints()))).vertical
          ? yield* readLayout(this.child.getMaxIntrinsicHeight(height))
          : yield* readLayout(this.child.getMaxIntrinsicWidth(height))
        : 0;
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? (yield* readLayout(this.rotation(new BoxConstraints()))).vertical
          ? yield* readLayout(this.child.getMinIntrinsicWidth(width))
          : yield* readLayout(this.child.getMinIntrinsicHeight(width))
        : 0;
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? (yield* readLayout(this.rotation(new BoxConstraints()))).vertical
          ? yield* readLayout(this.child.getMaxIntrinsicWidth(width))
          : yield* readLayout(this.child.getMaxIntrinsicHeight(width))
        : 0;
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const plan = yield* readLayout(this.rotation(c));
      if (!this.child) return plan.size;
      const b = plan.inner,
        inner = new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
      const size = yield* readLayout(this.child.getDryLayout(inner));
      return (yield* readLayout(this.rotation(c, size))).size;
    });
  }
  protected override computeDryBaseline(_c: BoxConstraints, _b: TextBaseline): never {
    throw new Error('RenderRotatedBox does not support dry baseline calculation');
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const plan = yield* readLayout(this.rotation(c));
      const child = this.child;
      if (!child) {
        this.paintMatrix.value = undefined;
        return plan.size;
      }
      const b = plan.inner,
        inner = new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
      yield* readLayout(child.layout(inner, { parentUsesSize: true }));
      child.layoutOffset = { x: 0, y: 0 };
      const { size, radians } = yield* readLayout(this.rotation(c, child.size));
      const matrix = Matrix4.identity();
      matrix.translateByDouble(size.width / 2, size.height / 2, 0, 1);
      matrix.rotateZ(radians);
      matrix.translateByDouble(-child.size.width / 2, -child.size.height / 2, 0, 1);
      this.paintMatrix.value = captureTransform(matrix.storage);
      return size;
    });
  }
  protected override childTransform(child: RenderObject): TransformMatrix {
    return this.paintMatrix.value
      ? multiply(this.paintMatrix.value, super.childTransform(child))
      : super.childTransform(child);
  }
  applyPaintTransform(child: RenderBox<RenderObject>, matrix: Matrix4): void {
    invariant(
      child.parent === this,
      'invalid-rotated-child',
      'Painted child must belong to this RotatedBox',
    );
    if (this.paintMatrix.value)
      matrix.multiply(Matrix4.fromList(fullTransform(this.paintMatrix.value)));
    matrix.translateByDouble(child.layoutOffset.x, child.layoutOffset.y, 0, 1);
  }
  hitTestChildren(
    position: Offset,
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    if (!this.child || !this.paintMatrix.value) return false;
    const inverse = inversePaintTransform(this.childTransform(this.child));
    return (
      !!inverse &&
      this.child.hitTest(transform(inverse, position), result, multiply(inverse, toLocal))
    );
  }
  private _paintChild(context: PaintingContext): void {
    if (this.child) context.paintChild(this.child, super.childTransform(this.child));
  }
  override paint(context: PaintingContext): void {
    if (!this.child) return;
    invariant(
      this.paintMatrix.value !== undefined,
      'unlaid-rotated-child',
      'Rotated painting requires a completed layout',
    );
    context.save();
    try {
      context.transform(this.paintMatrix.value);
      this._paintChild(context);
    } finally {
      context.restore();
    }
  }
}
