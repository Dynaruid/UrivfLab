// SPDX-License-Identifier: BSD-3-Clause
// Nested and partial-range animation corrections for the adopted TreeSliver.
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { SourceRenderTreeSliver } from './sliver-tree.generated.ts';
import type { RenderBox } from './object.ts';
import type { SliverHitTestResult, SliverHitPosition } from './sliver.ts';
import type { PaintingContext } from '../painting/context.ts';
import { Rect } from '../../ui/rect.ts';
import type { UniqueKey } from '../../foundation/key.ts';
import type { Offset } from '../../ui/offset.ts';
import {
  withTreePaintScrollOffset,
  treeVisibleAnimationIndices,
  fixedTreeExtent,
} from './tree-sliver-source-adapter.ts';
import { precisionErrorTolerance } from '../../foundation/constants.ts';
import { castSourceDartInt, boxSourceDartDouble } from '../../foundation/dart-numeric.ts';

export class RenderTreeSliver extends SourceRenderTreeSliver {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderTreeSliver';
  // The generated source captures a cache-limited travel distance once per
  // animation key. Retain that raw prefix and compose only nested displacement:
  // each descendant's own collapsed distance is subtracted once from an
  // ancestor's distance, before applying that ancestor's animation value.
  private readonly baseDistances = new Map<UniqueKey, { prefix: number[]; position: number }>();
  private readonly previousRanges = new Map<UniqueKey, string>();

  protected override get cumulativeTreeTravel(): boolean {
    return false;
  }
  private nestedKeys(key: UniqueKey): UniqueKey[] {
    const outer = this.animationRange(key);
    const all = [...this.activeAnimations.keys]
      .filter((child) => {
        const range = this.animationRange(child);
        return range.from > outer.from && range.to <= outer.to;
      })
      .sort((a, b) => this.animationRange(a).from - this.animationRange(b).from);
    const direct: UniqueKey[] = [];
    let end = -1;
    for (const child of all) {
      const r = this.animationRange(child);
      if (r.from > end) {
        direct.push(child);
        end = r.to;
      }
    }
    return direct;
  }
  override _dart_7b9586d3cedbce5e_updateAnimationCache(): LayoutResult<void> {
    const update = super._dart_7b9586d3cedbce5e_updateAnimationCache.bind(this);
    return layoutSteps(this, function* () {
      for (const key of this.activeAnimations.keys) {
        const { from, to } = this.animationRange(key);
        if (this.previousRanges.has(key) && this.previousRanges.get(key) !== from + ':' + to) {
          this.baseDistances.clear();
          this._dart_7b9586d3cedbce5e_animationOffsets.clear();
          break;
        }
      }
      for (const key of [...this.previousRanges.keys()])
        if (this.activeAnimations.get(key) === null) {
          this.previousRanges.delete(key);
          this.baseDistances.delete(key);
        }
      for (const key of this.activeAnimations.keys) {
        const { from, to } = this.animationRange(key);
        this.previousRanges.set(key, from + ':' + to);
        const base = this.baseDistances.get(key);
        if (base)
          this._dart_7b9586d3cedbce5e_animationOffsets.set(
            key,
            boxSourceDartDouble(base.prefix.at(-1)!),
          );
      }
      yield* readLayout(update());
      for (const [key, base] of this.baseDistances)
        yield* readLayout(this.ensureNestedDistances(key, base.position));
      return this.composeDistances();
    });
  }
  override _dart_7b9586d3cedbce5e_computeAnimationOffsetFor(
    key: UniqueKey,
    position: number,
  ): LayoutResult<void> {
    const measureSource = super._dart_7b9586d3cedbce5e_computeAnimationOffsetFor.bind(this);
    return layoutSteps(this, function* () {
      if (!this.baseDistances.has(key)) {
        yield* readLayout(measureSource(key, position));
        const prefix = [0];
        yield* readLayout(this.captureTreeDistance(key, position, prefix));
        this.baseDistances.set(key, { prefix, position });
        yield* readLayout(this.ensureNestedDistances(key, position));
      }
      return this.composeDistances();
    });
  }
  private ensureNestedDistances(key: UniqueKey, position: number): LayoutResult<void> {
    return layoutSteps(this, function* () {
      const parent = this.animationRange(key);
      for (const child of this.nestedKeys(key)) {
        if (this.baseDistances.has(child)) continue;
        const range = this.animationRange(child);
        let childPosition = position,
          extents: number[] = [];
        const advance = () =>
          this.requiredLayoutSession.variedExtent({
            start: 0,
            position: childPosition,
            target: null,
            extents,
          });
        for (let index = parent.from - 1; index < range.from - 1; index++) {
          extents.push(this.itemExtentBuilder(index, this.layoutDimensions)!);
          if (extents.length === 128) {
            childPosition = (yield* readLayout(advance())).position;
            extents = [];
          }
        }
        if (extents.length) childPosition = (yield* readLayout(advance())).position;
        yield* readLayout(
          this._dart_7b9586d3cedbce5e_computeAnimationOffsetFor(child, childPosition),
        );
      }
    });
  }
  private composeDistances(): LayoutResult<void> {
    if (!this.baseDistances.size) return;
    const keys = [...this.activeAnimations.keys];
    return afterLayout(
      this.requiredLayoutSession.treeDistances(
        keys.map((key) => ({
          ...this.animationRange(key),
          prefix: this.baseDistances.get(key)?.prefix ?? [],
        })),
      ),
      (distances) => {
        keys.forEach((key, i) => {
          if (this.baseDistances.has(key))
            this._dart_7b9586d3cedbce5e_animationOffsets.set(
              key,
              boxSourceDartDouble(distances[i]!),
            );
        });
      },
    );
  }
  protected override clipRowIndices(first: number, last: number): number[] {
    const parents = treeVisibleAnimationIndices(
      [...this._dart_7b9586d3cedbce5e_animationLeadingIndices.keys].map(castSourceDartInt),
      { first, last },
    );
    const required = new Set(parents);
    for (const key of this.activeAnimations.keys) {
      const r = this.animationRange(key);
      if (parents.some((p) => r.from <= p && p <= r.to)) required.add(r.from - 1);
    }
    return [...required];
  }
  override dispose(): void {
    try {
      super.dispose();
    } finally {
      this.baseDistances.clear();
      this.previousRanges.clear();
    }
  }
  private get fixedExtent(): number | null {
    return this.activeAnimations.isEmpty && this.childManager.estimatedChildCount !== null
      ? fixedTreeExtent(this.itemExtentBuilder)
      : null;
  }

  private fixedIndex(
    kind: 'Offset' | 'First' | 'Last',
    value: number,
    extent: number,
  ): LayoutResult<number> {
    return this.requiredLayoutSession.treeIndex({
      kind,
      value,
      extent,
      count: this.childManager.estimatedChildCount!,
      tolerance: precisionErrorTolerance,
    });
  }
  override indexToLayoutOffset(itemExtent: number, index: number): LayoutResult<number> {
    const extent = this.fixedExtent;
    return extent === null
      ? super.indexToLayoutOffset(itemExtent, index)
      : this.fixedIndex('Offset', index, extent);
  }
  override getMinChildIndexForScrollOffset(
    offset: number,
    itemExtent: number,
  ): LayoutResult<number> {
    const extent = this.fixedExtent;
    return extent === null
      ? super.getMinChildIndexForScrollOffset(offset, itemExtent)
      : this.fixedIndex('First', offset, extent);
  }
  override getMaxChildIndexForScrollOffset(
    offset: number,
    itemExtent: number,
  ): LayoutResult<number> {
    const extent = this.fixedExtent;
    return extent === null
      ? super.getMaxChildIndexForScrollOffset(offset, itemExtent)
      : this.fixedIndex('Last', offset, extent);
  }
  override sourcePaint(context: PaintingContext, offset: Offset): void {
    const range = this.paintedRange.value,
      parents = range
        ? treeVisibleAnimationIndices(this.paintedParents.value.keys(), range).sort((a, b) => a - b)
        : [];
    let clipIndex = 0;
    withTreePaintScrollOffset(
      context,
      this.constraints.scrollOffset,
      () => super.sourcePaint(context, offset),
      range,
      () => {
        const parent = parents[clipIndex]!,
          trailing = parents[++clipIndex] ?? range!.last,
          start = this.paintRowEdge(parent).leading,
          end = this.paintRowEdge(trailing).end;
        return Rect.fromLTWH(0, start, this.constraints.crossAxisExtent, Math.max(0, end - start));
      },
    );
  }
  protected override hitTestBoxChild(
    result: SliverHitTestResult,
    child: RenderBox,
    position: SliverHitPosition,
  ): boolean {
    // Use the same parent-delimited segments as the generated source painter.
    const range = this.paintedRange.value;
    if (!range) return false;
    const index = this.indexOf(child);
    const parents = treeVisibleAnimationIndices(this.paintedParents.value.keys(), range).sort(
      (a, b) => a - b,
    );
    let parent: number | null = null,
      trailing = range.last;
    for (const boundary of parents) {
      if (boundary < index) parent = boundary;
      else {
        trailing = boundary;
        break;
      }
    }
    if (parent !== null) {
      const leading = this.paintRowEdge(parent).leading;
      const end = this.paintRowEdge(trailing).end;
      const main = position.mainAxisPosition + this.constraints.scrollOffset;
      if (main < leading || main >= end) return false;
    }
    return super.hitTestBoxChild(result, child, position);
  }
}
