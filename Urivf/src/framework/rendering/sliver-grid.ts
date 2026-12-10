// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
import { frameChildren, type GridFrame } from './taffy-scroll-frame.ts';
import { sameFields } from './taffy-scroll.ts';
import type { FrameViewport, GridPolicy } from '../../hosting/taffy.generated.ts';
import { PublishedLayoutValue } from './layout-context.ts';
import type { TaffySession } from '../../hosting/taffy.ts';
import type { GridPage, TileMetrics } from '../../hosting/taffy.generated.ts';
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import {
  RenderSliverMultiBoxAdaptor,
  SliverMultiBoxAdaptorParentData,
} from './sliver-multi-box-adaptor.ts';
import type { RenderSliverBoxChildManager } from './sliver-multi-box-adaptor.ts';
import { SliverConstraints, SliverGeometry } from './sliver.ts';
import type { BoxConstraints } from './constraints.ts';
import type { RenderObject, RenderBox } from './object.ts';
import { axisDirectionIsReversed } from '../painting/basic-types.ts';
import { FoundationBuildMode } from '../../foundation/constants.ts';
import { invariant } from '../../foundation/errors.ts';
import { diagnosticDoubleString } from '../../foundation/debug.ts';
import { protect } from '../../ui/value-math.ts';

export interface SliverGridGeometryOptions {
  readonly scrollOffset: number;
  readonly crossAxisOffset: number;
  readonly mainAxisExtent: number;
  readonly crossAxisExtent: number;
}
export class SliverGridGeometry implements SliverGridGeometryOptions {
  readonly scrollOffset: number;
  readonly crossAxisOffset: number;
  readonly mainAxisExtent: number;
  readonly crossAxisExtent: number;
  constructor({
    scrollOffset,
    crossAxisOffset,
    mainAxisExtent,
    crossAxisExtent,
  }: SliverGridGeometryOptions) {
    this.scrollOffset = scrollOffset;
    this.crossAxisOffset = crossAxisOffset;
    this.mainAxisExtent = mainAxisExtent;
    this.crossAxisExtent = crossAxisExtent;
    protect(this, ['scrollOffset', 'crossAxisOffset', 'mainAxisExtent', 'crossAxisExtent']);
  }
  get trailingScrollOffset(): number {
    return this.scrollOffset + this.mainAxisExtent;
  }
  getBoxConstraints(constraints: SliverConstraints): BoxConstraints {
    return constraints.asBoxConstraints({
      minExtent: this.mainAxisExtent,
      maxExtent: this.mainAxisExtent,
      crossAxisExtent: this.crossAxisExtent,
    });
  }
  toString(): string {
    return `SliverGridGeometry(scrollOffset: ${diagnosticDoubleString(this.scrollOffset)}, crossAxisOffset: ${diagnosticDoubleString(this.crossAxisOffset)}, mainAxisExtent: ${diagnosticDoubleString(this.mainAxisExtent)}, crossAxisExtent: ${diagnosticDoubleString(this.crossAxisExtent)})`;
  }
}
export abstract class SliverGridLayout {
  abstract getMinChildIndexForScrollOffset(scrollOffset: number): LayoutResult<number>;
  abstract getMaxChildIndexForScrollOffset(scrollOffset: number): LayoutResult<number>;
  abstract getGeometryForChildIndex(index: number): LayoutResult<SliverGridGeometry>;
  abstract computeMaxScrollOffset(childCount: number): LayoutResult<number>;
}
export interface SliverGridRegularTileLayoutOptions {
  readonly crossAxisCount: number;
  readonly mainAxisStride: number;
  readonly crossAxisStride: number;
  readonly childMainAxisExtent: number;
  readonly childCrossAxisExtent: number;
  readonly reverseCrossAxis: boolean;
}
export class SliverGridRegularTileLayout
  extends SliverGridLayout
  implements SliverGridRegularTileLayoutOptions
{
  readonly crossAxisCount: number;
  readonly mainAxisStride: number;
  readonly crossAxisStride: number;
  readonly childMainAxisExtent: number;
  readonly childCrossAxisExtent: number;
  readonly reverseCrossAxis: boolean;
  private readonly tile: TileMetrics;
  private page?: GridPage;
  constructor(
    {
      crossAxisCount,
      mainAxisStride,
      crossAxisStride,
      childMainAxisExtent,
      childCrossAxisExtent,
      reverseCrossAxis,
    }: SliverGridRegularTileLayoutOptions,
    private readonly session: TaffySession,
    private readonly frame?: GridFrame,
  ) {
    super();
    invariant(
      Number.isSafeInteger(crossAxisCount) && crossAxisCount > 0,
      'invalid-grid-cross-count',
      'Grid cross-axis count must be a positive safe integer',
    );
    if (FoundationBuildMode.debug)
      invariant(
        mainAxisStride >= 0 &&
          crossAxisStride >= 0 &&
          childMainAxisExtent >= 0 &&
          childCrossAxisExtent >= 0,
        'invalid-grid-layout-extents',
        'Grid strides and child extents must be nonnegative',
      );
    this.crossAxisCount = crossAxisCount;
    this.mainAxisStride = mainAxisStride;
    this.crossAxisStride = crossAxisStride;
    this.childMainAxisExtent = childMainAxisExtent;
    this.childCrossAxisExtent = childCrossAxisExtent;
    this.reverseCrossAxis = reverseCrossAxis;
    this.tile = {
      count: crossAxisCount,
      main_stride: mainAxisStride,
      cross_stride: crossAxisStride,
      main: childMainAxisExtent,
      cross: childCrossAxisExtent,
      reverse: reverseCrossAxis,
    };
    protect(this, [
      'crossAxisCount',
      'mainAxisStride',
      'crossAxisStride',
      'childMainAxisExtent',
      'childCrossAxisExtent',
      'reverseCrossAxis',
    ]);
  }
  /** Request a bounded page without invoking or materializing child elements. */
  prepare(from: number, end: number | null): LayoutResult<GridPage> {
    if (this.frame) {
      const inner = this.frame.grid.padding.child,
        start = inner.scroll + inner.cache_origin;
      if (from === start && end === start + inner.cache) return (this.page = this.frame.grid.page);
    }
    return afterLayout(
      this.session.gridPage({
        tile: this.tile,
        from,
        end,
        child_count: null,
        page_start: null,
        page_length: 128,
      }),
      (page) => (this.page = page),
    );
  }
  getMinChildIndexForScrollOffset(scrollOffset: number): LayoutResult<number> {
    return afterLayout(
      this.session.gridPage({
        tile: this.tile,
        from: scrollOffset,
        end: null,
        child_count: null,
        page_start: null,
        page_length: 0,
      }),
      (page) => page.first,
    );
  }
  getMaxChildIndexForScrollOffset(scrollOffset: number): LayoutResult<number> {
    return afterLayout(
      this.session.gridPage({
        tile: this.tile,
        from: 0,
        end: scrollOffset,
        child_count: null,
        page_start: null,
        page_length: 0,
      }),
      (page) => page.last!,
    );
  }
  _matchesChildPlacement(index: number, data: SliverGridParentData): boolean {
    const page = this.page,
      offset = page?.offsets[index - page.page_start];
    return !!offset && data.layoutOffset === offset.y && data.crossAxisOffset === offset.x;
  }
  getGeometryForChildIndex(index: number): LayoutResult<SliverGridGeometry> {
    const geometry = (page: GridPage) => {
      const offset = page.offsets[index - page.page_start]!;
      return new SliverGridGeometry({
        scrollOffset: offset.y,
        crossAxisOffset: offset.x,
        mainAxisExtent: this.childMainAxisExtent,
        crossAxisExtent: this.childCrossAxisExtent,
      });
    };
    if (this.page?.offsets[index - this.page.page_start]) return geometry(this.page);
    return afterLayout(
      this.session.gridPage({
        tile: this.tile,
        from: 0,
        end: null,
        child_count: null,
        page_start: Math.floor(index / 128) * 128,
        page_length: 128,
      }),
      (page) => geometry((this.page = page)),
    );
  }
  computeMaxScrollOffset(childCount: number): LayoutResult<number> {
    if (this.frame?.source.children === childCount) return this.frame.grid.page.total;
    return afterLayout(
      this.session.gridPage({
        tile: this.tile,
        from: 0,
        end: null,
        child_count: childCount,
        page_start: null,
        page_length: 0,
      }),
      (page) => page.total,
    );
  }
}
const regularTileGeometry = SliverGridRegularTileLayout.prototype.getGeometryForChildIndex;
export abstract class SliverGridDelegate {
  abstract getLayout(
    constraints: SliverConstraints,
    session: TaffySession,
  ): LayoutResult<SliverGridLayout>;
  abstract shouldRelayout(oldDelegate: SliverGridDelegate): boolean;
}
function regularLayout(
  session: TaffySession,
  constraints: SliverConstraints,
  policy: SliverGridDelegateWithFixedCrossAxisCount | SliverGridDelegateWithMaxCrossAxisExtent,
): LayoutResult<SliverGridLayout> {
  const inputs: GridPolicy = {
    cross_extent: constraints.crossAxisExtent,
    fixed_count: 'crossAxisCount' in policy ? policy.crossAxisCount : null,
    maximum: 'maxCrossAxisExtent' in policy ? policy.maxCrossAxisExtent : null,
    main_spacing: policy.mainAxisSpacing,
    cross_spacing: policy.crossAxisSpacing,
    ratio: policy.childAspectRatio,
    main_extent: policy.mainAxisExtent,
    reverse: axisDirectionIsReversed(constraints.crossAxisDirection),
  };
  const candidate = frameChildren.get(constraints)?.grid;
  const frame =
    candidate?.session === session &&
    sameFields({ ...candidate.source.policy, cross_extent: candidate.grid.padding.cross }, inputs)
      ? candidate
      : undefined;
  return afterLayout(
    frame?.grid.tile ?? session.gridMetrics(inputs),
    (t) =>
      new SliverGridRegularTileLayout(
        {
          crossAxisCount: t.count,
          mainAxisStride: t.main_stride,
          crossAxisStride: t.cross_stride,
          childMainAxisExtent: t.main,
          childCrossAxisExtent: t.cross,
          reverseCrossAxis: t.reverse,
        },
        session,
        frame,
      ),
  );
}
export interface SliverGridDelegateOptions {
  readonly mainAxisSpacing?: number;
  readonly crossAxisSpacing?: number;
  readonly childAspectRatio?: number;
  readonly mainAxisExtent?: number | null;
}
export class SliverGridDelegateWithFixedCrossAxisCount extends SliverGridDelegate {
  readonly crossAxisCount: number;
  readonly mainAxisSpacing: number;
  readonly crossAxisSpacing: number;
  readonly childAspectRatio: number;
  readonly mainAxisExtent: number | null;
  constructor({
    crossAxisCount,
    mainAxisSpacing = 0,
    crossAxisSpacing = 0,
    childAspectRatio = 1,
    mainAxisExtent = null,
  }: SliverGridDelegateOptions & { readonly crossAxisCount: number }) {
    super();
    invariant(
      Number.isSafeInteger(crossAxisCount) && crossAxisCount > 0,
      'invalid-grid-cross-count',
      'Grid cross-axis count must be a positive safe integer',
    );
    if (FoundationBuildMode.debug)
      invariant(
        mainAxisSpacing >= 0 &&
          crossAxisSpacing >= 0 &&
          childAspectRatio > 0 &&
          (mainAxisExtent === null || mainAxisExtent >= 0),
        'invalid-grid-delegate',
        'Grid spacing/extent must be nonnegative and aspect ratio positive',
      );
    this.crossAxisCount = crossAxisCount;
    this.mainAxisSpacing = mainAxisSpacing;
    this.crossAxisSpacing = crossAxisSpacing;
    this.childAspectRatio = childAspectRatio;
    this.mainAxisExtent = mainAxisExtent;
    protect(this, [
      'crossAxisCount',
      'mainAxisSpacing',
      'crossAxisSpacing',
      'childAspectRatio',
      'mainAxisExtent',
    ]);
  }
  getLayout(constraints: SliverConstraints, session: TaffySession): LayoutResult<SliverGridLayout> {
    if (FoundationBuildMode.debug)
      invariant(
        this.crossAxisCount > 0 &&
          this.mainAxisSpacing >= 0 &&
          this.crossAxisSpacing >= 0 &&
          this.childAspectRatio > 0,
        'invalid-grid-delegate',
        'Invalid fixed-count grid delegate',
      );
    return regularLayout(session, constraints, this);
  }
  shouldRelayout(oldDelegate: SliverGridDelegate): boolean {
    invariant(
      oldDelegate instanceof SliverGridDelegateWithFixedCrossAxisCount,
      'invalid-covariant-grid-delegate',
      'Fixed-count relayout requires the same delegate type',
    );
    return (
      oldDelegate.crossAxisCount !== this.crossAxisCount ||
      oldDelegate.mainAxisSpacing !== this.mainAxisSpacing ||
      oldDelegate.crossAxisSpacing !== this.crossAxisSpacing ||
      oldDelegate.childAspectRatio !== this.childAspectRatio ||
      oldDelegate.mainAxisExtent !== this.mainAxisExtent
    );
  }
}
export class SliverGridDelegateWithMaxCrossAxisExtent extends SliverGridDelegate {
  readonly maxCrossAxisExtent: number;
  readonly mainAxisSpacing: number;
  readonly crossAxisSpacing: number;
  readonly childAspectRatio: number;
  readonly mainAxisExtent: number | null;
  constructor({
    maxCrossAxisExtent,
    mainAxisSpacing = 0,
    crossAxisSpacing = 0,
    childAspectRatio = 1,
    mainAxisExtent = null,
  }: SliverGridDelegateOptions & { readonly maxCrossAxisExtent: number }) {
    super();
    if (FoundationBuildMode.debug)
      invariant(
        maxCrossAxisExtent > 0 &&
          mainAxisSpacing >= 0 &&
          crossAxisSpacing >= 0 &&
          childAspectRatio > 0 &&
          (mainAxisExtent === null || mainAxisExtent >= 0),
        'invalid-grid-delegate',
        'Grid maximum extent/aspect ratio must be positive and spacing/extent nonnegative',
      );
    this.maxCrossAxisExtent = maxCrossAxisExtent;
    this.mainAxisSpacing = mainAxisSpacing;
    this.crossAxisSpacing = crossAxisSpacing;
    this.childAspectRatio = childAspectRatio;
    this.mainAxisExtent = mainAxisExtent;
    protect(this, [
      'maxCrossAxisExtent',
      'mainAxisSpacing',
      'crossAxisSpacing',
      'childAspectRatio',
      'mainAxisExtent',
    ]);
  }
  getLayout(constraints: SliverConstraints, session: TaffySession): LayoutResult<SliverGridLayout> {
    if (FoundationBuildMode.debug)
      invariant(
        constraints.crossAxisExtent > 0 &&
          this.maxCrossAxisExtent > 0 &&
          this.mainAxisSpacing >= 0 &&
          this.crossAxisSpacing >= 0 &&
          this.childAspectRatio > 0,
        'invalid-grid-delegate',
        'Invalid max-extent grid delegate',
      );
    return regularLayout(session, constraints, this);
  }
  shouldRelayout(oldDelegate: SliverGridDelegate): boolean {
    invariant(
      oldDelegate instanceof SliverGridDelegateWithMaxCrossAxisExtent,
      'invalid-covariant-grid-delegate',
      'Max-extent relayout requires the same delegate type',
    );
    return (
      oldDelegate.maxCrossAxisExtent !== this.maxCrossAxisExtent ||
      oldDelegate.mainAxisSpacing !== this.mainAxisSpacing ||
      oldDelegate.crossAxisSpacing !== this.crossAxisSpacing ||
      oldDelegate.childAspectRatio !== this.childAspectRatio ||
      oldDelegate.mainAxisExtent !== this.mainAxisExtent
    );
  }
}
export class SliverGridParentData extends SliverMultiBoxAdaptorParentData {
  private readonly publishedCrossAxisOffset = new PublishedLayoutValue<number | null>(null);
  get crossAxisOffset(): number | null {
    return this.publishedCrossAxisOffset.value;
  }
  set crossAxisOffset(value: number | null) {
    this.publishedCrossAxisOffset.value = value;
  }
  override toString(): string {
    return `crossAxisOffset=${this.crossAxisOffset === null ? 'null' : diagnosticDoubleString(this.crossAxisOffset)}; ${super.toString()}`;
  }
}
export class RenderSliverGrid extends RenderSliverMultiBoxAdaptor {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSliverGrid';
  _frameGrid(view: FrameViewport) {
    const d = this.gridDelegate;
    if (
      this.constructor !== RenderSliverGrid ||
      !(d instanceof SliverGridDelegateWithFixedCrossAxisCount) ||
      d.constructor !== SliverGridDelegateWithFixedCrossAxisCount ||
      d.getLayout !== SliverGridDelegateWithFixedCrossAxisCount.prototype.getLayout
    )
      return;
    const count = this.childManager._frameGridCount?.();
    if (count == null || !Number.isSafeInteger(count) || count < 0 || count > 0xffffffff) return;
    return {
      children: count,
      policy: {
        fixed_count: d.crossAxisCount,
        maximum: null,
        main_spacing: d.mainAxisSpacing,
        cross_spacing: d.crossAxisSpacing,
        ratio: d.childAspectRatio,
        main_extent: d.mainAxisExtent,
        cross_extent: 0,
        reverse: view.cross_direction === 0 || view.cross_direction === 3,
      },
    };
  }
  private _gridDelegate: SliverGridDelegate;
  private childPlacement:
    | {
        constraints: SliverConstraints;
        layout: SliverGridRegularTileLayout;
        box: BoxConstraints;
        revision: number;
      }
    | undefined;
  constructor({
    childManager,
    gridDelegate,
  }: {
    readonly childManager: RenderSliverBoxChildManager;
    readonly gridDelegate: SliverGridDelegate;
  }) {
    super({ childManager });
    this._gridDelegate = gridDelegate;
  }
  override setupParentData(child: RenderObject): void {
    if (!(child.parentData instanceof SliverGridParentData))
      child.parentData = new SliverGridParentData();
  }
  get gridDelegate(): SliverGridDelegate {
    return this._gridDelegate;
  }
  set gridDelegate(value: SliverGridDelegate) {
    this.assertCanMutateLayoutProperty();
    if (this._gridDelegate === value) return;
    if (
      value.constructor !== this._gridDelegate.constructor ||
      value.shouldRelayout(this._gridDelegate)
    )
      this.markNeedsLayout();
    this._gridDelegate = value;
  }
  override childCrossAxisPosition(child: RenderBox): number {
    const offset = (child.parentData as SliverGridParentData).crossAxisOffset;
    invariant(
      offset !== null,
      'missing-grid-cross-offset',
      'Grid child must have a cross-axis offset',
    );
    return offset;
  }
  protected override performLayout(_constraints: SliverConstraints): LayoutResult<void> {
    return layoutSteps(this, function* () {
      const constraints = this.constraints;
      const previous = this.childPlacement;
      this.childPlacement = undefined;
      this.childManager.didStartLayout();
      this.childManager.setDidUnderflow(false);
      const scrollOffset = constraints.scrollOffset + constraints.cacheOrigin,
        remainingExtent = constraints.remainingCacheExtent,
        targetEndScrollOffset = scrollOffset + remainingExtent;
      invariant(
        scrollOffset >= 0 && remainingExtent >= 0,
        'invalid-grid-cache-range',
        'Grid cache offset and extent must be nonnegative',
      );
      const session = this.layoutSession;
      invariant(session, 'missing-taffy-session', 'Grid requires a Taffy layout session');
      const layout = yield* readLayout(this.gridDelegate.getLayout(constraints, session));
      const finiteEnd = Number.isFinite(targetEndScrollOffset);
      const page =
        layout instanceof SliverGridRegularTileLayout &&
        layout.constructor === SliverGridRegularTileLayout &&
        layout.getMinChildIndexForScrollOffset ===
          SliverGridRegularTileLayout.prototype.getMinChildIndexForScrollOffset &&
        layout.getMaxChildIndexForScrollOffset ===
          SliverGridRegularTileLayout.prototype.getMaxChildIndexForScrollOffset
          ? yield* readLayout(
              layout.prepare(scrollOffset, finiteEnd ? targetEndScrollOffset : null),
            )
          : undefined;
      const firstIndex = page
        ? page.first
        : yield* readLayout(layout.getMinChildIndexForScrollOffset(scrollOffset));
      const targetLastIndex = page
        ? page.last
        : finiteEnd
          ? yield* readLayout(layout.getMaxChildIndexForScrollOffset(targetEndScrollOffset))
          : null;
      if (this.firstChild !== null)
        this.collectGarbage(
          this.calculateLeadingGarbage({ firstIndex }),
          targetLastIndex === null
            ? 0
            : this.calculateTrailingGarbage({ lastIndex: targetLastIndex }),
        );
      else this.collectGarbage(0, 0);
      // Always ask the delegate. Its result can depend on inherited data even
      // when the screen and delegate instance have not changed.
      const regular =
        this.constructor === RenderSliverGrid &&
        constraints.constructor === SliverConstraints &&
        layout instanceof SliverGridRegularTileLayout &&
        layout.constructor === SliverGridRegularTileLayout &&
        layout.getGeometryForChildIndex === regularTileGeometry &&
        Number.isFinite(layout.mainAxisStride) &&
        layout.mainAxisStride >= 0;
      const oldLayout = previous?.layout;
      const samePlacement =
        regular &&
        previous &&
        oldLayout &&
        this.sameChildLayoutEnvironment(previous.constraints, constraints) &&
        layout.crossAxisCount === oldLayout.crossAxisCount &&
        layout.mainAxisStride === oldLayout.mainAxisStride &&
        layout.crossAxisStride === oldLayout.crossAxisStride &&
        layout.childMainAxisExtent === oldLayout.childMainAxisExtent &&
        layout.childCrossAxisExtent === oldLayout.childCrossAxisExtent &&
        layout.reverseCrossAxis === oldLayout.reverseCrossAxis;
      // The trailing probe still runs in the normal insertion loop. Reuse the
      // real children before it when the registered delegate has a finite count.
      const known = frameChildren.get(constraints)?.grid?.source.children;
      const liveLast =
        targetLastIndex !== null && known !== undefined
          ? Math.min(known - 1, targetLastIndex)
          : targetLastIndex;
      const reuse =
        samePlacement &&
        this.firstChild !== null &&
        this.canReuseChildRange(
          firstIndex,
          liveLast,
          previous.revision,
          previous.box,
          (data, index) =>
            data instanceof SliverGridParentData && layout._matchesChildPlacement(index, data),
        );
      const firstGeometry = yield* readLayout(layout.getGeometryForChildIndex(firstIndex));
      if (
        this.firstChild === null &&
        !this.addInitialChild({ index: firstIndex, layoutOffset: firstGeometry.scrollOffset })
      ) {
        const max = yield* readLayout(layout.computeMaxScrollOffset(this.childManager.childCount));
        this.geometry = new SliverGeometry({ scrollExtent: max, maxPaintExtent: max });
        this.childManager.didFinishLayout();
        return;
      }
      const sharedConstraints = regular
        ? samePlacement
          ? previous.box
          : firstGeometry.getBoxConstraints(constraints)
        : undefined;
      if (sharedConstraints && !samePlacement) Object.freeze(sharedConstraints);
      const leadingScrollOffset = firstGeometry.scrollOffset;
      let trailingScrollOffset = reuse
          ? this.childScrollOffset(this.lastChild!)! + layout.childMainAxisExtent
          : firstGeometry.trailingScrollOffset,
        trailingChildWithLayout: RenderBox | null = reuse ? this.lastChild : null,
        reachedEnd = false;
      for (let index = this.indexOf(this.firstChild!) - 1; index >= firstIndex; --index) {
        const geometry = yield* readLayout(layout.getGeometryForChildIndex(index)),
          child = yield* readLayout(
            this.insertAndLayoutLeadingChild(
              sharedConstraints ?? geometry.getBoxConstraints(constraints),
            ),
          );
        invariant(
          child !== null,
          'missing-grid-leading-child',
          'Grid layout requires the preceding child',
        );
        const data = child.parentData as SliverGridParentData;
        data.layoutOffset = geometry.scrollOffset;
        data.crossAxisOffset = geometry.crossAxisOffset;
        trailingChildWithLayout ??= child;
        trailingScrollOffset = Math.max(trailingScrollOffset, geometry.trailingScrollOffset);
      }
      if (trailingChildWithLayout === null) {
        yield* readLayout(
          this.firstChild!.layout(
            sharedConstraints ?? firstGeometry.getBoxConstraints(constraints),
          ),
        );
        const data = this.firstChild!.parentData as SliverGridParentData;
        data.layoutOffset = firstGeometry.scrollOffset;
        data.crossAxisOffset = firstGeometry.crossAxisOffset;
        trailingChildWithLayout = this.firstChild;
      }
      for (
        let index = this.indexOf(trailingChildWithLayout!) + 1;
        targetLastIndex === null || index <= targetLastIndex;
        ++index
      ) {
        const geometry = yield* readLayout(layout.getGeometryForChildIndex(index)),
          childConstraints = sharedConstraints ?? geometry.getBoxConstraints(constraints);
        let child = this.childAfter(trailingChildWithLayout!);
        if (child === null || this.indexOf(child) !== index) {
          child = yield* readLayout(
            this.insertAndLayoutChild(childConstraints, { after: trailingChildWithLayout }),
          );
          if (child === null) {
            reachedEnd = true;
            break;
          }
        } else yield* readLayout(child.layout(childConstraints));
        trailingChildWithLayout = child;
        const data = child.parentData as SliverGridParentData;
        data.layoutOffset = geometry.scrollOffset;
        data.crossAxisOffset = geometry.crossAxisOffset;
        trailingScrollOffset = Math.max(trailingScrollOffset, geometry.trailingScrollOffset);
      }
      const lastIndex = this.indexOf(this.lastChild!);
      if (FoundationBuildMode.debug) {
        this.debugAssertChildListIsNonEmptyAndContiguous();
        invariant(
          this.indexOf(this.firstChild!) === firstIndex &&
            (targetLastIndex === null || lastIndex <= targetLastIndex),
          'invalid-grid-child-range',
          'Grid child range must match the layout request',
        );
      }
      const estimatedTotalExtent = reachedEnd
        ? trailingScrollOffset
        : yield* readLayout(
            this.childManager.estimateMaxScrollOffset(constraints, {
              session,
              firstIndex,
              lastIndex,
              leadingScrollOffset,
              trailingScrollOffset,
            }),
          );
      this.geometry = yield* readLayout(
        this.listGeometry(
          constraints,
          () => leadingScrollOffset,
          trailingScrollOffset,
          estimatedTotalExtent,
          'Grid',
        ),
      );
      if (estimatedTotalExtent === trailingScrollOffset) this.childManager.setDidUnderflow(true);
      const placement =
        regular && sharedConstraints
          ? {
              constraints,
              layout,
              box: sharedConstraints,
              revision: this._activeChildRevision,
            }
          : undefined;
      this.childManager.didFinishLayout();
      this.childPlacement = placement;
    });
  }
}
