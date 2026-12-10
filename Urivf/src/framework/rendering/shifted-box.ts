// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Adapted from Flutter rendering/shifted_box.dart at the recorded upstream pin.
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { invariant } from '../../foundation/errors.ts';
import {
  contains,
  identity,
  inversePaintTransform,
  multiply,
  transform,
} from '../../ui/geometry.ts';
import type { Offset, TransformMatrix, Size } from '../../ui/geometry.ts';
import { Offset as OffsetValue } from '../../ui/offset.ts';
import { Alignment, AlignmentGeometry } from '../painting/alignment.ts';
import { RenderBox } from './object.ts';
import type { RenderObject, HitTestEntry, TextBaseline } from './object.ts';
import type { BoxConstraints } from './constraints.ts';
import type { PaintingContext } from '../painting/context.ts';

/** A single child with an offset assigned by a subclass's layout algorithm. */
export abstract class RenderShiftedBox extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderShiftedBox';
  protected override get childCountLimit(): number {
    return 1;
  }
  constructor(child?: RenderBox<RenderObject>) {
    super();
    if (child) this.insert(child);
  }
  get child(): RenderBox<RenderObject> | undefined {
    return this.children[0];
  }
  set child(value: RenderBox<RenderObject> | undefined) {
    this.assertCanMutateLayoutProperty();
    this.setChildren(value ? [value] : []);
  }
  protected abstract override performLayout(constraints: BoxConstraints): LayoutResult<Size>;
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return afterLayout(this.child?.getMinIntrinsicWidth(height), (value) => value ?? 0);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return afterLayout(this.child?.getMaxIntrinsicWidth(height), (value) => value ?? 0);
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return afterLayout(this.child?.getMinIntrinsicHeight(width), (value) => value ?? 0);
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return afterLayout(this.child?.getMaxIntrinsicHeight(width), (value) => value ?? 0);
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const child = this.child,
        value = (yield* readLayout(child?.getDistanceToActualBaseline(baseline))) ?? null;
      return value === null || !child
        ? null
        : this.requiredLayoutSession.positionedBaseline([
            { baseline: value, offset: child.layoutOffset.y },
          ]);
    });
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return afterLayout(this.child?.getDryBaseline(constraints, baseline), (value) => value ?? null);
  }
  override paint(context: PaintingContext): void {
    const child = this.child;
    if (child) this.paintChild(context, child);
  }
  override hitTest(
    position: Offset,
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    if (!this.hasSize && this.owner?.taffy?.target === 'native') return false;
    invariant(this.hasSize, 'missing-hit-test-size', 'Hit testing requires a laid-out size');
    if (!contains({ x: 0, y: 0, ...this.size }, position)) return false;
    let hit = this.hitTestChildren(position, result, toLocal);
    if (this.onPointer || this.semantics) {
      result.push({ target: this, transform: toLocal });
      hit = true;
    }
    return hit;
  }
  hitTestChildren(
    position: Offset,
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    const child = this.child;
    if (!child) return false;
    const matrix = inversePaintTransform(this.childTransform(child));
    return (
      !!matrix && child.hitTest(transform(matrix, position), result, multiply(matrix, toLocal))
    );
  }
}
RenderBox._registerInputGeometryHooks(RenderShiftedBox.prototype, undefined, false);

export interface RenderAligningShiftedBoxOptions {
  readonly alignment?: AlignmentGeometry;
  readonly textDirection?: 'ltr' | 'rtl' | null;
  readonly child?: RenderBox<RenderObject>;
}
/** Keeps direction-sensitive alignment unresolved until layout or measurement needs it. */
export abstract class RenderAligningShiftedBox extends RenderShiftedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderAligningShiftedBox';
  private _alignment: AlignmentGeometry;
  private _textDirection: 'ltr' | 'rtl' | null;
  private _resolvedAlignment: Alignment | undefined;
  constructor(options: RenderAligningShiftedBoxOptions = {}) {
    super(options.child);
    this._alignment = options.alignment ?? Alignment.center;
    invariant(
      this._alignment instanceof AlignmentGeometry,
      'invalid-alignment',
      'AlignmentGeometry is required',
    );
    this._textDirection = options.textDirection ?? null;
    invariant(
      this._textDirection === null ||
        this._textDirection === 'ltr' ||
        this._textDirection === 'rtl',
      'invalid-text-direction',
      'Unknown text direction',
    );
  }
  protected get resolvedAlignment(): Alignment {
    return (this._resolvedAlignment ??= this.alignment.resolve(this.textDirection));
  }
  private _markNeedResolution(): void {
    this._resolvedAlignment = undefined;
    this.markNeedsLayout();
  }
  get alignment(): AlignmentGeometry {
    return this._alignment;
  }
  set alignment(value: AlignmentGeometry) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value instanceof AlignmentGeometry,
      'invalid-alignment',
      'AlignmentGeometry is required',
    );
    if (this._alignment.equals(value)) return;
    this._alignment = value;
    this._markNeedResolution();
  }
  get textDirection(): 'ltr' | 'rtl' | null {
    return this._textDirection;
  }
  set textDirection(value: 'ltr' | 'rtl' | null) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === null || value === 'ltr' || value === 'rtl',
      'invalid-text-direction',
      'Unknown text direction',
    );
    if (this._textDirection === value) return;
    this._textDirection = value;
    this._markNeedResolution();
  }
  protected alignedOffset(size: Size, child: Size): LayoutResult<OffsetValue> {
    const a = this.resolvedAlignment;
    if (a.alongOffset !== Alignment.prototype.alongOffset)
      return a.alongOffset(new OffsetValue(size.width - child.width, size.height - child.height));
    return afterLayout(
      this.requiredLayoutSession.alignedOffset({ parent: size, child, x: a.x, y: a.y }),
      (offset) => new OffsetValue(offset.x, offset.y),
    );
  }
  protected alignChild(): LayoutResult<void> {
    const child = this.child;
    invariant(
      child && child.hasSize && !child.needsLayout && this.hasSize,
      'unlaid-aligned-child',
      'alignChild requires current child and parent sizes',
    );
    return afterLayout(this.alignedOffset(this.size, child.size), (offset) => {
      child.layoutOffset = offset;
    });
  }
}
