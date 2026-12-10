// SPDX-License-Identifier: BSD-3-Clause
// Reviewed Flutter rendering/list_body.dart; source-pin corrections are recorded in coverage.
import { layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { invariant } from '../../foundation/errors.ts';
import type { Size, Offset } from '../../ui/geometry.ts';
import { BoxConstraints, taffyBounds } from './constraints.ts';
import { RenderBox, ContainerBoxParentData } from './object.ts';
import type { RenderObject, TextBaseline } from './object.ts';
export type ListBodyAxisDirection = 'right' | 'left' | 'up' | 'down';
export interface RenderListBodyOptions {
  readonly children?: readonly RenderBox<RenderObject>[];
  readonly axisDirection?: ListBodyAxisDirection;
}
export class ListBodyParentData extends ContainerBoxParentData<RenderBox<RenderObject>> {}
interface Measurement {
  readonly size: Size;
  readonly inner: BoxConstraints;
  readonly offsets: readonly Offset[];
}
export class RenderListBody extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderListBody';
  private axis: ListBodyAxisDirection;
  constructor(options: RenderListBodyOptions = {}) {
    super();
    this.validateDirection(options.axisDirection ?? 'down');
    this.axis = options.axisDirection ?? 'down';
    if (options.children) this.setChildren(options.children);
  }
  private validateDirection(value: ListBodyAxisDirection): void {
    invariant(
      ['left', 'right', 'up', 'down'].includes(value),
      'invalid-list-direction',
      'Unknown ListBody axisDirection',
    );
  }
  get axisDirection(): ListBodyAxisDirection {
    return this.axis;
  }
  set axisDirection(value: ListBodyAxisDirection) {
    this.assertCanMutateLayoutProperty();
    this.validateDirection(value);
    if (this.axis !== value) {
      this.axis = value;
      this.markNeedsLayout();
    }
  }
  get mainAxis(): 'horizontal' | 'vertical' {
    return this.axis === 'left' || this.axis === 'right' ? 'horizontal' : 'vertical';
  }
  override setupParentData(child: RenderObject): void {
    invariant(child instanceof RenderBox, 'invalid-list-child', 'ListBody requires box children');
    if (!(child.parentData instanceof ListBodyParentData))
      child.parentData = new ListBodyParentData();
  }
  private measure(constraints: BoxConstraints, dry: boolean): LayoutResult<Measurement> {
    return layoutSteps(this, function* () {
      const horizontal = this.mainAxis === 'horizontal';
      invariant(
        horizontal ? !constraints.hasBoundedWidth : !constraints.hasBoundedHeight,
        'bounded-list-main-axis',
        'ListBody requires unlimited space along its main axis',
      );
      invariant(
        horizontal ? constraints.hasBoundedHeight : constraints.hasBoundedWidth,
        'unbounded-list-cross-axis',
        'ListBody requires finite space along its cross axis',
      );
      const request = {
        bounds: taffyBounds(constraints),
        horizontal,
        reverse: this.axis === 'up' || this.axis === 'left',
      };
      const session = this.requiredLayoutSession;
      const plan = yield* readLayout(session.listBody({ ...request, children: [] }));
      const b = plan.inner,
        inner = new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
      const children: Size[] = [];
      for (const child of this.children) {
        if (dry) children.push(yield* readLayout(child.getDryLayout(inner)));
        else {
          yield* readLayout(child.layout(inner, { parentUsesSize: true }));
          children.push(child.size);
        }
      }
      const result = children.length
        ? yield* readLayout(session.listBody({ ...request, children }))
        : plan;
      return { inner, size: result.size, offsets: result.offsets };
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const result = yield* readLayout(this.measure(constraints, false));
      this.children.forEach((child, i) => {
        child.layoutOffset = result.offsets[i]!;
      });
      return result.size;
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.measure(constraints, true))).size;
    });
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const result = yield* readLayout(this.measure(constraints, true));
      for (const [i, child] of this.children.entries()) {
        const value = yield* readLayout(child.getDryBaseline(result.inner, baseline));
        if (value !== null)
          return this.requiredLayoutSession.positionedBaseline([
            { baseline: value, offset: result.offsets[i]!.y },
          ]);
      }
      return null;
    });
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      for (const child of this.children) {
        const value = yield* readLayout(child.getDistanceToActualBaseline(baseline));
        if (value !== null)
          return this.requiredLayoutSession.positionedBaseline([
            { baseline: value, offset: child.layoutOffset.y },
          ]);
      }
      return null;
    });
  }
  private measureIntrinsicExtent(
    dimension: 'width' | 'height',
    min: boolean,
    input: number,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const sum = (dimension === 'width') === (this.mainAxis === 'horizontal');
      const extents: number[] = [];
      for (const child of this.children) {
        const value =
          dimension === 'width'
            ? min
              ? yield* readLayout(child.getMinIntrinsicWidth(input))
              : yield* readLayout(child.getMaxIntrinsicWidth(input))
            : min
              ? yield* readLayout(child.getMinIntrinsicHeight(input))
              : yield* readLayout(child.getMaxIntrinsicHeight(input));
        extents.push(value);
      }
      return this.requiredLayoutSession.listIntrinsic({ sum, extents });
    });
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.measureIntrinsicExtent('width', true, height);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.measureIntrinsicExtent('width', false, height);
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.measureIntrinsicExtent('height', true, width);
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.measureIntrinsicExtent('height', false, width);
  }
}
