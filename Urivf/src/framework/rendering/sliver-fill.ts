// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Reviewed port: Flutter 71e4717a, rendering/sliver_fill.dart, RenderSliverFillViewport.
import { RenderSliverFixedExtentBoxAdaptor } from './sliver-fixed-extent-list.ts';
import { SliverMultiBoxAdaptorParentData } from './sliver-multi-box-adaptor.ts';
import type { RenderSliverBoxChildManager } from './sliver-multi-box-adaptor.ts';
import type { RenderObject } from './object.ts';
import type { SliverConstraints } from './sliver.ts';
import type { PaintingContext } from '../painting/context.ts';
import type { ResourceRegistry } from '../../hosting/resources.ts';
import { FoundationBuildMode } from '../../foundation/constants.ts';
import { invariant } from '../../foundation/errors.ts';

export class RenderSliverFillViewport extends RenderSliverFixedExtentBoxAdaptor {
  private fraction: number;
  private implicitScrolling: boolean;
  private readonly resources: ResourceRegistry | undefined;
  constructor({
    childManager,
    viewportFraction = 1,
    allowImplicitScrolling = true,
    resources,
  }: {
    readonly childManager: RenderSliverBoxChildManager;
    readonly viewportFraction?: number;
    readonly allowImplicitScrolling?: boolean;
    readonly resources?: ResourceRegistry;
  }) {
    super({ childManager });
    if (FoundationBuildMode.debug)
      invariant(
        viewportFraction > 0,
        'invalid-viewport-fraction',
        'Viewport fraction must be positive',
      );
    this.fraction = viewportFraction;
    this.implicitScrolling = allowImplicitScrolling;
    this.resources = resources;
  }
  override get itemExtent(): number {
    return this.constraints.viewportMainAxisExtent * this.viewportFraction;
  }
  protected override get supportsFixedChildLayoutReuse(): boolean {
    return this.constructor === RenderSliverFillViewport;
  }
  get viewportFraction(): number {
    return this.fraction;
  }
  set viewportFraction(value: number) {
    if (this.fraction === value) return;
    this.fraction = value;
    this.markNeedsLayout();
  }
  get allowImplicitScrolling(): boolean {
    return this.implicitScrolling;
  }
  set allowImplicitScrolling(value: boolean) {
    if (this.implicitScrolling === value) return;
    this.implicitScrolling = value;
    this.markNeedsSemanticsUpdate();
  }
  private hasPageOverlap(includeCache: boolean): boolean {
    if (this.viewportFraction < 1 || this.itemExtent <= 0) return false;
    const { scrollOffset, remainingPaintExtent, cacheOrigin, remainingCacheExtent } =
      this.constraints;
    const first = this.getMinChildIndexForScrollOffset(scrollOffset, -1);
    const last = this.getMaxChildIndexForScrollOffset(scrollOffset + remainingPaintExtent, -1);
    if (last !== first + 1) return false;
    if (!includeCache) {
      const { firstChild, lastChild } = this;
      return (
        firstChild !== null &&
        lastChild !== null &&
        this.indexOf(firstChild) <= first &&
        this.indexOf(lastChild) >= last
      );
    }
    const count = this.childManager.estimatedChildCount;
    if (count !== null && last >= count) return false;
    if (this.childManager.boundedChildren) return true;
    const cacheStart = scrollOffset + cacheOrigin;
    // Only give required visible pages the reserve. Extra cache pages keep
    // their regular budget.
    return (
      this.getMinChildIndexForScrollOffset(cacheStart, -1) === first &&
      this.getMaxChildIndexForScrollOffset(cacheStart + remainingCacheExtent, -1) === last
    );
  }
  protected override performLayout(constraints: SliverConstraints): void {
    if (this.resources && this.hasPageOverlap(true))
      this.resources._withPageTransition(() => super.performLayout(constraints));
    else super.performLayout(constraints);
  }
  override paint(context: PaintingContext): void {
    if (this.resources && this.hasPageOverlap(false))
      this.resources._withPageTransition(() => super.paint(context));
    else super.paint(context);
  }
  override visitChildrenForSemantics(visitor: (child: RenderObject) => void): void {
    if (this.allowImplicitScrolling) {
      super.visitChildrenForSemantics(visitor);
      return;
    }
    const visibleStart = this.constraints.scrollOffset;
    const visibleEnd = visibleStart + this.constraints.viewportMainAxisExtent;
    for (let child = this.firstChild; child !== null; child = this.childAfter(child)) {
      const childStart = (child.parentData as SliverMultiBoxAdaptorParentData).layoutOffset!;
      if (childStart >= visibleEnd) break;
      if (childStart + this.itemExtent > visibleStart) visitor(child);
    }
  }
}
