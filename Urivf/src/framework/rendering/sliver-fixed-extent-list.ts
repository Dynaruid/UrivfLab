// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
import { execution } from './layout-context.ts';
import {
  innerScrollConstraints,
  measuredFixedLists,
  scrollPlanConstraints,
} from './taffy-scroll.ts';
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import {
  RenderSliverMultiBoxAdaptor,
  SliverMultiBoxAdaptorParentData,
} from './sliver-multi-box-adaptor.ts';
import type {
  RenderSliverBoxChildManager,
  EstimateMaxScrollOffsetOptions,
} from './sliver-multi-box-adaptor.ts';
import { SliverConstraints, SliverGeometry, SliverLayoutDimensions } from './sliver.ts';
import type { ItemExtentBuilder } from './sliver.ts';
import type { RenderBox } from './object.ts';
import type { BoxConstraints } from './constraints.ts';
import { FoundationBuildMode, precisionErrorTolerance } from '../../foundation/constants.ts';
import { invariant } from '../../foundation/errors.ts';

type ExtentPage = import('../../hosting/taffy.generated.ts').ExtentPage;
const maxExtentQueries = 1_000_000;
/** Source fixed/explicit-varied extent algorithms. Extent queries remain
 * source-linear and can be numerous; only actual render children are bounded.
 * A nonterminating extent builder is rejected after a finite query budget. */
export abstract class RenderSliverFixedExtentBoxAdaptor extends RenderSliverMultiBoxAdaptor {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSliverFixedExtentBoxAdaptor';
  /** @internal Actual fixed-extent constraints, without laying out a live child. */
  _preparationChildConstraints(index: number): BoxConstraints {
    invariant(
      this.itemExtentBuilder === null && this.itemExtent !== null && this.itemExtent > 0,
      'unsupported-preparation-extent',
      'Cold preparation requires a fixed positive extent',
    );
    return this.getChildConstraints(index);
  }
  constructor({ childManager }: { readonly childManager: RenderSliverBoxChildManager }) {
    super({ childManager });
  }
  abstract get itemExtent(): number | null;
  get itemExtentBuilder(): ItemExtentBuilder | null {
    return null;
  }
  private _currentLayoutDimensions: SliverLayoutDimensions | null = null;
  private childPlacement:
    | { constraints: SliverConstraints; box: BoxConstraints; extent: number; revision: number }
    | undefined;
  protected get supportsFixedChildLayoutReuse(): boolean {
    return false;
  }
  private extentPage: { extent: number; page: ExtentPage } | undefined;
  private fixedPage(
    extent: number,
    from: number,
    end: number | null,
    paintEnd: number | null,
    start: number | null,
    length: number,
  ) {
    return this.requiredLayoutSession.extentPage({
      extent,
      from,
      end,
      paint_end: paintEnd,
      page_start: start,
      length,
    });
  }

  // A prior extent predicts how many callbacks Rust will require. Each value
  // is read from the current builder in order and checked before advancing.
  private readonly extentHints: number[] = [];
  private rememberExtent(index: number, extent: number): void {
    if (index < 4096 && index <= this.extentHints.length) this.extentHints[index] = extent;
  }
  private extentPrefix(
    builder: ItemExtentBuilder,
    limit: () => number,
    checkEstimate: boolean,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      let index = 0,
        position = 0;
      let values: number[] = [];
      const accumulate = () =>
        this.requiredLayoutSession.variedExtent({
          start: index - values.length,
          position,
          target: null,
          extents: values,
        });
      while (index < limit()) {
        invariant(
          index < maxExtentQueries,
          'sliver-extent-query-budget',
          'Explicit extent lookup exceeded its finite query budget',
        );
        if (checkEstimate) {
          const count = this.childManager.estimatedChildCount;
          if (count !== null && index >= count) break;
        }
        const extent = builder(index, this.layoutDimensions);
        if (extent === null) break;
        this.rememberExtent(index, extent);
        values.push(extent);
        index++;
        if (values.length === 128) {
          position = (yield* readLayout(accumulate())).position;
          values = [];
        }
      }
      return values.length ? (yield* readLayout(accumulate())).position : position;
    });
  }

  protected indexToLayoutOffset(
    _deprecatedItemExtent: number,
    index: number,
  ): LayoutResult<number> {
    const builder = this.itemExtentBuilder;
    if (builder === null) {
      const extent = this.itemExtent!,
        cached = this.extentPage;
      const value =
        cached?.extent === extent ? cached.page.offsets[index - cached.page.start] : undefined;
      if (value !== undefined) return value;
      return afterLayout(
        this.fixedPage(extent, 0, null, null, Math.floor(index / 128) * 128, 128),
        (page) => {
          this.extentPage = { extent, page };
          return page.offsets[index - page.start]!;
        },
      );
    }
    return this.extentPrefix(builder, () => index, true);
  }
  protected getMinChildIndexForScrollOffset(
    scrollOffset: number,
    _deprecatedItemExtent: number,
  ): LayoutResult<number> {
    const builder = this.itemExtentBuilder;
    if (builder !== null) return this._getChildIndexForScrollOffset(scrollOffset, builder);
    return afterLayout(
      this.fixedPage(this.itemExtent!, scrollOffset, null, null, null, 0),
      (page) => page.first,
    );
  }
  protected getMaxChildIndexForScrollOffset(
    scrollOffset: number,
    _deprecatedItemExtent: number,
  ): LayoutResult<number> {
    const builder = this.itemExtentBuilder;
    if (builder !== null) return this._getChildIndexForScrollOffset(scrollOffset, builder);
    return afterLayout(
      this.fixedPage(this.itemExtent!, 0, scrollOffset, null, null, 0),
      (page) => page.last!,
    );
  }
  protected estimateMaxScrollOffset(
    constraints: SliverConstraints,
    options: EstimateMaxScrollOffsetOptions,
  ): LayoutResult<number> {
    return this.childManager.estimateMaxScrollOffset(constraints, options);
  }
  protected computeMaxScrollOffset(
    _constraints: SliverConstraints,
    _deprecatedItemExtent: number,
  ): LayoutResult<number> {
    const builder = this.itemExtentBuilder;
    if (builder === null) return this.indexToLayoutOffset(-1, this.childManager.childCount);
    return this.extentPrefix(builder, () => this.childManager.childCount, false);
  }
  /** A variable layout may reserve visible space before its first child. */
  protected get includesLeadingLayoutSpace(): boolean {
    return false;
  }
  /** A variable layout may place its terminal edge after the last child's painted edge. */
  protected trailingLayoutOffset(lastIndex: number, _exhausted: boolean): LayoutResult<number> {
    return this.indexToLayoutOffset(-1, lastIndex + 1);
  }

  private _getChildIndexForScrollOffset(
    target: number,
    callback: ItemExtentBuilder,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const session = this.requiredLayoutSession;
      let cursor = yield* readLayout(
        session.variedExtent({ start: 0, position: 0, target, extents: [] }),
      );
      while (cursor.needs_more) {
        const start = cursor.index,
          position = cursor.position;
        const hints = this.extentHints.slice(start, start + 128);
        const predict = hints.length
          ? yield* readLayout(session.variedExtent({ start, position, target, extents: hints }))
          : null;
        const end = predict?.index ?? start + 1;
        const actual: number[] = [];
        let stopped = false,
          matched = !!predict;
        for (let i = start; i < end; i++) {
          invariant(
            i < maxExtentQueries,
            'sliver-extent-query-budget',
            'Explicit extent search exceeded its finite query budget',
          );
          const childCount = this.childManager.estimatedChildCount;
          if (childCount !== null && i >= childCount) {
            stopped = true;
            break;
          }
          const extent = callback(i, this.layoutDimensions);
          if (extent === null) {
            stopped = true;
            break;
          }
          actual.push(extent);
          this.rememberExtent(i, extent);
          if (!Object.is(extent, hints[i - start])) {
            matched = false;
            break;
          }
        }
        if (actual.length)
          cursor =
            matched && !stopped && predict
              ? predict
              : yield* readLayout(
                  session.variedExtent({ start, position, target, extents: actual }),
                );
        if (stopped) break;
      }
      return cursor.rank;
    });
  }
  protected getChildConstraints(index: number): BoxConstraints {
    const extent =
      this.itemExtentBuilder === null
        ? this.itemExtent
        : this.itemExtentBuilder(index, this.layoutDimensions);
    invariant(
      extent !== null && Number.isFinite(extent) && extent >= 0,
      'invalid-sliver-item-extent',
      'A materialized child must have a finite nonnegative explicit extent',
    );
    return this.constraints.asBoxConstraints({ minExtent: extent, maxExtent: extent });
  }
  get layoutDimensions(): SliverLayoutDimensions {
    return (
      this._currentLayoutDimensions ??
      new SliverLayoutDimensions({
        scrollOffset: this.constraints.scrollOffset,
        precedingScrollExtent: this.constraints.precedingScrollExtent,
        viewportMainAxisExtent: this.constraints.viewportMainAxisExtent,
        crossAxisExtent: this.constraints.crossAxisExtent,
      })
    );
  }
  protected override paintExtentOf(child: RenderBox): number {
    // Materialized rows have tight main-axis constraints. Paint and hit testing
    // use that published extent, including during a pending native layout.
    if (execution.active !== this && child.hasSize) return super.paintExtentOf(child);
    if (this.itemExtentBuilder === null) return this.itemExtent!;
    const extent = this.itemExtentBuilder(this.indexOf(child), this.layoutDimensions);
    invariant(
      extent !== null,
      'missing-sliver-item-extent',
      'Materialized child must have an explicit extent',
    );
    return extent;
  }
  override debugAssertDoesMeetConstraints(): void {
    super.debugAssertDoesMeetConstraints();
    if (
      FoundationBuildMode.debug &&
      this.itemExtentBuilder === null &&
      Number.isFinite(this.geometry!.scrollExtent)
    ) {
      const extent = this.itemExtent!,
        count = this.geometry!.scrollExtent / extent,
        diff = Math.abs(Math.round(count) - count);
      invariant(
        !(diff * extent > precisionErrorTolerance && diff > precisionErrorTolerance),
        'uneven-fixed-sliver-extent',
        'Fixed sliver scroll extent must be an even multiple of itemExtent',
      );
    }
  }
  protected prepareExtentLayout(_constraints: SliverConstraints): LayoutResult<void> {}
  protected override performLayout(_constraints: SliverConstraints): LayoutResult<void> {
    return layoutSteps(this, function* () {
      if (FoundationBuildMode.debug) {
        invariant(
          (this.itemExtent !== null && this.itemExtentBuilder === null) ||
            (this.itemExtent === null && this.itemExtentBuilder !== null),
          'invalid-fixed-sliver-extent-source',
          'Exactly one extent source must be present',
        );
        invariant(
          this.itemExtentBuilder !== null ||
            (Number.isFinite(this.itemExtent!) && this.itemExtent! >= 0),
          'invalid-fixed-sliver-extent',
          'Item extent must be finite and nonnegative',
        );
      }
      const constraints = this.constraints;
      const previous = this.childPlacement;
      this.childPlacement = undefined;
      this.childManager.didStartLayout();
      this.childManager.setDidUnderflow(false);
      yield* readLayout(this.prepareExtentLayout(constraints));
      const scrollOffset =
          constraints.scrollOffset +
          (this.childManager.boundedChildren ? 0 : constraints.cacheOrigin),
        remainingExtent = this.childManager.boundedChildren
          ? constraints.remainingPaintExtent
          : constraints.remainingCacheExtent,
        targetEndScrollOffset = scrollOffset + remainingExtent;
      invariant(
        scrollOffset >= 0 && remainingExtent >= 0,
        'invalid-fixed-sliver-cache-range',
        'Scroll cache offset and remaining extent must be nonnegative',
      );
      this._currentLayoutDimensions = new SliverLayoutDimensions({
        scrollOffset: constraints.scrollOffset,
        precedingScrollExtent: constraints.precedingScrollExtent,
        viewportMainAxisExtent: constraints.viewportMainAxisExtent,
        crossAxisExtent: constraints.crossAxisExtent,
      });
      const deprecatedExtraItemExtent = -1,
        prepared = this.childManager.boundedChildren ? this.childManager.preparationIndex : null;
      const mainExtent = this.itemExtentBuilder === null ? this.itemExtent : null;
      const paintEnd = constraints.scrollOffset + constraints.remainingPaintExtent;
      const base = RenderSliverFixedExtentBoxAdaptor.prototype;
      const inner = innerScrollConstraints.get(constraints);
      const outer = scrollPlanConstraints.get(constraints);
      const extent =
        this.supportsFixedChildLayoutReuse && constraints.constructor === SliverConstraints
          ? mainExtent
          : null;
      const fixed = extent !== null && Number.isFinite(extent) && extent > 0;
      const predictPage = fixed && !this.childManager.boundedChildren;
      const predicted = inner?.start.fixed ?? outer?.directFixed;
      const r = inner?.start.record ?? outer?.result.record;
      const fixedPage =
        predictPage &&
        predicted &&
        r &&
        Object.is(predicted.extent, mainExtent) &&
        Object.is(constraints.scrollOffset, r.scroll) &&
        Object.is(constraints.cacheOrigin, r.origin) &&
        Object.is(constraints.remainingCacheExtent, r.cache) &&
        Object.is(constraints.remainingPaintExtent, r.paint)
          ? predicted
          : undefined;
      if (inner && fixedPage) inner.fixed = fixedPage;
      if (outer?.directFixed && !fixedPage) delete outer.directFixed;
      const page =
        mainExtent !== null &&
        this.getMinChildIndexForScrollOffset === base.getMinChildIndexForScrollOffset &&
        this.getMaxChildIndexForScrollOffset === base.getMaxChildIndexForScrollOffset
          ? (fixedPage?.page ??
            (yield* readLayout(
              this.fixedPage(
                mainExtent,
                scrollOffset,
                Number.isFinite(targetEndScrollOffset) ? targetEndScrollOffset : null,
                Number.isFinite(paintEnd) ? paintEnd : null,
                null,
                128,
              ),
            )))
          : undefined;
      if (page && mainExtent !== null) this.extentPage = { extent: mainExtent, page };
      let firstIndex = page
        ? page.first
        : yield* readLayout(
            this.getMinChildIndexForScrollOffset(scrollOffset, deprecatedExtraItemExtent),
          );
      let targetLastIndex = page
        ? page.last
        : Number.isFinite(targetEndScrollOffset)
          ? yield* readLayout(
              this.getMaxChildIndexForScrollOffset(
                targetEndScrollOffset,
                deprecatedExtraItemExtent,
              ),
            )
          : null;
      if (prepared != null) {
        firstIndex = Math.min(firstIndex, prepared);
        if (targetLastIndex !== null) targetLastIndex = Math.max(targetLastIndex, prepared);
      }
      if (this.firstChild !== null)
        this.collectGarbage(
          this.calculateLeadingGarbage({ firstIndex }),
          targetLastIndex !== null
            ? this.calculateTrailingGarbage({ lastIndex: targetLastIndex })
            : 0,
        );
      else this.collectGarbage(0, 0);
      const samePlacement =
        fixed &&
        previous?.extent === extent &&
        this.sameChildLayoutEnvironment(previous.constraints, constraints);
      const childConstraints = samePlacement
        ? previous.box
        : fixed
          ? constraints.asBoxConstraints({ minExtent: extent, maxExtent: extent })
          : undefined;
      if (childConstraints && !samePlacement) Object.freeze(childConstraints);
      const reuse =
        samePlacement &&
        this.firstChild !== null &&
        this.canReuseChildRange(
          firstIndex,
          targetLastIndex,
          previous.revision,
          previous.box,
          (data, index) =>
            page !== undefined && data.layoutOffset === page.offsets[index - page.start],
        );
      if (this.firstChild === null) {
        const layoutOffset = yield* readLayout(
          this.indexToLayoutOffset(deprecatedExtraItemExtent, firstIndex),
        );
        if (!this.addInitialChild({ index: firstIndex, layoutOffset })) {
          const max =
            firstIndex <= 0
              ? 0
              : yield* readLayout(
                  this.computeMaxScrollOffset(constraints, deprecatedExtraItemExtent),
                );
          this.geometry = new SliverGeometry({ scrollExtent: max, maxPaintExtent: max });
          this.childManager.didFinishLayout();
          return;
        }
      }
      let trailingChildWithLayout: RenderBox | null = reuse ? this.lastChild : null;
      for (let index = this.indexOf(this.firstChild!) - 1; index >= firstIndex; --index) {
        const child = yield* readLayout(
          this.insertAndLayoutLeadingChild(childConstraints ?? this.getChildConstraints(index)),
        );
        if (child === null) {
          this.geometry = new SliverGeometry({
            scrollOffsetCorrection: yield* readLayout(
              this.indexToLayoutOffset(deprecatedExtraItemExtent, index),
            ),
          });
          return;
        }
        (child.parentData as SliverMultiBoxAdaptorParentData).layoutOffset = yield* readLayout(
          this.indexToLayoutOffset(deprecatedExtraItemExtent, index),
        );
        trailingChildWithLayout ??= child;
      }
      if (trailingChildWithLayout === null) {
        yield* readLayout(
          this.firstChild!.layout(
            childConstraints ?? this.getChildConstraints(this.indexOf(this.firstChild!)),
          ),
        );
        (this.firstChild!.parentData as SliverMultiBoxAdaptorParentData).layoutOffset =
          yield* readLayout(this.indexToLayoutOffset(deprecatedExtraItemExtent, firstIndex));
        trailingChildWithLayout = this.firstChild;
      }
      let exhausted = false;
      for (
        let index = this.indexOf(trailingChildWithLayout!) + 1;
        targetLastIndex === null || index <= targetLastIndex;
        ++index
      ) {
        let child = this.childAfter(trailingChildWithLayout!);
        if (child === null || this.indexOf(child) !== index) {
          child = yield* readLayout(
            this.insertAndLayoutChild(childConstraints ?? this.getChildConstraints(index), {
              after: trailingChildWithLayout,
            }),
          );
          if (child === null) {
            exhausted = true;
            break;
          }
        } else yield* readLayout(child.layout(childConstraints ?? this.getChildConstraints(index)));
        trailingChildWithLayout = child;
        (child.parentData as SliverMultiBoxAdaptorParentData).layoutOffset = yield* readLayout(
          this.indexToLayoutOffset(deprecatedExtraItemExtent, this.indexOf(child)),
        );
      }
      const lastIndex = this.indexOf(this.lastChild!),
        leadingScrollOffset = yield* readLayout(
          this.indexToLayoutOffset(deprecatedExtraItemExtent, firstIndex),
        ),
        trailingScrollOffset = yield* readLayout(this.trailingLayoutOffset(lastIndex, exhausted));
      if (FoundationBuildMode.debug) {
        invariant(
          this.includesLeadingLayoutSpace ||
            firstIndex === 0 ||
            this.childScrollOffset(this.firstChild!)! - scrollOffset <= precisionErrorTolerance,
          'invalid-fixed-sliver-leading-offset',
          'Leading child offset must not exceed cache offset',
        );
        this.debugAssertChildListIsNonEmptyAndContiguous();
        invariant(
          this.indexOf(this.firstChild!) === firstIndex &&
            (targetLastIndex === null || lastIndex <= targetLastIndex),
          'invalid-fixed-sliver-index-range',
          'Laid-out children must fit the requested index range',
        );
      }
      const estimatedMaxScrollOffset = Math.min(
        exhausted ? trailingScrollOffset : Infinity,
        yield* readLayout(
          this.estimateMaxScrollOffset(constraints, {
            firstIndex,
            lastIndex,
            leadingScrollOffset,
            trailingScrollOffset,
          }),
        ),
      );
      const paintStart = this.includesLeadingLayoutSpace ? 0 : leadingScrollOffset;
      this.geometry = yield* readLayout(
        this.listGeometry(
          constraints,
          () => paintStart,
          trailingScrollOffset,
          estimatedMaxScrollOffset,
          'Fixed',
          lastIndex,
          () => {
            const end = constraints.scrollOffset + constraints.remainingPaintExtent;
            if (page) return page.paint_last;
            return Number.isFinite(end)
              ? this.getMaxChildIndexForScrollOffset(end, deprecatedExtraItemExtent)
              : null;
          },
        ),
      );
      if (estimatedMaxScrollOffset === trailingScrollOffset)
        this.childManager.setDidUnderflow(true);
      const placement =
        childConstraints && fixed
          ? { constraints, box: childConstraints, extent, revision: this._activeChildRevision }
          : undefined;
      this.childManager.didFinishLayout();
      this.childPlacement = placement;
      // Use the delegate's observed estimate, including custom delegates,
      // without invoking its count or estimate hooks during input lookahead.
      const count = predictPage ? Math.round(estimatedMaxScrollOffset / extent) : 0;
      if (count > 0 && Number.isSafeInteger(count) && extent !== null) {
        const previousHint = measuredFixedLists.get(this);
        if (previousHint?.extent !== extent || previousHint.count !== count)
          measuredFixedLists.set(this, { extent, count });
      } else measuredFixedLists.delete(this);
    });
  }
}
export class RenderSliverFixedExtentList extends RenderSliverFixedExtentBoxAdaptor {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSliverFixedExtentList';
  private _itemExtent: number;
  constructor({
    childManager,
    itemExtent,
  }: {
    readonly childManager: RenderSliverBoxChildManager;
    readonly itemExtent: number;
  }) {
    super({ childManager });
    this._itemExtent = itemExtent;
  }
  get itemExtent(): number {
    return this._itemExtent;
  }
  protected override get supportsFixedChildLayoutReuse(): boolean {
    return this.constructor === RenderSliverFixedExtentList;
  }
  set itemExtent(value: number) {
    this.assertCanMutateLayoutProperty();
    if (this._itemExtent === value) return;
    this._itemExtent = value;
    this.markNeedsLayout();
  }
}
export class RenderSliverVariedExtentList extends RenderSliverFixedExtentBoxAdaptor {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSliverVariedExtentList';
  private _itemExtentBuilder: ItemExtentBuilder;
  constructor({
    childManager,
    itemExtentBuilder,
  }: {
    readonly childManager: RenderSliverBoxChildManager;
    readonly itemExtentBuilder: ItemExtentBuilder;
  }) {
    super({ childManager });
    this._itemExtentBuilder = itemExtentBuilder;
  }
  get itemExtentBuilder(): ItemExtentBuilder {
    return this._itemExtentBuilder;
  }
  set itemExtentBuilder(value: ItemExtentBuilder) {
    this.assertCanMutateLayoutProperty();
    if (this._itemExtentBuilder === value) return;
    this._itemExtentBuilder = value;
    this.markNeedsLayout();
  }
  get itemExtent(): null {
    return null;
  }
}
