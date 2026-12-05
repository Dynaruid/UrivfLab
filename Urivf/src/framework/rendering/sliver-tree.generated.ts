// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Generated from packages/flutter/lib/src/rendering/sliver_tree.dart; SHA256 8296931c4f365bf4dee6fb15ddf7d3281beeb604364c2c2b56384323319672f5
// Adopted product owner: nominal checks use the classes declared here.
import type { AnimatedRow, TreeClipEdge } from '../../hosting/taffy.generated.ts';
import {
  afterLayout,
  PublishedLayoutValue,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from './layout-result.ts';
import { UniqueKey } from '../../foundation/key.ts';
import { RenderObject } from '../rendering/object.ts';
import { RenderBox } from '../rendering/object.ts';
import { SliverMultiBoxAdaptorParentData } from '../rendering/sliver-multi-box-adaptor.ts';
import { RenderSliverBoxChildManager } from '../rendering/sliver-multi-box-adaptor.ts';
import { Offset } from '../../ui/offset.ts';
import { Rect } from '../../ui/rect.ts';
import { DartMap } from '../../foundation/dart-collections.ts';
import { checkedInteger } from '../../ui/value-math.ts';
import { protect } from '../../ui/value-math.ts';
import { invariant } from '../../foundation/errors.ts';
import { FoundationBuildMode } from '../../foundation/constants.ts';
import { dartNamedRecord } from '../../foundation/dart-named-record.ts';
import { dartNamedRecordRead } from '../../foundation/dart-named-record.ts';
import { treeIndentationConstant } from '../widgets/tree-sliver-source-adapter.ts';
import { LayerHandle } from './layer.ts';
import { ClipRectLayer } from './layer.ts';
import { SliverLayoutDimensions } from './sliver.ts';
import { TreeRenderHost } from './tree-sliver-source-adapter.ts';
import { treeIndexKeyMap } from './tree-sliver-source-adapter.ts';
import { treeKeyOffsetMap } from './tree-sliver-source-adapter.ts';
import { treeKeyClipMap } from './tree-sliver-source-adapter.ts';
import { treeClipHandle } from './tree-sliver-source-adapter.ts';
import { treeMapRemoveWhere } from './tree-sliver-source-adapter.ts';
import { treeListAdd } from './tree-sliver-source-adapter.ts';
import { treeListRemoveAt } from './tree-sliver-source-adapter.ts';
import { treeSortIndices } from './tree-sliver-source-adapter.ts';
import { treeListNotEmpty } from './tree-sliver-source-adapter.ts';
import { treeAxisString } from './tree-sliver-source-adapter.ts';
import { dartMapRead } from '../../foundation/dart-collections.ts';
import { dartMapWrite } from '../../foundation/dart-collections.ts';
import { wheelPaintChild } from './list-wheel-renderer-adapter.ts';
import { AxisDirection } from '../painting/basic-types.ts';
import { isWheelBox } from './list-wheel-renderer-adapter.ts';
import { isWheelRenderObject } from './list-wheel-renderer-adapter.ts';
import { treePushClipRect } from './tree-sliver-source-adapter.ts';
import { treePaintAnimationIndices } from './tree-sliver-source-adapter.ts';
import { boxSourceDartInt } from '../../foundation/dart-numeric.ts';
import { boxSourceDartDouble } from '../../foundation/dart-numeric.ts';
import { castSourceDartInt } from '../../foundation/dart-numeric.ts';
import { castSourceDartDouble } from '../../foundation/dart-numeric.ts';
import { maxSourceDartNum } from '../../foundation/dart-numeric-math.ts';
import type { DartNamedRecord } from '../../foundation/dart-named-record.ts';
import type { PaintingContext } from '../painting/context.ts';
import type { DartInt } from '../../foundation/dart-numeric.ts';
import type { DartDouble } from '../../foundation/dart-numeric.ts';
import type { DartMutableList } from '../../foundation/dart-mutable-list.ts';
export class SourceTreeSliverNodeParentData extends SliverMultiBoxAdaptorParentData {
  /**
   * @dartType int
   * @dartTypeOrigin explicit
   */
  depth: number;
  constructor() {
    /**
     * @dartType int
     * @dartTypeOrigin inferred
     */
    const _initialField0 = 0;
    super();
    this.depth = _initialField0;
  }
}
export class SourceTreeSliverIndentationType {
  /**
   * @dartType double
   * @dartTypeOrigin explicit
   */
  readonly _dart_7b9586d3cedbce5e_value!: number;
  static readonly standard: SourceTreeSliverIndentationType = treeIndentationConstant(
    SourceTreeSliverIndentationType,
    SourceTreeSliverIndentationType._dart_7b9586d3cedbce5e_internal,
    10,
  );
  static readonly none: SourceTreeSliverIndentationType = treeIndentationConstant(
    SourceTreeSliverIndentationType,
    SourceTreeSliverIndentationType._dart_7b9586d3cedbce5e_internal,
    0,
  );
  private constructor() {
    throw new TypeError('Named-only source class has no unnamed constructor');
  }
  /**
   * @dartReturn double
   * @dartReturnOrigin explicit
   */
  get value(): number {
    return this._dart_7b9586d3cedbce5e_value;
  }
  /**
   * @dartParam value double
   * @dartParamOrigin value explicit
   */
  static custom(value: number): SourceTreeSliverIndentationType {
    if (FoundationBuildMode.debug)
      invariant(value >= 0, 'generated-source-assert', 'Pinned Dart assertion failed');
    return SourceTreeSliverIndentationType._dart_7b9586d3cedbce5e_internal(value);
  }
  /**
   * @dartParam value double
   * @dartParamOrigin value explicit
   */
  static _dart_7b9586d3cedbce5e_internal(value: number): SourceTreeSliverIndentationType {
    return _dartTemporary0(SourceTreeSliverIndentationType, value);
  }
}
protect(SourceTreeSliverIndentationType, ['standard', 'none']);
function _dartTemporary0(
  _dartTemporary2: typeof SourceTreeSliverIndentationType,
  value: number,
): SourceTreeSliverIndentationType {
  const _dartTemporary1: InstanceType<typeof Object> & {
    _dart_7b9586d3cedbce5e_value: number;
  } = Reflect.construct(
    Object,
    [] satisfies ConstructorParameters<typeof Object>,
    _dartTemporary2,
  ) as InstanceType<typeof Object> & {
    _dart_7b9586d3cedbce5e_value: number;
  };
  /**
   * @dartType double
   * @dartTypeOrigin inferred
   */
  const _initialField0 = value;
  _dartTemporary1._dart_7b9586d3cedbce5e_value = _initialField0;
  protect(_dartTemporary1, ['_dart_7b9586d3cedbce5e_value']);
  return _dartTemporary1 as SourceTreeSliverIndentationType;
}
export class SourceRenderTreeSliver extends TreeRenderHost {
  /**
   * @dartType Map<UniqueKey, ({int fromIndex, int toIndex, double value})>
   * @dartTypeOrigin explicit
   */
  _dart_7b9586d3cedbce5e_activeAnimations: DartMap<UniqueKey, TreeSliverNodesAnimation>;
  /**
   * @dartType double
   * @dartTypeOrigin explicit
   */
  _dart_7b9586d3cedbce5e_indentation: number;
  /**
   * @dartType Map<int, UniqueKey>
   * @dartTypeOrigin explicit
   */
  readonly _dart_7b9586d3cedbce5e_animationLeadingIndices: DartMap<DartInt, UniqueKey>;
  /**
   * @dartType Map<UniqueKey, double>
   * @dartTypeOrigin explicit
   */
  readonly _dart_7b9586d3cedbce5e_animationOffsets: DartMap<UniqueKey, DartDouble>;
  readonly _dart_7b9586d3cedbce5e_clipHandles: DartMap<UniqueKey, LayerHandle<ClipRectLayer>>;
  /**
   * @dartParam itemExtentBuilder double? Function(int, SliverLayoutDimensions)
   * @dartParamOrigin itemExtentBuilder inferred
   * @dartParam activeAnimations Map<UniqueKey, ({int fromIndex, int toIndex, double value})>
   * @dartParamOrigin activeAnimations inferred
   * @dartParam indentation double
   * @dartParamOrigin indentation inferred
   */
  constructor({
    childManager,
    itemExtentBuilder,
    activeAnimations,
    indentation,
  }: {
    readonly childManager: RenderSliverBoxChildManager;
    readonly itemExtentBuilder: (
      argument0: number,
      argument1: SliverLayoutDimensions,
    ) => number | null;
    readonly activeAnimations: DartMap<UniqueKey, TreeSliverNodesAnimation>;
    readonly indentation: number;
  }) {
    /**
     * @dartType Map<int, UniqueKey>
     * @dartTypeOrigin inferred
     */
    const _initialField0 = (() => {
      const _dartTemporary3 = treeIndexKeyMap();
      return _dartTemporary3;
    })();
    /**
     * @dartType Map<UniqueKey, double>
     * @dartTypeOrigin inferred
     */
    const _initialField1 = (() => {
      const _dartTemporary4 = treeKeyOffsetMap();
      return _dartTemporary4;
    })();
    const _initialField2 = (() => {
      const _dartTemporary5 = treeKeyClipMap();
      return _dartTemporary5;
    })();
    /**
     * @dartType Map<UniqueKey, ({int fromIndex, int toIndex, double value})>
     * @dartTypeOrigin inferred
     */
    const _initialField3 = activeAnimations;
    /**
     * @dartType double
     * @dartTypeOrigin inferred
     */
    const _initialField4 = indentation;
    super({ childManager: childManager, itemExtentBuilder: itemExtentBuilder });
    this._dart_7b9586d3cedbce5e_activeAnimations = _initialField3;
    this._dart_7b9586d3cedbce5e_indentation = _initialField4;
    this._dart_7b9586d3cedbce5e_animationLeadingIndices = _initialField0;
    this._dart_7b9586d3cedbce5e_animationOffsets = _initialField1;
    this._dart_7b9586d3cedbce5e_clipHandles = _initialField2;
    protect(this, [
      '_dart_7b9586d3cedbce5e_animationLeadingIndices',
      '_dart_7b9586d3cedbce5e_animationOffsets',
      '_dart_7b9586d3cedbce5e_clipHandles',
    ]);
  }
  /**
   * @dartReturn Map<UniqueKey, ({int fromIndex, int toIndex, double value})>
   * @dartReturnOrigin explicit
   */
  get activeAnimations(): DartMap<UniqueKey, TreeSliverNodesAnimation> {
    return this._dart_7b9586d3cedbce5e_activeAnimations;
  }
  /**
   * @dartParam value Map<UniqueKey, ({int fromIndex, int toIndex, double value})>
   * @dartParamOrigin value explicit
   */
  set activeAnimations(value: DartMap<UniqueKey, TreeSliverNodesAnimation>) {
    if (this._dart_7b9586d3cedbce5e_activeAnimations === value) {
      return;
    }
    this._dart_7b9586d3cedbce5e_activeAnimations = value;
    this.markNeedsLayout();
  }
  /**
   * @dartReturn double
   * @dartReturnOrigin explicit
   */
  get indentation(): number {
    return this._dart_7b9586d3cedbce5e_indentation;
  }
  /**
   * @dartParam value double
   * @dartParamOrigin value explicit
   */
  set indentation(value: number) {
    if (this._dart_7b9586d3cedbce5e_indentation === value) {
      return;
    }
    if (FoundationBuildMode.debug)
      invariant(this.indentation >= 0, 'generated-source-assert', 'Pinned Dart assertion failed');
    this._dart_7b9586d3cedbce5e_indentation = value;
    this.markNeedsLayout();
  }
  _dart_7b9586d3cedbce5e_updateAnimationCache(): LayoutResult<void> {
    this._dart_7b9586d3cedbce5e_animationLeadingIndices.clear();
    this._dart_7b9586d3cedbce5e_activeAnimations.forEach(
      (key: UniqueKey, animation: TreeSliverNodesAnimation): void => {
        (() => {
          const _dartTemporary8 = this._dart_7b9586d3cedbce5e_animationLeadingIndices;
          const _dartTemporary6 = boxSourceDartInt(
            checkedInteger(
              checkedInteger(
                castSourceDartInt(
                  dartNamedRecordRead(animation, 'fromIndex', 0, ['fromIndex', 'toIndex', 'value']),
                ),
              ) - 1,
            ),
          );
          const _dartTemporary7 = key;
          dartMapWrite(_dartTemporary8, _dartTemporary6, _dartTemporary7);
          return _dartTemporary7;
        })();
      },
    );
    treeMapRemoveWhere(
      this._dart_7b9586d3cedbce5e_animationOffsets,
      (key: UniqueKey, _dartTemporary9: DartDouble): boolean => {
        /**
         * @dartType double
         * @dartTypeOrigin inferred
         */
        let _: number = castSourceDartDouble(_dartTemporary9);
        return !this._dart_7b9586d3cedbce5e_activeAnimations.keys.contains(key);
      },
    );
    treeMapRemoveWhere(
      this._dart_7b9586d3cedbce5e_clipHandles,
      (key: UniqueKey, handle: LayerHandle<ClipRectLayer>): boolean => {
        if (!this._dart_7b9586d3cedbce5e_activeAnimations.keys.contains(key)) {
          handle.layer = null;
          return true;
        }
        return false;
      },
    );
  }
  override setupParentData(child: RenderBox): void {
    if (!isWheelBox(child)) throw new TypeError('Invalid covariant argument: child');
    if (!isTreeParentData(child.parentData)) {
      child.parentData = new SourceTreeSliverNodeParentData();
    }
  }
  override dispose(): void {
    treeMapRemoveWhere(
      this._dart_7b9586d3cedbce5e_clipHandles,
      (key: UniqueKey, handle: LayerHandle<ClipRectLayer>): boolean => {
        handle.layer = null;
        return true;
      },
    );
    super.dispose();
  }
  override performLayout(): LayoutResult<void> {
    const parentPerformLayout = super.performLayout.bind(this);
    return layoutSteps(this, function* () {
      if (FoundationBuildMode.debug)
        invariant(
          this.constraints.axisDirection === AxisDirection.down,
          'generated-source-assert',
          `TreeSliver is only supported in Viewports with an AxisDirection.down. The current axis direction is: ${treeAxisString(this.constraints.axisDirection)}.`,
        );
      yield* readLayout(this._dart_7b9586d3cedbce5e_updateAnimationCache());
      yield* readLayout(parentPerformLayout());
      yield* readLayout(this.prepareTreeClips());
    });
  }

  protected get cumulativeTreeTravel(): boolean {
    return true;
  }
  protected animationRange(key: UniqueKey) {
    const entry = this.activeAnimations.get(key)!;
    return {
      from: castSourceDartInt(
        dartNamedRecordRead(entry, 'fromIndex', 0, ['fromIndex', 'toIndex', 'value']),
      ),
      to: castSourceDartInt(
        dartNamedRecordRead(entry, 'toIndex', 0, ['fromIndex', 'toIndex', 'value']),
      ),
      value: castSourceDartDouble(
        dartNamedRecordRead(entry, 'value', 0, ['fromIndex', 'toIndex', 'value']),
      ),
    };
  }
  protected captureTreeDistance(
    key: UniqueKey,
    position: number,
    prefix?: number[],
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const range = this.animationRange(key);
      const scroll = this.constraints.scrollOffset,
        cache = this.constraints.remainingCacheExtent;
      const session = this.requiredLayoutSession;
      let step = yield* readLayout(
        session.treeDistanceStep({ position, total: 0, extent: 0, scroll, cache }),
      );
      for (let index = range.from; index <= range.to && step.more; index++) {
        const extent = this.itemExtentBuilder(index, this.layoutDimensions);
        if (extent === null) throw new TypeError('Missing animated tree item extent');
        step = yield* readLayout(
          session.treeDistanceStep({
            position: step.position,
            total: step.total,
            extent,
            scroll,
            cache,
          }),
        );
        prefix?.push(step.total);
      }
      return step.total;
    });
  }
  _dart_7b9586d3cedbce5e_computeAnimationOffsetFor(
    key: UniqueKey,
    position: number,
  ): LayoutResult<void> {
    return afterLayout(this.captureTreeDistance(key, position), (total) => {
      this._dart_7b9586d3cedbce5e_animationOffsets.set(key, boxSourceDartDouble(total));
    });
  }
  private measuredTreeRow(
    index: number,
    extent: number,
    position: number | null,
  ): LayoutResult<AnimatedRow> {
    return layoutSteps(this, function* () {
      const key = this._dart_7b9586d3cedbce5e_animationLeadingIndices.get(boxSourceDartInt(index));
      if (key === null) return { extent, distance: 0, value: 1 };
      if (position !== null && this._dart_7b9586d3cedbce5e_animationOffsets.get(key) === null)
        yield* readLayout(this._dart_7b9586d3cedbce5e_computeAnimationOffsetFor(key, position));
      const distance = this._dart_7b9586d3cedbce5e_animationOffsets.get(key);
      if (distance === null) throw new Error('Missing animated tree travel distance');
      return {
        extent,
        distance: castSourceDartDouble(distance),
        value: this.animationRange(key).value,
      };
    });
  }
  override getMinChildIndexForScrollOffset(
    scrollOffset: number,
    _itemExtent: number,
  ): LayoutResult<number> {
    return this._dart_7b9586d3cedbce5e_getChildIndexForScrollOffset(scrollOffset);
  }
  override getMaxChildIndexForScrollOffset(
    scrollOffset: number,
    _itemExtent: number,
  ): LayoutResult<number> {
    return this._dart_7b9586d3cedbce5e_getChildIndexForScrollOffset(scrollOffset);
  }
  _dart_7b9586d3cedbce5e_getChildIndexForScrollOffset(target: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (target === 0) return 0;
      const count = this.childManager.estimatedChildCount;
      let index = 0,
        position = 0,
        collapsed = 0;
      while (position < target && (count === null || index < count)) {
        if (!this.cumulativeTreeTravel)
          invariant(
            index < 1_000_000,
            'tree-extent-query-budget',
            'Tree extent lookup exceeded the Core varied-extent query budget',
          );
        const extent = this.itemExtentBuilder(index, this.layoutDimensions);
        if (extent === null) break;
        const row = yield* readLayout(this.measuredTreeRow(index, extent, position));
        const step = yield* readLayout(
          this.requiredLayoutSession.treeRankStep({
            position,
            collapsed,
            target,
            row,
            source: this.cumulativeTreeTravel,
          }),
        );
        index++;
        position = step.position;
        collapsed = step.collapsed;
        if (!step.more) break;
      }
      return this.cumulativeTreeTravel ? index - 1 : Math.max(0, index - 1);
    });
  }
  override indexToLayoutOffset(_itemExtent: number, index: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      checkedInteger(index);
      const count = this.childManager.estimatedChildCount;
      let cursor = { position: 0, collapsed: 0, offset: 0 },
        rows: AnimatedRow[] = [];
      const advance = () =>
        this.requiredLayoutSession.treeRowOffset({
          position: cursor.position,
          collapsed: cursor.collapsed,
          rows,
        });
      for (let i = 0; i < index && (count === null || i < count); i++) {
        const extent = this.itemExtentBuilder(i, this.layoutDimensions);
        if (extent === null) break;
        rows.push(yield* readLayout(this.measuredTreeRow(i, extent, null)));
        if (rows.length === 128) {
          cursor = yield* readLayout(advance());
          rows = [];
        }
      }
      if (rows.length) cursor = yield* readLayout(advance());
      return cursor.offset;
    });
  }

  private readonly clipGeometry = new PublishedLayoutValue<ReadonlyMap<number, TreeClipEdge>>(
    new Map(),
  );
  protected readonly paintedParents = new PublishedLayoutValue<ReadonlyMap<number, UniqueKey>>(
    new Map(),
  );
  protected readonly paintedRange = new PublishedLayoutValue<
    { first: number; last: number } | undefined
  >(undefined);
  protected clipRowIndices(_first: number, _last: number): number[] {
    return [...this._dart_7b9586d3cedbce5e_animationLeadingIndices.keys].map(castSourceDartInt);
  }
  protected paintRowEdge(index: number): TreeClipEdge {
    const edge = this.clipGeometry.value.get(index);
    if (!edge) throw new Error('Tree clip has no published row edge');
    return edge;
  }
  private prepareTreeClips(): LayoutResult<void> {
    return layoutSteps(this, function* () {
      const range =
        this.firstChild && this.lastChild
          ? { first: this.indexOf(this.firstChild), last: this.indexOf(this.lastChild) }
          : undefined;
      this.paintedRange.value = range;
      const parents = new Map<number, UniqueKey>();
      if (range)
        for (const key of this._dart_7b9586d3cedbce5e_animationLeadingIndices.keys) {
          const value = this._dart_7b9586d3cedbce5e_animationLeadingIndices.get(key);
          if (value) parents.set(castSourceDartInt(key), value);
        }
      this.paintedParents.value = parents;
      if (!this.firstChild || !this.lastChild || this.activeAnimations.isEmpty) {
        if (this.clipGeometry.value.size) this.clipGeometry.value = new Map();
        return;
      }
      const last = this.indexOf(this.lastChild);
      const indices = new Set(this.clipRowIndices(this.indexOf(this.firstChild), last));
      if (!indices.size) {
        this.clipGeometry.value = new Map();
        return;
      }
      indices.add(last);
      const rows = [];
      for (const index of indices) {
        const offset = yield* readLayout(this.indexToLayoutOffset(0, index));
        const extent = this.itemExtentBuilder(index, this.layoutDimensions);
        if (extent === null) throw new Error('Missing animated tree clip extent');
        rows.push({ index, offset, extent });
      }
      const ranges = [...this.activeAnimations.keys].map((key) => this.animationRange(key));
      const edges = yield* readLayout(this.requiredLayoutSession.treeClipEdges({ rows, ranges }));
      this.clipGeometry.value = new Map(edges.map((edge) => [edge.index, edge]));
    });
  }
  override sourcePaint(context: PaintingContext, offset: Offset): void {
    if (this.firstChild === null) {
      return;
    }
    let nextChild: RenderBox | null = this.firstChild;
    /**
     * @dartType void Function(int, RenderBox?, PaintingContext, Offset)
     * @dartTypeOrigin explicit
     */
    const paintUpTo: (
      argument0: number,
      argument1: RenderBox | null,
      argument2: PaintingContext,
      argument3: Offset,
    ) => void = (
      index: number,
      startWith: RenderBox | null,
      context: PaintingContext,
      offset: Offset,
    ): void => {
      checkedInteger(index);
      let child: RenderBox | null = startWith;
      while (
        child !== null &&
        checkedInteger(this.indexOf(child as RenderBox)) <= checkedInteger(index)
      ) {
        /**
         * @dartType double
         * @dartTypeOrigin explicit
         */
        const mainAxisDelta: number = this.childMainAxisPosition(child as RenderBox);
        const parentData: SourceTreeSliverNodeParentData = castTreeParentData(
          (() => {
            const _dartTemporary33 = (child as RenderBox).parentData;
            if (_dartTemporary33 === null)
              throw new TypeError('Null check operator used on a null value');
            return _dartTemporary33!;
          })(),
        );
        const childOffset: Offset = new Offset(
          checkedInteger(parentData.depth) * this.indentation,
          (() => {
            const _dartTemporary34 = parentData.layoutOffset;
            if (_dartTemporary34 === null)
              throw new TypeError('Null check operator used on a null value');
            return _dartTemporary34!;
          })() - this.constraints.scrollOffset,
        ).add(offset);
        if (
          mainAxisDelta < this.constraints.remainingPaintExtent &&
          mainAxisDelta + this.paintExtentOf(child as RenderBox) > 0
        ) {
          wheelPaintChild(context, child as RenderBox, childOffset);
        }
        child = this.childAfter(child as RenderBox);
      }
      nextChild = child;
    };
    if (!this.paintedParents.value.size) {
      paintUpTo(
        checkedInteger(
          this.indexOf(
            (() => {
              const _dartTemporary35 = this.lastChild;
              if (_dartTemporary35 === null)
                throw new TypeError('Null check operator used on a null value');
              return _dartTemporary35!;
            })(),
          ),
        ),
        this.firstChild,
        context,
        offset,
      );
      return;
    }
    /**
     * @dartType int
     * @dartTypeOrigin explicit
     */
    let leadingIndex: number = checkedInteger(
      this.indexOf(
        (() => {
          const _dartTemporary36 = this.firstChild;
          if (_dartTemporary36 === null)
            throw new TypeError('Null check operator used on a null value');
          return _dartTemporary36!;
        })(),
      ),
    );
    /**
     * @dartType List<int>
     * @dartTypeOrigin explicit
     */
    const animationIndices: DartMutableList<DartInt> = (() => {
      const _dartTemporary37 = treePaintAnimationIndices(
        [...this.paintedParents.value.keys()].map((value) => boxSourceDartInt(value)),
      );
      treeSortIndices(_dartTemporary37);
      return _dartTemporary37;
    })();
    /**
     * @dartType List<({int leadingIndex, int trailingIndex})>
     * @dartTypeOrigin inferred
     */
    const paintSegments: DartMutableList<_PaintSegment> = [];
    while (treeListNotEmpty(animationIndices)) {
      /**
       * @dartType int
       * @dartTypeOrigin explicit
       */
      const trailingIndex: number = checkedInteger(
        castSourceDartInt(treeListRemoveAt(animationIndices, 0)),
      );
      treeListAdd(
        paintSegments,
        dartNamedRecord<
          [],
          {
            readonly 'leadingIndex': DartInt;
            readonly 'trailingIndex': DartInt;
          }
        >(
          0,
          ['leadingIndex', 'trailingIndex'],
          [
            ['leadingIndex', boxSourceDartInt(checkedInteger(leadingIndex))] as const,
            ['trailingIndex', boxSourceDartInt(checkedInteger(trailingIndex))] as const,
          ],
        ),
      );
      checkedInteger((leadingIndex = checkedInteger(checkedInteger(trailingIndex) + 1)));
    }
    treeListAdd(
      paintSegments,
      dartNamedRecord<
        [],
        {
          readonly 'leadingIndex': DartInt;
          readonly 'trailingIndex': DartInt;
        }
      >(
        0,
        ['leadingIndex', 'trailingIndex'],
        [
          ['leadingIndex', boxSourceDartInt(checkedInteger(leadingIndex))] as const,
          [
            'trailingIndex',
            boxSourceDartInt(
              checkedInteger(
                this.indexOf(
                  (() => {
                    const _dartTemporary38 = this.lastChild;
                    if (_dartTemporary38 === null)
                      throw new TypeError('Null check operator used on a null value');
                    return _dartTemporary38!;
                  })(),
                ),
              ),
            ),
          ] as const,
        ],
      ),
    );
    paintUpTo(
      checkedInteger(
        castSourceDartInt(
          dartNamedRecordRead(treeListRemoveAt(paintSegments, 0), 'trailingIndex', 0, [
            'leadingIndex',
            'trailingIndex',
          ]),
        ),
      ),
      nextChild,
      context,
      offset,
    );
    while (treeListNotEmpty(paintSegments)) {
      /**
       * @dartType ({int leadingIndex, int trailingIndex})
       * @dartTypeOrigin explicit
       */
      const segment: _PaintSegment = treeListRemoveAt(paintSegments, 0);
      /**
       * @dartType int
       * @dartTypeOrigin explicit
       */
      const parentIndex: number = checkedInteger(
        castSourceDartInt(
          maxSourceDartNum(
            boxSourceDartInt(
              checkedInteger(
                checkedInteger(
                  castSourceDartInt(
                    dartNamedRecordRead(segment, 'leadingIndex', 0, [
                      'leadingIndex',
                      'trailingIndex',
                    ]),
                  ),
                ) - 1,
              ),
            ),
            boxSourceDartInt(0),
          ),
        ),
      );
      /**
       * @dartType double
       * @dartTypeOrigin explicit
       */
      const leadingOffset = this.paintRowEdge(parentIndex).end;
      const trailingIndex = castSourceDartInt(
        dartNamedRecordRead(segment, 'trailingIndex', 0, ['leadingIndex', 'trailingIndex']),
      );
      const trailingOffset = this.paintRowEdge(trailingIndex).end;
      const rect: Rect = Rect.fromPoints(
        new Offset(0, leadingOffset),
        new Offset(this.constraints.crossAxisExtent, trailingOffset),
      );
      const key: UniqueKey = (() => {
        const _dartTemporary41 = this.paintedParents.value.get(parentIndex) ?? null;
        if (_dartTemporary41 === null)
          throw new TypeError('Null check operator used on a null value');
        return _dartTemporary41!;
      })();
      (() => {
        const _dartTemporary45 = this._dart_7b9586d3cedbce5e_clipHandles;
        const _dartTemporary42 = key;
        const _dartTemporary43 = dartMapRead(_dartTemporary45, _dartTemporary42);
        if (_dartTemporary43 !== null) return _dartTemporary43;
        const _dartTemporary44 = treeClipHandle();
        dartMapWrite(_dartTemporary45, _dartTemporary42, _dartTemporary44);
        return _dartTemporary44;
      })();
      (() => {
        const _dartTemporary46 = dartMapRead(this._dart_7b9586d3cedbce5e_clipHandles, key);
        if (_dartTemporary46 === null)
          throw new TypeError('Null check operator used on a null value');
        return _dartTemporary46!;
      })().layer = treePushClipRect(
        context,
        this.needsCompositing,
        offset,
        rect,
        (context: PaintingContext, offset: Offset): void => {
          paintUpTo(
            checkedInteger(
              castSourceDartInt(
                dartNamedRecordRead(segment, 'trailingIndex', 0, ['leadingIndex', 'trailingIndex']),
              ),
            ),
            nextChild,
            context,
            offset,
          );
        },
        {
          oldLayer: (() => {
            const _dartTemporary47 = dartMapRead(this._dart_7b9586d3cedbce5e_clipHandles, key);
            if (_dartTemporary47 === null)
              throw new TypeError('Null check operator used on a null value');
            return _dartTemporary47!;
          })().layer,
        },
      );
    }
  }
}
/**
 * @dartType ({int fromIndex, int toIndex, double value})
 * @dartTypeOrigin explicit
 */
export type TreeSliverNodesAnimation = DartNamedRecord<
  [],
  {
    /**
     * @dartType int
     * @dartTypeOrigin explicit
     */
    readonly 'fromIndex': DartInt;
    /**
     * @dartType int
     * @dartTypeOrigin explicit
     */
    readonly 'toIndex': DartInt;
    /**
     * @dartType double
     * @dartTypeOrigin explicit
     */
    readonly 'value': DartDouble;
  }
>;
/**
 * @dartType ({int leadingIndex, int trailingIndex})
 * @dartTypeOrigin explicit
 */
export type _PaintSegment = DartNamedRecord<
  [],
  {
    /**
     * @dartType int
     * @dartTypeOrigin explicit
     */
    readonly 'leadingIndex': DartInt;
    /**
     * @dartType int
     * @dartTypeOrigin explicit
     */
    readonly 'trailingIndex': DartInt;
  }
>;

export function isTreeParentData(value: unknown): value is SourceTreeSliverNodeParentData {
  return value instanceof SourceTreeSliverNodeParentData;
}
export function castTreeParentData(value: unknown): SourceTreeSliverNodeParentData {
  if (!isTreeParentData(value)) throw new TypeError('Expected actual source tree parent data');
  return value;
}
