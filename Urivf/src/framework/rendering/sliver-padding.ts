// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
import { frameChildren, type FrameSource } from './taffy-scroll-frame.ts';
import type { FrameViewport } from '../../hosting/taffy.generated.ts';
import { RenderSliverGrid } from './sliver-grid.ts';
import { PublishedLayoutValue } from './layout-context.ts';
import {
  scrollPlanConstraints,
  measuredPadding,
  sameFields,
  innerScrollConstraints,
  type InnerScroll,
} from './taffy-scroll.ts';
import { layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import {
  RenderSliver,
  SliverGeometry,
  sliverShape,
  sliverGeometry,
  sliverMetrics,
  SliverPhysicalParentData,
  applyGrowthDirectionToAxisDirection,
} from './sliver.ts';
import type { SliverConstraints, SliverHitTestResult, SliverHitPosition } from './sliver.ts';
import type { RenderObject } from './object.ts';
import { Axis, AxisDirection } from '../painting/basic-types.ts';
import { EdgeInsets, EdgeInsetsGeometry } from '../painting/edge-insets.ts';
import { valueEquals } from '../painting/value-equality.ts';
import { Offset } from '../../ui/offset.ts';
import type { Matrix4 } from '../../math/matrix4.ts';
import type { PaintingContext } from '../painting/context.ts';
import { FoundationBuildMode } from '../../foundation/constants.ts';
import { invariant } from '../../foundation/errors.ts';
import { DiagnosticsProperty } from '../../foundation/diagnostics.ts';
import { EnumProperty } from '../../foundation/diagnostic-properties.ts';
import type { DiagnosticPropertiesBuilder } from '../../foundation/diagnostics.ts';

export abstract class RenderSliverEdgeInsetsPadding extends RenderSliver {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSliverEdgeInsetsPadding';
  abstract get resolvedPadding(): EdgeInsets | null;
  protected get supportsPreparedPadding(): boolean {
    return false;
  }
  protected override get childCountLimit(): number {
    return 1;
  }
  get child(): RenderSliver | null {
    return (this.children[0] as RenderSliver) ?? null;
  }
  set child(value: RenderSliver | null) {
    this.setChildren(value ? [value] : []);
  }
  override insert(child: RenderObject, after?: RenderObject): void {
    invariant(
      child instanceof RenderSliver,
      'invalid-padding-sliver-child',
      'Sliver padding requires a non-box sliver child',
    );
    super.insert(child, after);
  }
  override setChildren(children: readonly RenderObject[]): void {
    invariant(
      children.length <= 1 && children.every((child) => child instanceof RenderSliver),
      'invalid-padding-sliver-child',
      'Sliver padding requires one non-box sliver child',
    );
    super.setChildren(children);
  }
  override setupParentData(child: RenderObject): void {
    if (!(child.parentData instanceof SliverPhysicalParentData))
      child.parentData = new SliverPhysicalParentData();
  }
  private get paddingValue(): EdgeInsets {
    const padding = this.resolvedPadding;
    invariant(
      padding !== null,
      'unresolved-sliver-padding',
      'Sliver padding must be resolved before layout',
    );
    return padding;
  }
  private readonly beforePaint = new PublishedLayoutValue(0);
  get beforePadding(): number {
    const padding = this.paddingValue;
    switch (
      applyGrowthDirectionToAxisDirection(
        this.constraints.axisDirection,
        this.constraints.growthDirection,
      )
    ) {
      case AxisDirection.up:
        return padding.bottom;
      case AxisDirection.right:
        return padding.left;
      case AxisDirection.down:
        return padding.top;
      case AxisDirection.left:
        return padding.right;
      default:
        throw new TypeError('Unknown axis');
    }
  }
  get afterPadding(): number {
    const padding = this.paddingValue;
    switch (
      applyGrowthDirectionToAxisDirection(
        this.constraints.axisDirection,
        this.constraints.growthDirection,
      )
    ) {
      case AxisDirection.up:
        return padding.top;
      case AxisDirection.right:
        return padding.right;
      case AxisDirection.down:
        return padding.bottom;
      case AxisDirection.left:
        return padding.left;
      default:
        throw new TypeError('Unknown axis');
    }
  }
  get mainAxisPadding(): number {
    return this.constraints.axis === Axis.horizontal
      ? this.paddingValue.horizontal
      : this.paddingValue.vertical;
  }
  get crossAxisPadding(): number {
    return this.constraints.axis === Axis.horizontal
      ? this.paddingValue.vertical
      : this.paddingValue.horizontal;
  }
  protected override performLayout(_constraints: SliverConstraints): LayoutResult<void> {
    return layoutSteps(this, function* () {
      const constraints = this.constraints,
        padding = this.paddingValue,
        beforePadding = this.beforePadding,
        mainAxisPadding = this.mainAxisPadding,
        crossAxisPadding = this.crossAxisPadding;
      const paintOffset = (from: number, to: number) =>
          this.calculatePaintOffset(constraints, { from, to }),
        cacheOffset = (from: number, to: number) =>
          this.calculateCacheOffset(constraints, { from, to });
      const child = this.child;
      const view = sliverMetrics(constraints);
      const customPaint = this.calculatePaintOffset !== RenderSliver.prototype.calculatePaintOffset;
      const customCache = this.calculateCacheOffset !== RenderSliver.prototype.calculateCacheOffset;
      const first = child === null ? mainAxisPadding : beforePadding;
      const outer = scrollPlanConstraints.get(constraints);
      const dims = { before: beforePadding, main: mainAxisPadding, cross: crossAxisPadding };
      const std =
        !!outer && child !== null && !customPaint && !customCache && this.supportsPreparedPadding;
      if (std) {
        const prev = measuredPadding.get(this);
        if (prev?.child !== child || !sameFields(prev.insets, dims))
          measuredPadding.set(this, { insets: dims, child });
      } else measuredPadding.delete(this);
      const match =
        std &&
        outer.padded &&
        sameFields(outer.padded.insets, dims) &&
        constraints.axisDirection.index === outer.result.record.direction &&
        constraints.growthDirection.index === outer.result.record.growth &&
        Object.is(constraints.crossAxisExtent, outer.result.record.cross) &&
        Object.is(view.scroll, outer.result.record.scroll) &&
        Object.is(view.cache_origin, outer.result.record.origin) &&
        Object.is(view.cache, outer.result.record.cache) &&
        Object.is(view.paint, outer.result.record.paint) &&
        Object.is(view.overlap, outer.result.record.overlap) &&
        Object.is(view.preceding, outer.result.record.preceding) &&
        Object.is(view.viewport, outer.result.record.viewport) &&
        outer.session === this.requiredLayoutSession
          ? outer.padded.start
          : undefined;
      const context = frameChildren.get(constraints);
      const candidate = context?.grid;
      const frame =
        candidate &&
        child instanceof RenderSliverGrid &&
        this.supportsPreparedPadding &&
        !customPaint &&
        !customCache &&
        sameFields(candidate.source.insets, dims)
          ? candidate
          : undefined;
      const plan =
        frame?.grid.padding ??
        match?.padding ??
        (yield* readLayout(
          this.requiredLayoutSession.paddedSliverPlan({
            view,
            cross_extent: constraints.crossAxisExtent,
            before: beforePadding,
            main: mainAxisPadding,
            cross: crossAxisPadding,
            empty: child === null,
            before_paint: customPaint ? yield* readLayout(paintOffset(0, first)) : null,
            child_paint:
              customPaint && child !== null ? yield* readLayout(paintOffset(0, first)) : null,
            child_cache: customCache ? yield* readLayout(cacheOffset(0, first)) : null,
          }),
        ));
      if (child === null) {
        this.geometry = sliverGeometry(plan.empty!);
        return;
      }
      this.beforePaint.value = plan.before.paint;
      const next = plan.child;
      const innerConstraints = constraints.copyWith({
        scrollOffset: next.scroll,
        cacheOrigin: next.cache_origin,
        overlap: next.overlap,
        remainingPaintExtent: next.paint,
        remainingCacheExtent: next.cache,
        crossAxisExtent: plan.cross,
        precedingScrollExtent: next.preceding,
      });
      const inner: InnerScroll | undefined =
        match && outer ? { outer, insets: dims, view, start: match } : undefined;
      if (frame) {
        frameChildren.set(innerConstraints, { session: frame.session, grid: frame });
      }
      if (inner) innerScrollConstraints.set(innerConstraints, inner);
      try {
        yield* readLayout(child.layout(innerConstraints, { parentUsesSize: true }));
      } finally {
        innerScrollConstraints.delete(innerConstraints);
        if (frame) {
          frameChildren.delete(innerConstraints);
        }
      }
      const childGeometry = child.geometry!;
      if (childGeometry.scrollOffsetCorrection !== null) {
        this.geometry = new SliverGeometry({
          scrollOffsetCorrection: childGeometry.scrollOffsetCorrection,
        });
        return;
      }
      if (frame && sameFields(frame.grid.inner, sliverShape(childGeometry))) {
        this.geometry = sliverGeometry(context!.item!.shape);
        const offset = frame.grid.padding_offset;
        (child.parentData as SliverPhysicalParentData).paintOffset =
          constraints.axis === Axis.horizontal
            ? new Offset(offset, padding.top)
            : new Offset(padding.left, offset);
        return;
      }
      const scrollExtent = childGeometry.scrollExtent;
      const fused = inner?.finish;
      if (fused && outer && sameFields(fused.list.shape, sliverShape(childGeometry))) {
        this.geometry = sliverGeometry(fused.placement.shape);
        (child.parentData as SliverPhysicalParentData).paintOffset =
          constraints.axis === Axis.horizontal
            ? new Offset(fused.offset, padding.top)
            : new Offset(padding.left, fused.offset);
        outer.finished = fused.placement;
        return;
      }
      const from = beforePadding + scrollExtent,
        to = mainAxisPadding + scrollExtent;
      const leading = {
        paint: plan.before.paint,
        cache: customCache ? yield* readLayout(cacheOffset(0, beforePadding)) : plan.before.cache,
      };
      this.geometry = sliverGeometry(
        yield* readLayout(
          this.requiredLayoutSession.paddedSliver({
            view,
            before: beforePadding,
            main: mainAxisPadding,
            leading,
            child: sliverShape(childGeometry),
            custom_cache: customCache ? yield* readLayout(cacheOffset(from, to)) : null,
            custom_paint: customPaint ? yield* readLayout(paintOffset(from, to)) : null,
          }),
        ),
      );
      let calculatedOffset: number;
      switch (
        applyGrowthDirectionToAxisDirection(constraints.axisDirection, constraints.growthDirection)
      ) {
        case AxisDirection.up:
          calculatedOffset = yield* readLayout(
            paintOffset(padding.bottom + scrollExtent, padding.vertical + scrollExtent),
          );
          break;
        case AxisDirection.left:
          calculatedOffset = yield* readLayout(
            paintOffset(padding.right + scrollExtent, padding.horizontal + scrollExtent),
          );
          break;
        case AxisDirection.right:
          calculatedOffset = yield* readLayout(paintOffset(0, padding.left));
          break;
        case AxisDirection.down:
          calculatedOffset = yield* readLayout(paintOffset(0, padding.top));
          break;
        default:
          throw new TypeError('Unknown axis');
      }
      (child.parentData as SliverPhysicalParentData).paintOffset =
        constraints.axis === Axis.horizontal
          ? new Offset(calculatedOffset, padding.top)
          : new Offset(padding.left, calculatedOffset);
    });
  }
  protected override hitTestChildren(
    result: SliverHitTestResult,
    position: SliverHitPosition,
  ): boolean {
    const child = this.child;
    if (child !== null && child.geometry!.hitTestExtent > 0)
      return result.addWithAxisOffset({
        ...position,
        mainAxisOffset: this.childMainAxisPosition(child),
        crossAxisOffset: this.childCrossAxisPosition(child),
        paintOffset: (child.parentData as SliverPhysicalParentData).paintOffset,
        hitTest: (result, position) => child.hitTest(result, position),
      });
    return false;
  }
  protected override childMainAxisPosition(child: RenderSliver): number {
    invariant(
      child === this.child,
      'invalid-padding-sliver-child',
      'Position requires this padding child',
    );
    return this.beforePaint.value;
  }
  protected override childCrossAxisPosition(child: RenderSliver): number {
    invariant(
      child === this.child,
      'invalid-padding-sliver-child',
      'Position requires this padding child',
    );
    return this.constraints.axis === Axis.horizontal
      ? this.paddingValue.top
      : this.paddingValue.left;
  }
  override childScrollOffset(child: RenderObject): number | null {
    invariant(
      child.parent === this,
      'invalid-padding-sliver-child',
      'Offset requires this padding child',
    );
    return this.beforePadding;
  }
  applyPaintTransform(child: RenderObject, transform: Matrix4): void {
    invariant(
      child === this.child,
      'invalid-padding-sliver-child',
      'Transform requires this padding child',
    );
    (child.parentData as SliverPhysicalParentData).applyPaintTransform(transform);
  }
  override paint(context: PaintingContext): void {
    if (this.child?.geometry?.visible) this.paintChild(context, this.child);
  }
}
export class RenderSliverPadding extends RenderSliverEdgeInsetsPadding {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSliverPadding';
  protected override get supportsPreparedPadding(): boolean {
    return Object.getPrototypeOf(this) === RenderSliverPadding.prototype;
  }
  override _scrollFrameSource(view: FrameViewport): FrameSource | undefined {
    const child = this.child;
    if (!this.supportsPreparedPadding || !(child instanceof RenderSliverGrid)) return;
    const grid = child._frameGrid(view);
    if (!grid) return;
    const p = this.resolvedPadding ?? (this.padding instanceof EdgeInsets ? this.padding : null);
    if (!p) return;
    const before = [p.bottom, p.left, p.top, p.right][view.direction]!;
    const insets = {
      before,
      main: view.axis.horizontal ? p.horizontal : p.vertical,
      cross: view.axis.horizontal ? p.vertical : p.horizontal,
    };
    return { content: child, spec: { extent: null, grid: { ...grid, insets } } };
  }
  private _padding: EdgeInsetsGeometry;
  private _textDirection: 'ltr' | 'rtl' | null;
  private _resolvedPadding: EdgeInsets | null = null;
  constructor({
    padding,
    textDirection = null,
    child = null,
  }: {
    readonly padding: EdgeInsetsGeometry;
    readonly textDirection?: 'ltr' | 'rtl' | null;
    readonly child?: RenderSliver | null;
  }) {
    super();
    if (FoundationBuildMode.debug)
      invariant(padding.isNonNegative, 'negative-sliver-padding', 'Padding must be nonnegative');
    this._padding = padding;
    this._textDirection = textDirection;
    this.child = child;
  }
  get resolvedPadding(): EdgeInsets | null {
    return this._resolvedPadding;
  }
  private _resolve(): void {
    if (this._resolvedPadding !== null) return;
    this._resolvedPadding = this.padding.resolve(this.textDirection);
    if (FoundationBuildMode.debug)
      invariant(
        this._resolvedPadding.isNonNegative,
        'negative-sliver-padding',
        'Resolved padding must be nonnegative',
      );
  }
  private _markNeedsResolution(): void {
    this._resolvedPadding = null;
    this.markNeedsLayout();
  }
  get padding(): EdgeInsetsGeometry {
    return this._padding;
  }
  set padding(value: EdgeInsetsGeometry) {
    this.assertCanMutateLayoutProperty();
    if (FoundationBuildMode.debug)
      invariant(value.isNonNegative, 'negative-sliver-padding', 'Padding must be nonnegative');
    if (valueEquals(this._padding, value)) return;
    this._padding = value;
    this._markNeedsResolution();
  }
  get textDirection(): 'ltr' | 'rtl' | null {
    return this._textDirection;
  }
  set textDirection(value: 'ltr' | 'rtl' | null) {
    this.assertCanMutateLayoutProperty();
    if (value === this._textDirection) return;
    this._textDirection = value;
    this._markNeedsResolution();
  }
  protected override performLayout(constraints: SliverConstraints): LayoutResult<void> {
    const parentPerformLayout = super.performLayout.bind(this);
    return layoutSteps(this, function* () {
      this._resolve();
      yield* readLayout(parentPerformLayout(constraints));
    });
  }
  override debugFillProperties(properties: DiagnosticPropertiesBuilder): void {
    super.debugFillProperties(properties);
    properties.add(new DiagnosticsProperty('padding', this.padding));
    properties.add(new EnumProperty('textDirection', this.textDirection, { defaultValue: null }));
  }
}
RenderSliver._registerInputGeometryHooks(RenderSliverEdgeInsetsPadding.prototype, undefined, false);
const numericPaddingGetters = ['left', 'top', 'right', 'bottom'].map(
  (name) => Object.getOwnPropertyDescriptor(EdgeInsets.prototype, name)!.get,
);
RenderSliver._registerInputGeometryHooks(
  RenderSliverPadding.prototype,
  (node) => {
    const padding = Object.getOwnPropertyDescriptor(node, '_resolvedPadding')?.value;
    return (
      padding !== null &&
      padding !== undefined &&
      Object.getPrototypeOf(padding) === EdgeInsets.prototype &&
      ['left', 'top', 'right', 'bottom'].every(
        (name, index) =>
          !Object.hasOwn(padding, name) &&
          Object.getOwnPropertyDescriptor(EdgeInsets.prototype, name)?.get ===
            numericPaddingGetters[index],
      )
    );
  },
  false,
);
