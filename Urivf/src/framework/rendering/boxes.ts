// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
import {
  managedBoxLayout,
  registerTaffyBox,
  singleBoxLayout,
  singlePlacement,
  taffyBounds,
  taffyRule,
} from './taffy-tree.ts';
import { measureFlex } from './taffy-flex.ts';
import { layoutMeasurements } from '../../hosting/taffy.ts';
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { PublishedLayoutValue } from './layout-context.ts';
import { invariant } from '../../foundation/errors.ts';
import { assertOutsideRenderPaint } from './phase.ts';
import type { Size, Insets, TransformMatrix, Offset } from '../../ui/geometry.ts';
import {
  captureTransform,
  fullTransform,
  multiply,
  translate,
  identity,
  inversePaintTransform,
  transform,
  inverse,
} from '../../ui/geometry.ts';
import type { Rect } from '../../ui/types.ts';
import type { ResourceId, TextLayout } from '../../ui/types.ts';
import { BoxConstraints } from './constraints.ts';
import { RenderBox, ContainerBoxParentData } from './object.ts';
import { RenderObject } from './object.ts';
import type { TextBaseline, HitTestEntry } from './object.ts';
import type { PaintingContext } from '../painting/context.ts';
import type { TextPainter } from '../painting/text-painter.ts';
import type { ParagraphLayoutOptions } from './paragraph-overflow.ts';
import { Alignment, AlignmentDirectional, AlignmentGeometry } from '../painting/alignment.ts';
import { Offset as OffsetValue } from '../../ui/offset.ts';
import { Rect as RectValue } from '../../ui/rect.ts';
import { TextPosition } from '../../ui/text-position.ts';
import { TextRange } from '../../ui/text-range.ts';
import { TextSelection } from '../../services/text-editing.ts';
import type { TextBox, BoxHeightStyle, BoxWidthStyle } from '../../ui/text-box.ts';
import type { Selectable, SelectionRegistrar } from './selection.ts';
import { SelectableParagraphFragment } from './paragraph-fragment.ts';
import type { Clip } from '../../ui/clip.ts';
import { Paint } from '../../ui/paint.ts';
import { ImageFilter } from '../../ui/image-filter.ts';
import type { FilterQuality } from '../../ui/paint-effects-data.ts';
import { ImageFilterLayer, LayerHandle } from './layer.ts';
import { RenderShiftedBox, RenderAligningShiftedBox } from './shifted-box.ts';
import type { RenderAligningShiftedBoxOptions } from './shifted-box.ts';
import { EdgeInsets, EdgeInsetsGeometry } from '../painting/edge-insets.ts';
import { Decoration } from '../painting/decoration.ts';
import type { BoxPainter, DecorationPosition } from '../painting/decoration.ts';
import { BoxDecoration } from '../painting/box-decoration.ts';
import { BorderRadius } from '../painting/border-radius.ts';
import { ImageConfiguration } from '../painting/image-configuration.ts';
import { valueEquals } from '../painting/value-equality.ts';
import type { StackSlot, FlexPolicy, ChildMeasurement } from '../../hosting/taffy.generated.ts';
export class RenderProxyBox extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderProxyBox';
  static {
    registerTaffyBox(this.prototype, () => ({}));
  }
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
  protected computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return afterLayout(this.child?.getMinIntrinsicWidth(height), (value) => value ?? 0);
  }
  protected computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return afterLayout(this.child?.getMaxIntrinsicWidth(height), (value) => value ?? 0);
  }
  protected computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return afterLayout(this.child?.getMinIntrinsicHeight(width), (value) => value ?? 0);
  }
  protected computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return afterLayout(this.child?.getMaxIntrinsicHeight(width), (value) => value ?? 0);
  }
  protected computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return singleBoxLayout(this, this.child, constraints, true, this.layoutSession, {});
  }
  protected computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return afterLayout(this.child?.getDryBaseline(constraints, baseline), (value) => value ?? null);
  }
  protected computeDistanceToActualBaseline(baseline: TextBaseline): LayoutResult<number | null> {
    return afterLayout(this.child?.getDistanceToActualBaseline(baseline), (value) => value ?? null);
  }
  protected performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return singleBoxLayout(this, this.child, constraints, false, this.layoutSession, {});
  }
}
export class RenderConstrainedBox extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderConstrainedBox';
  static {
    registerTaffyBox(this.prototype, (node) => ({ constrained: taffyBounds(node.extra) }));
  }
  private extra: BoxConstraints;
  constructor(additional: BoxConstraints = new BoxConstraints(), child?: RenderBox<RenderObject>) {
    super(child);
    additional.debugAssertIsValid();
    this.extra = additional;
  }
  get additionalConstraints(): BoxConstraints {
    return this.extra;
  }
  set additionalConstraints(value: BoxConstraints) {
    this.assertCanMutateLayoutProperty();
    value.debugAssertIsValid();
    if (this.extra.equals(value)) return;
    this.extra = value;
    this.markNeedsLayout();
  }
  get additional(): BoxConstraints {
    return this.additionalConstraints;
  }
  set additional(value: BoxConstraints) {
    this.assertCanMutateLayoutProperty();
    this.additionalConstraints = value;
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    const parentComputeMinIntrinsicWidth = super.computeMinIntrinsicWidth.bind(this);
    return layoutSteps(this, function* () {
      if (this.extra.hasBoundedWidth && this.extra.hasTightWidth) return this.extra.minWidth;
      const width = yield* readLayout(parentComputeMinIntrinsicWidth(height));
      return this.extra.hasInfiniteWidth ? width : this.extra.constrainWidth(width);
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicWidth = super.computeMaxIntrinsicWidth.bind(this);
    return layoutSteps(this, function* () {
      if (this.extra.hasBoundedWidth && this.extra.hasTightWidth) return this.extra.minWidth;
      const width = yield* readLayout(parentComputeMaxIntrinsicWidth(height));
      return this.extra.hasInfiniteWidth ? width : this.extra.constrainWidth(width);
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    const parentComputeMinIntrinsicHeight = super.computeMinIntrinsicHeight.bind(this);
    return layoutSteps(this, function* () {
      if (this.extra.hasBoundedHeight && this.extra.hasTightHeight) return this.extra.minHeight;
      const height = yield* readLayout(parentComputeMinIntrinsicHeight(width));
      return this.extra.hasInfiniteHeight ? height : this.extra.constrainHeight(height);
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicHeight = super.computeMaxIntrinsicHeight.bind(this);
    return layoutSteps(this, function* () {
      if (this.extra.hasBoundedHeight && this.extra.hasTightHeight) return this.extra.minHeight;
      const height = yield* readLayout(parentComputeMaxIntrinsicHeight(width));
      return this.extra.hasInfiniteHeight ? height : this.extra.constrainHeight(height);
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return singleBoxLayout(this, this.child, constraints, true, this.layoutSession, {
      constrained: taffyBounds(this.extra),
    });
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return super.computeDryBaseline(this.extra.enforce(constraints), baseline);
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return singleBoxLayout(this, this.child, constraints, false, this.layoutSession, {
      constrained: taffyBounds(this.extra),
    });
  }
}
export class RenderPadding extends RenderShiftedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderPadding';
  static {
    registerTaffyBox(this.prototype, (node) => {
      const { left, top, right, bottom } = node._resolvedPadding;
      return { padding: { left, top, right, bottom } };
    });
  }
  private _padding: EdgeInsetsGeometry;
  private _textDirection: 'ltr' | 'rtl' | null;
  private _resolvedPaddingCache: EdgeInsets | undefined;
  constructor(
    padding: Insets | EdgeInsetsGeometry,
    child?: RenderBox<RenderObject>,
    textDirection: 'ltr' | 'rtl' | null = null,
  ) {
    const value =
      padding instanceof EdgeInsetsGeometry
        ? padding
        : new EdgeInsets(padding.left, padding.top, padding.right, padding.bottom);
    invariant(value.isNonNegative, 'invalid-padding', 'Padding must be nonnegative');
    invariant(
      textDirection === null || textDirection === 'ltr' || textDirection === 'rtl',
      'invalid-text-direction',
      'Unknown padding text direction',
    );
    super(child);
    this._padding = value;
    this._textDirection = textDirection;
  }
  private get _resolvedPadding(): EdgeInsets {
    const value = (this._resolvedPaddingCache ??= this.padding.resolve(this.textDirection));
    invariant(
      [value.left, value.right, value.top, value.bottom].every(
        (edge) => Number.isFinite(edge) && edge >= 0,
      ),
      'invalid-padding',
      'Resolved padding must be finite and nonnegative',
    );
    return value;
  }
  private _markNeedResolution(): void {
    this._resolvedPaddingCache = undefined;
    this.markNeedsLayout();
  }
  get padding(): EdgeInsetsGeometry {
    return this._padding;
  }
  set padding(value: Insets | EdgeInsetsGeometry) {
    this.assertCanMutateLayoutProperty();
    const next =
      value instanceof EdgeInsetsGeometry
        ? value
        : new EdgeInsets(value.left, value.top, value.right, value.bottom);
    invariant(next.isNonNegative, 'invalid-padding', 'Padding must be nonnegative');
    if (this._padding.equals(next)) return;
    this._padding = next;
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
      'Unknown padding text direction',
    );
    if (this._textDirection === value) return;
    this._textDirection = value;
    this._markNeedResolution();
  }
  private paddingIntrinsic(
    horizontal: boolean,
    cross: number,
    query: (child: RenderBox<RenderObject>, extent: number) => LayoutResult<number>,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const padding = this._resolvedPadding;
      const addition = horizontal ? padding.horizontal : padding.vertical;
      if (!this.child) return addition;
      const session = this.requiredLayoutSession;
      const inner = yield* readLayout(
        session.paddedExtent({
          extent: cross,
          padding: horizontal ? padding.vertical : padding.horizontal,
          deflate: true,
        }),
      );
      const extent = yield* readLayout(query(this.child, inner));
      return session.paddedExtent({ extent, padding: addition, deflate: false });
    });
  }
  protected override computeMinIntrinsicWidth(h: number) {
    return this.paddingIntrinsic(true, h, (c, v) => c.getMinIntrinsicWidth(v));
  }
  protected override computeMaxIntrinsicWidth(h: number) {
    return this.paddingIntrinsic(true, h, (c, v) => c.getMaxIntrinsicWidth(v));
  }
  protected override computeMinIntrinsicHeight(w: number) {
    return this.paddingIntrinsic(false, w, (c, v) => c.getMinIntrinsicHeight(v));
  }
  protected override computeMaxIntrinsicHeight(w: number) {
    return this.paddingIntrinsic(false, w, (c, v) => c.getMaxIntrinsicHeight(v));
  }
  private layoutSize(constraints: BoxConstraints, dry: boolean): LayoutResult<Size> {
    return singleBoxLayout(this, this.child, constraints, dry, this.layoutSession, {
      padding: this._resolvedPadding,
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.layoutSize(constraints, false);
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.layoutSize(constraints, true);
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const child = this.child;
      if (!child) return null;
      const plan = yield* readLayout(
        singlePlacement(this.requiredLayoutSession, {
          bounds: taffyBounds(constraints),
          padding: this._resolvedPadding,
          constrained: null,
          child: null,
        }),
      );
      const b = plan.inner;
      const inner = new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
      const value = yield* readLayout(child.getDryBaseline(inner, baseline));
      return value === null
        ? null
        : this.requiredLayoutSession.positionedBaseline([
            { baseline: value, offset: plan.offset.y },
          ]);
    });
  }
}
export interface RenderPositionedBoxOptions extends RenderAligningShiftedBoxOptions {
  readonly widthFactor?: number | null;
  readonly heightFactor?: number | null;
  readonly shrink?: boolean;
}
export class RenderPositionedBox extends RenderAligningShiftedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderPositionedBox';
  static {
    registerTaffyBox(
      this.prototype,
      (node) => {
        const alignment = !node.child ? Alignment.center : node.resolvedAlignment;
        return {
          align: {
            width_factor: node.widthFactor ?? null,
            height_factor: node.heightFactor ?? null,
            shrink: node.shrink,
            x: alignment.x,
            y: alignment.y,
          },
        };
      },
      undefined,
      (node) => {
        const a = node.alignment;
        const proto = Object.getPrototypeOf(a);
        return (
          (proto === Alignment.prototype ||
            (proto === AlignmentDirectional.prototype && node.textDirection !== null)) &&
          !Object.hasOwn(a, 'resolve') &&
          !Object.hasOwn(a, 'alongOffset')
        );
      },
    );
  }
  private shrinkToChild: boolean;
  private factorX: number | undefined;
  private factorY: number | undefined;
  constructor(
    xOrOptions: number | RenderPositionedBoxOptions = 0,
    y = 0,
    shrink = false,
    widthFactor?: number,
    heightFactor?: number,
  ) {
    const options = typeof xOrOptions === 'number' ? undefined : xOrOptions;
    super(options ?? { alignment: new Alignment(xOrOptions as number, y) });
    if (!options)
      invariant(
        Number.isFinite(xOrOptions) && Number.isFinite(y),
        'invalid-alignment',
        'Alignment must be finite',
      );
    this.shrinkToChild = options?.shrink ?? shrink;
    this.factorX = options ? (options.widthFactor ?? undefined) : widthFactor;
    this.factorY = options ? (options.heightFactor ?? undefined) : heightFactor;
    this.checkFactor(this.factorX);
    this.checkFactor(this.factorY);
  }
  private checkFactor(value: number | undefined): void {
    invariant(
      value === undefined || (Number.isFinite(value) && value >= 0),
      'invalid-size-factor',
      'Size factor must be finite and nonnegative',
    );
  }
  get x(): number {
    return this.alignment.resolve(this.textDirection ?? 'ltr').x;
  }
  set x(value: number) {
    invariant(Number.isFinite(value), 'invalid-alignment', 'Alignment must be finite');
    this.alignment = new Alignment(value, this.y);
  }
  get y(): number {
    return this.alignment.resolve(this.textDirection ?? 'ltr').y;
  }
  set y(value: number) {
    invariant(Number.isFinite(value), 'invalid-alignment', 'Alignment must be finite');
    this.alignment = new Alignment(this.x, value);
  }
  get shrink(): boolean {
    return this.shrinkToChild;
  }
  set shrink(value: boolean) {
    this.assertCanMutateLayoutProperty();
    if (value !== this.shrinkToChild) {
      this.shrinkToChild = value;
      this.markNeedsLayout();
    }
  }
  get widthFactor(): number | undefined {
    return this.factorX;
  }
  set widthFactor(value: number | undefined) {
    this.assertCanMutateLayoutProperty();
    this.checkFactor(value);
    if (value !== this.factorX) {
      this.factorX = value;
      this.markNeedsLayout();
    }
  }
  get heightFactor(): number | undefined {
    return this.factorY;
  }
  set heightFactor(value: number | undefined) {
    this.assertCanMutateLayoutProperty();
    this.checkFactor(value);
    if (value !== this.factorY) {
      this.factorY = value;
      this.markNeedsLayout();
    }
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    const parentComputeMinIntrinsicWidth = super.computeMinIntrinsicWidth.bind(this);
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.scaleExtent({
        value: yield* readLayout(parentComputeMinIntrinsicWidth(height)),
        scale: this.factorX ?? 1,
        divide: false,
      });
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicWidth = super.computeMaxIntrinsicWidth.bind(this);
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.scaleExtent({
        value: yield* readLayout(parentComputeMaxIntrinsicWidth(height)),
        scale: this.factorX ?? 1,
        divide: false,
      });
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    const parentComputeMinIntrinsicHeight = super.computeMinIntrinsicHeight.bind(this);
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.scaleExtent({
        value: yield* readLayout(parentComputeMinIntrinsicHeight(width)),
        scale: this.factorY ?? 1,
        divide: false,
      });
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicHeight = super.computeMaxIntrinsicHeight.bind(this);
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.scaleExtent({
        value: yield* readLayout(parentComputeMaxIntrinsicHeight(width)),
        scale: this.factorY ?? 1,
        divide: false,
      });
    });
  }
  private layoutSize(constraints: BoxConstraints, dry: boolean): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const managed = managedBoxLayout(this, constraints, dry, this.requiredLayoutSession);
      if (managed !== undefined) return managed;
      const child = this.child,
        inner = constraints.loosen();
      let measured: Size = { width: 0, height: 0 };
      if (child) {
        if (dry) measured = yield* readLayout(child.getDryLayout(inner));
        else {
          yield* readLayout(child.layout(inner, { parentUsesSize: true }));
          measured = child.size;
        }
      }
      const size = yield* readLayout(
        this.requiredLayoutSession.alignSize({
          bounds: taffyBounds(constraints),
          child: measured,
          width_factor: this.factorX ?? (this.shrinkToChild ? 1 : null),
          height_factor: this.factorY ?? (this.shrinkToChild ? 1 : null),
        }),
      );
      if (child && !dry) {
        this.size = size;
        yield* readLayout(this.alignChild());
      }
      return size;
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.layoutSize(constraints, false);
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.layoutSize(constraints, true);
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const child = this.child;
      if (!child) return null;
      const inner = constraints.loosen(),
        value = yield* readLayout(child.getDryBaseline(inner, baseline));
      if (value === null) return null;
      const size = yield* readLayout(this.getDryLayout(constraints)),
        childSize = yield* readLayout(child.getDryLayout(inner));
      const offset = yield* readLayout(this.alignedOffset(size, childSize));
      return this.requiredLayoutSession.positionedBaseline([
        { baseline: value, offset: offset.dy },
      ]);
    });
  }
}
/** W5 constructor compatibility; new widgets use RenderPositionedBox. */
export class RenderAlign extends RenderPositionedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderAlign';
}
export interface SizingChildOptions {
  readonly child?: RenderBox<RenderObject>;
}
export interface RenderLimitedBoxOptions extends SizingChildOptions {
  readonly maxWidth?: number;
  readonly maxHeight?: number;
}
function nonnegative(value: number): void {
  invariant(
    typeof value === 'number' && value >= 0,
    'invalid-size-limit',
    'Size limits must be nonnegative',
  );
}
function ratio(value: number): void {
  invariant(
    typeof value === 'number' && value > 0 && Number.isFinite(value),
    'invalid-aspect-ratio',
    'Aspect ratio must be finite and positive',
  );
}
function step(value: number | null): void {
  invariant(
    value === null || (typeof value === 'number' && value > 0),
    'invalid-intrinsic-step',
    'Render intrinsic steps must be null or positive',
  );
}
function baselineType(value: TextBaseline): void {
  invariant(
    value === 'alphabetic' || value === 'ideographic',
    'invalid-baseline',
    'Unknown baseline',
  );
}
type ChildLayouter = (
  child: RenderBox<RenderObject>,
  constraints: BoxConstraints,
) => LayoutResult<Size>;
const dryChild: ChildLayouter = (child, constraints) => child.getDryLayout(constraints);
const wetChild: ChildLayouter = (child, constraints) => {
  return layoutSteps(undefined, function* () {
    yield* readLayout(child.layout(constraints, { parentUsesSize: true }));
    child.layoutOffset = { x: 0, y: 0 };
    return child.size;
  });
};

/** Limits only axes that arrive with an unbounded maximum. */
export class RenderLimitedBox extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderLimitedBox';
  static {
    registerTaffyBox(this.prototype, (node) => ({
      rule: taffyRule({
        limit: { width: node.maxWidth, height: node.maxHeight },
      }),
    }));
  }
  private _maxWidth: number;
  private _maxHeight: number;
  constructor(options?: RenderLimitedBoxOptions);
  constructor(maxWidth?: number, maxHeight?: number, child?: RenderBox<RenderObject>);
  constructor(
    value: number | RenderLimitedBoxOptions = Infinity,
    legacyHeight = Infinity,
    legacyChild?: RenderBox<RenderObject>,
  ) {
    const {
      child,
      maxWidth = Infinity,
      maxHeight = Infinity,
    } = typeof value === 'number'
      ? { maxWidth: value, maxHeight: legacyHeight, child: legacyChild }
      : value;
    nonnegative(maxWidth);
    nonnegative(maxHeight);
    super(child);
    this._maxWidth = maxWidth;
    this._maxHeight = maxHeight;
  }
  get maxWidth(): number {
    return this._maxWidth;
  }
  set maxWidth(value: number) {
    this.assertCanMutateLayoutProperty();
    nonnegative(value);
    if (this._maxWidth === value) return;
    this._maxWidth = value;
    this.markNeedsLayout();
  }
  get maxHeight(): number {
    return this._maxHeight;
  }
  set maxHeight(value: number) {
    this.assertCanMutateLayoutProperty();
    nonnegative(value);
    if (this._maxHeight === value) return;
    this._maxHeight = value;
    this.markNeedsLayout();
  }
  private _computeSize(c: BoxConstraints, layoutChild: ChildLayouter): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const b = yield* readLayout(
        this.requiredLayoutSession.limitBounds({
          bounds: taffyBounds(c),
          maximum: { width: this.maxWidth, height: this.maxHeight },
        }),
      );
      const inner = new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
      const natural = this.child
        ? yield* readLayout(layoutChild(this.child, inner))
        : inner.smallest;
      return layoutMeasurements(this.requiredLayoutSession).measuredSize({
        bounds: taffyBounds(c),
        natural,
      });
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    return (
      managedBoxLayout(this, c, true, this.requiredLayoutSession) ?? this._computeSize(c, dryChild)
    );
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return (
      managedBoxLayout(this, c, false, this.requiredLayoutSession) ?? this._computeSize(c, wetChild)
    );
  }
}

export interface RenderAspectRatioOptions extends SizingChildOptions {
  readonly aspectRatio: number;
}
export class RenderAspectRatio extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderAspectRatio';
  static {
    registerTaffyBox(this.prototype, (node) => ({
      rule: taffyRule({ aspect: node.aspectRatio }),
    }));
  }
  private _aspectRatio: number;
  constructor(options: RenderAspectRatioOptions);
  constructor(aspectRatio: number, child?: RenderBox<RenderObject>);
  constructor(value: number | RenderAspectRatioOptions, legacyChild?: RenderBox<RenderObject>) {
    const { child, aspectRatio } =
      typeof value === 'number' ? { aspectRatio: value, child: legacyChild } : value;
    ratio(aspectRatio);
    super(child);
    this._aspectRatio = aspectRatio;
  }
  get aspectRatio(): number {
    return this._aspectRatio;
  }
  set aspectRatio(value: number) {
    this.assertCanMutateLayoutProperty();
    ratio(value);
    if (this._aspectRatio === value) return;
    this._aspectRatio = value;
    this.markNeedsLayout();
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return Number.isFinite(height)
        ? this.requiredLayoutSession.scaleExtent({
            value: height,
            scale: this._aspectRatio,
            divide: false,
          })
        : ((yield* readLayout(this.child?.getMinIntrinsicWidth(height))) ?? 0);
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return Number.isFinite(height)
        ? this.requiredLayoutSession.scaleExtent({
            value: height,
            scale: this._aspectRatio,
            divide: false,
          })
        : ((yield* readLayout(this.child?.getMaxIntrinsicWidth(height))) ?? 0);
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return Number.isFinite(width)
        ? this.requiredLayoutSession.scaleExtent({
            value: width,
            scale: this._aspectRatio,
            divide: true,
          })
        : ((yield* readLayout(this.child?.getMinIntrinsicHeight(width))) ?? 0);
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return Number.isFinite(width)
        ? this.requiredLayoutSession.scaleExtent({
            value: width,
            scale: this._aspectRatio,
            divide: true,
          })
        : ((yield* readLayout(this.child?.getMaxIntrinsicHeight(width))) ?? 0);
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    c.debugAssertIsValid();
    return this.requiredLayoutSession.aspectSize({
      bounds: taffyBounds(c),
      ratio: this._aspectRatio,
    });
  }
  protected override computeDryBaseline(
    c: BoxConstraints,
    b: TextBaseline,
  ): LayoutResult<number | null> {
    return afterLayout(this.getDryLayout(c), (size) =>
      super.computeDryBaseline(BoxConstraints.tight(size), b),
    );
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const managed = managedBoxLayout(this, c, false, this.requiredLayoutSession);
      if (managed !== undefined) return managed;
      const size = yield* readLayout(this.getDryLayout(c));
      if (this.child) {
        yield* readLayout(this.child.layout(BoxConstraints.tight(size)));
        this.child.layoutOffset = { x: 0, y: 0 };
      }
      return size;
    });
  }
}

export interface RenderIntrinsicWidthOptions extends SizingChildOptions {
  readonly stepWidth?: number | null;
  readonly stepHeight?: number | null;
}
export class RenderIntrinsicWidth extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderIntrinsicWidth';
  private _stepWidth: number | null;
  private _stepHeight: number | null;
  constructor(options?: RenderIntrinsicWidthOptions);
  constructor(
    stepWidth?: number | null,
    stepHeight?: number | null,
    child?: RenderBox<RenderObject>,
  );
  constructor(
    value: number | null | RenderIntrinsicWidthOptions = null,
    legacyHeight: number | null = null,
    legacyChild?: RenderBox<RenderObject>,
  ) {
    const {
      child,
      stepWidth = null,
      stepHeight = null,
    } = typeof value === 'object' && value !== null
      ? value
      : { stepWidth: value, stepHeight: legacyHeight, child: legacyChild };
    step(stepWidth);
    step(stepHeight);
    super(child);
    this._stepWidth = stepWidth;
    this._stepHeight = stepHeight;
  }
  get stepWidth(): number | null {
    return this._stepWidth;
  }
  set stepWidth(value: number | null | undefined) {
    this.assertCanMutateLayoutProperty();
    value ??= null;
    step(value);
    if (this._stepWidth === value) return;
    this._stepWidth = value;
    this.markNeedsLayout();
  }
  get stepHeight(): number | null {
    return this._stepHeight;
  }
  set stepHeight(value: number | null | undefined) {
    this.assertCanMutateLayoutProperty();
    value ??= null;
    step(value);
    if (this._stepHeight === value) return;
    this._stepHeight = value;
    this.markNeedsLayout();
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.getMaxIntrinsicWidth(height);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.child
        ? yield* readLayout(
            this.requiredLayoutSession.intrinsicStep({
              input: yield* readLayout(this.child.getMaxIntrinsicWidth(height)),
              step: this._stepWidth,
            }),
          )
        : 0;
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (!this.child) return 0;
      if (!Number.isFinite(width)) width = yield* readLayout(this.getMaxIntrinsicWidth(Infinity));
      invariant(
        Number.isFinite(width),
        'nonfinite-intrinsic-width',
        'Intrinsic width must be finite',
      );
      return yield* readLayout(
        this.requiredLayoutSession.intrinsicStep({
          input: yield* readLayout(this.child.getMinIntrinsicHeight(width)),
          step: this._stepHeight,
        }),
      );
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (!this.child) return 0;
      if (!Number.isFinite(width)) width = yield* readLayout(this.getMaxIntrinsicWidth(Infinity));
      invariant(
        Number.isFinite(width),
        'nonfinite-intrinsic-width',
        'Intrinsic width must be finite',
      );
      return yield* readLayout(
        this.requiredLayoutSession.intrinsicStep({
          input: yield* readLayout(this.child.getMaxIntrinsicHeight(width)),
          step: this._stepHeight,
        }),
      );
    });
  }
  private _childConstraints(
    child: RenderBox<RenderObject>,
    c: BoxConstraints,
  ): LayoutResult<BoxConstraints> {
    return layoutSteps(this, function* () {
      return c.tighten(
        c.hasTightWidth
          ? null
          : yield* readLayout(
              this.requiredLayoutSession.intrinsicStep({
                input: yield* readLayout(child.getMaxIntrinsicWidth(c.maxHeight)),
                step: this._stepWidth,
              }),
            ),
        this.stepHeight === null
          ? null
          : yield* readLayout(
              this.requiredLayoutSession.intrinsicStep({
                input: yield* readLayout(child.getMaxIntrinsicHeight(c.maxWidth)),
                step: this._stepHeight,
              }),
            ),
      );
    });
  }
  private _computeSize(c: BoxConstraints, layoutChild: ChildLayouter): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return this.child
        ? yield* readLayout(
            layoutChild(this.child, yield* readLayout(this._childConstraints(this.child, c))),
          )
        : c.smallest;
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    return this._computeSize(c, dryChild);
  }
  protected override computeDryBaseline(
    c: BoxConstraints,
    b: TextBaseline,
  ): LayoutResult<number | null> {
    const child = this.child;
    return child
      ? afterLayout(this._childConstraints(child, c), (constraints) =>
          child.getDryBaseline(constraints, b),
        )
      : null;
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return this._computeSize(c, wetChild);
  }
}

export class RenderIntrinsicHeight extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderIntrinsicHeight';
  constructor(options?: SizingChildOptions);
  constructor(child?: RenderBox<RenderObject>);
  constructor(value: SizingChildOptions | RenderBox<RenderObject> = {}) {
    super(value instanceof RenderBox ? value : value.child);
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (!this.child) return 0;
      if (!Number.isFinite(height))
        height = yield* readLayout(this.child.getMaxIntrinsicHeight(Infinity));
      invariant(
        Number.isFinite(height),
        'nonfinite-intrinsic-height',
        'Intrinsic height must be finite',
      );
      return yield* readLayout(this.child.getMinIntrinsicWidth(height));
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (!this.child) return 0;
      if (!Number.isFinite(height))
        height = yield* readLayout(this.child.getMaxIntrinsicHeight(Infinity));
      invariant(
        Number.isFinite(height),
        'nonfinite-intrinsic-height',
        'Intrinsic height must be finite',
      );
      return yield* readLayout(this.child.getMaxIntrinsicWidth(height));
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.getMaxIntrinsicHeight(width);
  }
  private _childConstraints(
    child: RenderBox<RenderObject>,
    c: BoxConstraints,
  ): LayoutResult<BoxConstraints> {
    return layoutSteps(this, function* () {
      return c.hasTightHeight
        ? c
        : c.tighten(null, yield* readLayout(child.getMaxIntrinsicHeight(c.maxWidth)));
    });
  }
  private _computeSize(c: BoxConstraints, layoutChild: ChildLayouter): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return this.child
        ? yield* readLayout(
            layoutChild(this.child, yield* readLayout(this._childConstraints(this.child, c))),
          )
        : c.smallest;
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    return this._computeSize(c, dryChild);
  }
  protected override computeDryBaseline(
    c: BoxConstraints,
    b: TextBaseline,
  ): LayoutResult<number | null> {
    const child = this.child;
    return child
      ? afterLayout(this._childConstraints(child, c), (constraints) =>
          child.getDryBaseline(constraints, b),
        )
      : null;
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return this._computeSize(c, wetChild);
  }
}

export class RenderIgnoreBaseline extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderIgnoreBaseline';
  constructor(options?: SizingChildOptions);
  constructor(child?: RenderBox<RenderObject>);
  constructor(value: SizingChildOptions | RenderBox<RenderObject> = {}) {
    super(value instanceof RenderBox ? value : value.child);
  }
  protected override computeDistanceToActualBaseline(_b: TextBaseline): null {
    return null;
  }
  protected override computeDryBaseline(_c: BoxConstraints, _b: TextBaseline): null {
    return null;
  }
}

export interface RenderBaselineOptions extends SizingChildOptions {
  readonly baseline: number;
  readonly baselineType: TextBaseline;
}
export class RenderBaseline extends RenderShiftedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderBaseline';
  private _baseline: number;
  private _baselineType: TextBaseline;
  constructor(options: RenderBaselineOptions);
  constructor(baseline: number, baselineType: TextBaseline, child?: RenderBox<RenderObject>);
  constructor(
    value: number | RenderBaselineOptions,
    legacyType?: TextBaseline,
    legacyChild?: RenderBox<RenderObject>,
  ) {
    const {
      child,
      baseline,
      baselineType: type,
    } = typeof value === 'number'
      ? { baseline: value, baselineType: legacyType!, child: legacyChild }
      : value;
    invariant(typeof baseline === 'number', 'invalid-baseline', 'Baseline must be a number');
    baselineType(type);
    super(child);
    this._baseline = baseline;
    this._baselineType = type;
  }
  get baseline(): number {
    return this._baseline;
  }
  set baseline(value: number) {
    this.assertCanMutateLayoutProperty();
    invariant(typeof value === 'number', 'invalid-baseline', 'Baseline must be a number');
    if (this._baseline === value) return;
    this._baseline = value;
    this.markNeedsLayout();
  }
  get baselineType(): TextBaseline {
    return this._baselineType;
  }
  set baselineType(value: TextBaseline) {
    this.assertCanMutateLayoutProperty();
    baselineType(value);
    if (this._baselineType === value) return;
    this._baselineType = value;
    this.markNeedsLayout();
  }
  private _computeSizes(
    c: BoxConstraints,
    layoutChild: ChildLayouter,
    dry: boolean,
  ): LayoutResult<{ size: Size; top: number }> {
    return layoutSteps(this, function* () {
      const child = this.child;
      if (!child) return { size: c.smallest, top: 0 };
      const childConstraints = c.loosen(),
        childSize = yield* readLayout(layoutChild(child, childConstraints)),
        childBaseline =
          (dry
            ? yield* readLayout(child.getDryBaseline(childConstraints, this.baselineType))
            : yield* readLayout(
                child.getDistanceToBaseline(this.baselineType, { onlyReal: true }),
              )) ?? childSize.height;
      const geometry = yield* readLayout(
        this.requiredLayoutSession.baselineBox({
          bounds: taffyBounds(c),
          child: childSize,
          target: this.baseline,
          baseline: childBaseline,
        }),
      );
      return { size: geometry.size, top: geometry.offset.y };
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this._computeSizes(c, dryChild, true))).size;
    });
  }
  protected override computeDryBaseline(
    c: BoxConstraints,
    b: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const result1 = (yield* readLayout(this.child?.getDryBaseline(c.loosen(), b))) ?? null,
        result2 =
          (yield* readLayout(this.child?.getDryBaseline(c.loosen(), this.baselineType))) ?? null;
      return result1 === null || result2 === null
        ? null
        : this.requiredLayoutSession.baselineProjection({
            target: this.baseline,
            requested: result1,
            reference: result2,
          });
    });
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const result = yield* readLayout(this._computeSizes(c, wetChild, false));
      if (this.child) this.child.layoutOffset = { x: 0, y: result.top };
      return result.size;
    });
  }
}

export interface FlexItem {
  readonly flex: number;
  readonly fit: 'tight' | 'loose';
}
export class FlexParentData extends ContainerBoxParentData<RenderBox> {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'FlexParentData';
  flex = 0;
  fit: 'tight' | 'loose' = 'tight';
}
export type MainAxisAlignment =
  | 'start'
  | 'end'
  | 'center'
  | 'spaceBetween'
  | 'spaceAround'
  | 'spaceEvenly';
export type CrossAxisAlignment = 'start' | 'end' | 'center' | 'stretch' | 'baseline';
export interface RenderFlexOptions {
  readonly mainAxisAlignment?: MainAxisAlignment;
  readonly textDirection?: 'ltr' | 'rtl' | null;
  readonly verticalDirection?: 'up' | 'down';
  readonly textBaseline?: TextBaseline | null;
  readonly clipBehavior?: 'none' | 'hardEdge';
}
interface FlexChildMeasure {
  readonly child: RenderBox<RenderObject>;
  readonly item: FlexItem;
  size: Size | undefined;
  constraints: BoxConstraints | undefined;
  baseline: number | null;
  x: number;
  y: number;
}
interface FlexMeasure {
  size: Size;
  overflow: number;
  baseline: number | null;
  children: FlexChildMeasure[];
  flipped: boolean;
}
const dryFlexChild: ChildLayouter = (child, constraints) => child.getDryLayout(constraints);
const wetFlexChild: ChildLayouter = (child, constraints) => {
  return layoutSteps(undefined, function* () {
    yield* readLayout(child.layout(constraints, { parentUsesSize: true }));
    return child.size;
  });
};
const dryFlexBaseline = (
  child: RenderBox<RenderObject>,
  constraints: BoxConstraints,
  baseline: TextBaseline,
): LayoutResult<number | null> => child.getDryBaseline(constraints, baseline);
const wetFlexBaseline = (
  child: RenderBox<RenderObject>,
  _constraints: BoxConstraints,
  baseline: TextBaseline,
): LayoutResult<number | null> => child.getDistanceToBaseline(baseline, { onlyReal: true });
export class RenderFlex extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderFlex';
  static {
    registerTaffyBox(
      this.prototype,
      (node) => ({
        flex: node.flexPolicy(
          true,
          node.children.map((child, i) => node.item(child, i)),
        ),
      }),
      (node, _overflow, extent) => {
        node.overflow = extent;
      },
      (node) => node.crossAlignment !== 'baseline',
      true,
    );
  }
  private flexPolicy(checkDirections: boolean, items: readonly FlexItem[]): FlexPolicy {
    if (checkDirections)
      invariant(
        this.textFlow !== null ||
          !(
            (this.axis === 'horizontal' &&
              (items.length > 1 ||
                this.mainAlignment === 'start' ||
                this.mainAlignment === 'end')) ||
            (this.axis === 'vertical' &&
              (this.crossAlignment === 'start' || this.crossAlignment === 'end'))
          ),
        'missing-text-direction',
        'Flex alignment/order requires textDirection',
      );
    const horizontal = this.axis === 'horizontal';
    invariant(
      !horizontal || this.crossAlignment !== 'baseline' || this.baselineType !== null,
      'missing-flex-baseline',
      'Baseline alignment requires textBaseline',
    );
    return {
      horizontal,
      maximize: this.mainSizing === 'max',
      alignment: (
        {
          start: 'Start',
          end: 'End',
          center: 'Center',
          spaceBetween: 'SpaceBetween',
          spaceAround: 'SpaceAround',
          spaceEvenly: 'SpaceEvenly',
        } as const
      )[this.mainAlignment],
      cross: (
        {
          start: 'Start',
          end: 'End',
          center: 'Center',
          stretch: 'Stretch',
          baseline: 'Baseline',
        } as const
      )[this.crossAlignment],
      flip_main: horizontal ? this.textFlow === 'rtl' : this.verticalFlow === 'up',
      flip_cross: horizontal ? this.verticalFlow === 'up' : this.textFlow === 'rtl',
      spacing: this.gap,
      items: items.map((item) => ({ flex: item.flex, tight: item.fit === 'tight' })),
    };
  }

  private axis: 'horizontal' | 'vertical';
  private gap: number;
  private legacyItems: readonly FlexItem[];
  private mainSizing: 'min' | 'max';
  private crossAlignment: CrossAxisAlignment;
  private mainAlignment: MainAxisAlignment;
  private textFlow: 'ltr' | 'rtl' | null;
  private verticalFlow: 'up' | 'down';
  private baselineType: TextBaseline | null;
  private clipping: 'none' | 'hardEdge';
  constructor(
    direction: 'horizontal' | 'vertical',
    spacing = 0,
    items: readonly FlexItem[] = [],
    mainSize: 'min' | 'max' = 'max',
    crossAlign: CrossAxisAlignment = 'center',
    options: RenderFlexOptions = {},
  ) {
    super();
    this.axis = direction;
    this.gap = spacing;
    this.legacyItems = Object.freeze(items.map((item) => Object.freeze({ ...item })));
    this.mainSizing = mainSize;
    this.crossAlignment = crossAlign;
    this.mainAlignment = options.mainAxisAlignment ?? 'start';
    this.textFlow = options.textDirection === undefined ? 'ltr' : options.textDirection;
    this.verticalFlow = options.verticalDirection ?? 'down';
    this.baselineType = options.textBaseline ?? null;
    this.clipping = options.clipBehavior ?? 'none';
    this.validateConfiguration();
  }
  get direction(): 'horizontal' | 'vertical' {
    return this.axis;
  }
  set direction(value: 'horizontal' | 'vertical') {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === 'horizontal' || value === 'vertical',
      'invalid-flex-direction',
      'Unknown flex direction',
    );
    if (this.axis !== value) {
      this.axis = value;
      this.markNeedsLayout();
    }
  }
  get spacing(): number {
    return this.gap;
  }
  set spacing(value: number) {
    this.assertCanMutateLayoutProperty();
    invariant(
      Number.isFinite(value) && value >= 0,
      'invalid-spacing',
      'Flex spacing must be finite and nonnegative',
    );
    if (this.gap !== value) {
      this.gap = value;
      this.markNeedsLayout();
    }
  }
  get items(): readonly FlexItem[] {
    return this.legacyItems;
  }
  set items(value: readonly FlexItem[]) {
    this.assertCanMutateLayoutProperty();
    this.legacyItems = Object.freeze(value.map((item) => Object.freeze({ ...item })));
    this.markNeedsLayout();
  }
  get mainAxisSize(): 'min' | 'max' {
    return this.mainSizing;
  }
  set mainAxisSize(value: 'min' | 'max') {
    this.assertCanMutateLayoutProperty();
    invariant(value === 'min' || value === 'max', 'invalid-flex-size', 'Unknown main axis size');
    if (this.mainSizing !== value) {
      this.mainSizing = value;
      this.markNeedsLayout();
    }
  }
  get mainSize(): 'min' | 'max' {
    return this.mainAxisSize;
  }
  set mainSize(value: 'min' | 'max') {
    this.assertCanMutateLayoutProperty();
    this.mainAxisSize = value;
  }
  get crossAxisAlignment(): CrossAxisAlignment {
    return this.crossAlignment;
  }
  set crossAxisAlignment(value: CrossAxisAlignment) {
    this.assertCanMutateLayoutProperty();
    invariant(
      ['start', 'end', 'center', 'stretch', 'baseline'].includes(value),
      'invalid-flex-alignment',
      'Unknown cross axis alignment',
    );
    if (this.crossAlignment !== value) {
      this.crossAlignment = value;
      this.markNeedsLayout();
    }
  }
  get crossAlign(): CrossAxisAlignment {
    return this.crossAxisAlignment;
  }
  set crossAlign(value: CrossAxisAlignment) {
    this.assertCanMutateLayoutProperty();
    this.crossAxisAlignment = value;
  }
  get mainAxisAlignment(): MainAxisAlignment {
    return this.mainAlignment;
  }
  set mainAxisAlignment(value: MainAxisAlignment) {
    this.assertCanMutateLayoutProperty();
    invariant(
      ['start', 'end', 'center', 'spaceBetween', 'spaceAround', 'spaceEvenly'].includes(value),
      'invalid-flex-alignment',
      'Unknown main axis alignment',
    );
    if (this.mainAlignment !== value) {
      this.mainAlignment = value;
      this.markNeedsLayout();
    }
  }
  get textDirection(): 'ltr' | 'rtl' | null {
    return this.textFlow;
  }
  set textDirection(value: 'ltr' | 'rtl' | null) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === null || value === 'ltr' || value === 'rtl',
      'invalid-text-direction',
      'Unknown text direction',
    );
    if (this.textFlow !== value) {
      this.textFlow = value;
      this.markNeedsLayout();
    }
  }
  get verticalDirection(): 'up' | 'down' {
    return this.verticalFlow;
  }
  set verticalDirection(value: 'up' | 'down') {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === 'up' || value === 'down',
      'invalid-vertical-direction',
      'Unknown vertical direction',
    );
    if (this.verticalFlow !== value) {
      this.verticalFlow = value;
      this.markNeedsLayout();
    }
  }
  get textBaseline(): TextBaseline | null {
    return this.baselineType;
  }
  set textBaseline(value: TextBaseline | null) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === null || value === 'alphabetic' || value === 'ideographic',
      'invalid-baseline',
      'Unknown baseline',
    );
    if (this.baselineType !== value) {
      this.baselineType = value;
      this.markNeedsLayout();
    }
  }
  get clipBehavior(): 'none' | 'hardEdge' {
    return this.clipping;
  }
  set clipBehavior(value: 'none' | 'hardEdge') {
    this.assertCanMutateLayoutProperty();
    invariant(value === 'none' || value === 'hardEdge', 'invalid-clip', 'Unsupported flex clip');
    if (value !== this.clipping) {
      this.clipping = value;
      this.markNeedsPaint();
    }
  }
  private validateConfiguration(): void {
    invariant(
      this.axis === 'horizontal' || this.axis === 'vertical',
      'invalid-flex-direction',
      'Unknown flex direction',
    );
    invariant(
      Number.isFinite(this.gap) && this.gap >= 0,
      'invalid-spacing',
      'Flex spacing must be finite and nonnegative',
    );
    invariant(
      ['min', 'max'].includes(this.mainSizing) &&
        ['start', 'end', 'center', 'stretch', 'baseline'].includes(this.crossAlignment) &&
        ['start', 'end', 'center', 'spaceBetween', 'spaceAround', 'spaceEvenly'].includes(
          this.mainAlignment,
        ),
      'invalid-flex-alignment',
      'Unknown flex alignment',
    );
    invariant(
      this.textFlow === null || this.textFlow === 'ltr' || this.textFlow === 'rtl',
      'invalid-text-direction',
      'Unknown text direction',
    );
    invariant(
      this.verticalFlow === 'up' || this.verticalFlow === 'down',
      'invalid-vertical-direction',
      'Unknown vertical direction',
    );
    invariant(
      this.baselineType === null ||
        this.baselineType === 'alphabetic' ||
        this.baselineType === 'ideographic',
      'invalid-baseline',
      'Unknown baseline',
    );
    invariant(
      this.clipping === 'none' || this.clipping === 'hardEdge',
      'invalid-clip',
      'Unsupported flex clip',
    );
  }
  private readonly overflowValue = new PublishedLayoutValue(0);
  get overflow(): number {
    return this.overflowValue.value;
  }
  set overflow(value: number) {
    this.overflowValue.value = value;
  }
  override get clips(): boolean {
    return this.clipping !== 'none' && this.overflow > 1e-10;
  }
  override setupParentData(child: RenderObject): void {
    if (!(child.parentData instanceof FlexParentData)) child.parentData = new FlexParentData();
  }
  private cross(size: Size): number {
    return this.axis === 'horizontal' ? size.height : size.width;
  }
  private axisSize(main: number, cross: number): Size {
    return this.axis === 'horizontal'
      ? { width: main, height: cross }
      : { width: cross, height: main };
  }
  private item(child: RenderBox<RenderObject>, index: number): FlexItem {
    const value = this.legacyItems[index] ?? (child.parentData as FlexParentData);
    invariant(
      Number.isSafeInteger(value.flex) &&
        value.flex >= 0 &&
        (value.fit === 'tight' || value.fit === 'loose'),
      'invalid-flex',
      'Flex factors must be nonnegative safe integers and fit tight/loose',
    );
    return value;
  }
  private measure(
    constraints: BoxConstraints,
    layout: (child: RenderBox<RenderObject>, constraints: BoxConstraints) => LayoutResult<Size>,
    baseline: (
      child: RenderBox<RenderObject>,
      constraints: BoxConstraints,
      baseline: TextBaseline,
    ) => LayoutResult<number | null>,
    checkDirections = true,
  ): LayoutResult<FlexMeasure> {
    return layoutSteps(this, function* () {
      const snapshot = this.children;
      const session = this.layoutSession;
      invariant(session, 'missing-taffy-session', 'Flex requires a Taffy layout session');
      const children: FlexChildMeasure[] = snapshot.map((child, index) => ({
        child,
        item: this.item(child, index),
        size: undefined,
        constraints: undefined,
        baseline: null,
        x: 0,
        y: 0,
      }));
      const policy = this.flexPolicy(
        checkDirections,
        children.map((v) => v.item),
      );
      const result = yield* readLayout(
        measureFlex(
          session,
          {
            policy,
            bounds: taffyBounds(constraints),
            check_unbounded: checkDirections,
          },
          (requests) =>
            layoutSteps(this, function* () {
              const measured: ChildMeasurement[] = [];
              for (const demand of requests) {
                const value = children[demand.index]!;
                const b = demand.bounds;
                const inner = new BoxConstraints(
                  b.min_width,
                  b.max_width,
                  b.min_height,
                  b.max_height,
                );
                value.constraints = inner;
                value.size = yield* readLayout(layout(value.child, inner));
                value.baseline = demand.baseline
                  ? yield* readLayout(baseline(value.child, inner, this.baselineType!))
                  : null;
                measured.push({ size: value.size, baseline: value.baseline });
              }
              return measured;
            }),
        ),
      );
      invariant(
        result.offsets.length === children.length,
        'invalid-flex-result',
        'Taffy returned the wrong number of Flex offsets',
      );
      for (let i = 0; i < children.length; i++) {
        children[i]!.x = result.offsets[i]!.x;
        children[i]!.y = result.offsets[i]!.y;
      }
      return {
        size: result.size,
        overflow: result.overflow,
        baseline: result.baseline,
        flipped: policy.flip_main,
        children,
      };
    });
  }
  private dryMeasure(constraints: BoxConstraints): LayoutResult<FlexMeasure> {
    return this.measure(constraints, dryFlexChild, dryFlexBaseline);
  }
  protected computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.dryMeasure(constraints))).size;
    });
  }
  protected performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const managed = managedBoxLayout(this, constraints, false, this.requiredLayoutSession);
      if (managed !== undefined) return managed;
      const measured = yield* readLayout(this.measure(constraints, wetFlexChild, wetFlexBaseline)),
        flip = measured.flipped,
        children = measured.children;
      for (
        let index = flip ? children.length - 1 : 0;
        flip ? index >= 0 : index < children.length;
        index += flip ? -1 : 1
      ) {
        const value = children[index]!;
        value.child.layoutOffset = { x: value.x, y: value.y };
      }
      this.overflow = measured.overflow;
      return measured.size;
    });
  }
  protected computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const measured = yield* readLayout(this.dryMeasure(constraints));
      if (this.axis === 'horizontal' && this.crossAlignment === 'baseline')
        return measured.baseline;
      const slots = [];
      for (const child of measured.children) {
        const value = yield* readLayout(child.child.getDryBaseline(child.constraints!, baseline));
        if (value !== null) {
          slots.push({ baseline: value, offset: child.y });
          if (this.axis === 'vertical') break;
        }
      }
      return this.requiredLayoutSession.positionedBaseline(slots);
    });
  }
  protected computeDistanceToActualBaseline(baseline: TextBaseline): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const slots = [];
      for (const child of this.children) {
        const value = yield* readLayout(child.getDistanceToActualBaseline(baseline));
        if (value !== null) {
          slots.push({ baseline: value, offset: child.layoutOffset.y });
          if (this.axis === 'vertical') break;
        }
      }
      return this.requiredLayoutSession.positionedBaseline(slots);
    });
  }
  private intrinsicSize(
    axis: 'horizontal' | 'vertical',
    extent: number,
    childSize: (child: RenderBox<RenderObject>, extent: number) => LayoutResult<number>,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (axis === this.axis) {
        const session = this.layoutSession;
        invariant(session, 'missing-taffy-session', 'Flex requires a Taffy layout session');
        const items = [];
        const extents = [];
        for (const [index, child] of this.children.entries()) {
          const item = this.item(child, index);
          items.push({ flex: item.flex, tight: item.fit === 'tight' });
          extents.push(yield* readLayout(childSize(child, extent)));
        }
        return session.flexIntrinsic({ items, extents, spacing: this.gap });
      }
      const horizontal = this.axis === 'horizontal',
        constraints = horizontal
          ? new BoxConstraints(0, extent)
          : new BoxConstraints(0, Infinity, 0, extent);
      return this.cross(
        (yield* readLayout(
          this.measure(
            constraints,
            (child, c) =>
              layoutSteps(this, function* () {
                const max = horizontal ? c.maxWidth : c.maxHeight,
                  main = Number.isFinite(max)
                    ? max
                    : horizontal
                      ? yield* readLayout(child.getMaxIntrinsicWidth(Infinity))
                      : yield* readLayout(child.getMaxIntrinsicHeight(Infinity));
                return this.axisSize(main, yield* readLayout(childSize(child, main)));
              }),
            (child, c, b) => child.getDryBaseline(c, b),
            false,
          ),
        )).size,
      );
    });
  }
  protected computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.intrinsicSize('horizontal', height, (child, value) =>
      child.getMinIntrinsicWidth(value),
    );
  }
  protected computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.intrinsicSize('horizontal', height, (child, value) =>
      child.getMaxIntrinsicWidth(value),
    );
  }
  protected computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicSize('vertical', width, (child, value) =>
      child.getMinIntrinsicHeight(value),
    );
  }
  protected computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicSize('vertical', width, (child, value) =>
      child.getMaxIntrinsicHeight(value),
    );
  }
  override paint(context: PaintingContext): void {
    if (this.clips) {
      context.save();
      context.clip(this.paintBounds);
      super.paint(context);
      context.restore();
    } else super.paint(context);
  }
}
export class RelativeRect {
  constructor(
    readonly left: number,
    readonly top: number,
    readonly right: number,
    readonly bottom: number,
  ) {}
  static fromLTRB(left: number, top: number, right: number, bottom: number): RelativeRect {
    return new RelativeRect(left, top, right, bottom);
  }
  static fromSize(rect: Rect, container: Size): RelativeRect {
    return new RelativeRect(
      rect.x,
      rect.y,
      container.width - rect.x - rect.width,
      container.height - rect.y - rect.height,
    );
  }
  static fromRect(rect: Rect, container: Rect): RelativeRect {
    return new RelativeRect(
      rect.x - container.x,
      rect.y - container.y,
      container.x + container.width - rect.x - rect.width,
      container.y + container.height - rect.y - rect.height,
    );
  }
  static fromDirectional(options: {
    readonly textDirection: 'ltr' | 'rtl';
    readonly start: number;
    readonly top: number;
    readonly end: number;
    readonly bottom: number;
  }): RelativeRect {
    invariant(
      options.textDirection === 'ltr' || options.textDirection === 'rtl',
      'invalid-text-direction',
      'Unknown text direction',
    );
    return new RelativeRect(
      options.textDirection === 'rtl' ? options.end : options.start,
      options.top,
      options.textDirection === 'rtl' ? options.start : options.end,
      options.bottom,
    );
  }
  static readonly fill: RelativeRect = Object.freeze(new RelativeRect(0, 0, 0, 0));
  get hasInsets(): boolean {
    return this.left > 0 || this.top > 0 || this.right > 0 || this.bottom > 0;
  }
  shift(offset: Offset): RelativeRect {
    return new RelativeRect(
      this.left + offset.x,
      this.top + offset.y,
      this.right - offset.x,
      this.bottom - offset.y,
    );
  }
  inflate(delta: number): RelativeRect {
    return new RelativeRect(
      this.left - delta,
      this.top - delta,
      this.right - delta,
      this.bottom - delta,
    );
  }
  deflate(delta: number): RelativeRect {
    return this.inflate(-delta);
  }
  intersect(other: RelativeRect): RelativeRect {
    return new RelativeRect(
      Math.max(this.left, other.left),
      Math.max(this.top, other.top),
      Math.max(this.right, other.right),
      Math.max(this.bottom, other.bottom),
    );
  }
  toRect(container: Rect): Rect {
    return Object.freeze({
      x: this.left,
      y: this.top,
      width: container.width - this.left - this.right,
      height: container.height - this.top - this.bottom,
    });
  }
  toSize(container: Size): Size {
    return Object.freeze({
      width: container.width - this.left - this.right,
      height: container.height - this.top - this.bottom,
    });
  }
  static lerp(
    a: RelativeRect | null | undefined,
    b: RelativeRect | null | undefined,
    t: number,
  ): RelativeRect | null {
    if (a === b || (a == null && b == null)) return a ?? null;
    const mix = (start: number, end: number) => start * (1 - t) + end * t;
    return new RelativeRect(
      mix(a?.left ?? 0, b?.left ?? 0),
      mix(a?.top ?? 0, b?.top ?? 0),
      mix(a?.right ?? 0, b?.right ?? 0),
      mix(a?.bottom ?? 0, b?.bottom ?? 0),
    );
  }
  equals(other: unknown): boolean {
    return (
      other === this ||
      (other instanceof RelativeRect &&
        this.left === other.left &&
        this.top === other.top &&
        this.right === other.right &&
        this.bottom === other.bottom)
    );
  }
  get hashCode(): number {
    let hash = 2166136261;
    for (const char of [this.left, this.top, this.right, this.bottom].join(','))
      hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return hash >>> 0;
  }
  toString(): string {
    return `RelativeRect.fromLTRB(${[this.left, this.top, this.right, this.bottom].map((value) => value.toFixed(1)).join(', ')})`;
  }
}
export class StackParentData extends ContainerBoxParentData<RenderBox> {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'StackParentData';
  _taffySlot(): StackSlot {
    return {
      positioned: this.isPositioned,
      left: this.left ?? null,
      top: this.top ?? null,
      right: this.right ?? null,
      bottom: this.bottom ?? null,
      width: this.width ?? null,
      height: this.height ?? null,
      size: null,
    };
  }
  top: number | undefined;
  right: number | undefined;
  bottom: number | undefined;
  left: number | undefined;
  width: number | undefined;
  height: number | undefined;
  get isPositioned(): boolean {
    return [this.top, this.right, this.bottom, this.left, this.width, this.height].some(
      (value) => value !== undefined,
    );
  }
  get rect(): RelativeRect {
    invariant(
      this.left !== undefined &&
        this.top !== undefined &&
        this.right !== undefined &&
        this.bottom !== undefined,
      'incomplete-relative-rect',
      'RelativeRect requires all four edges',
    );
    return new RelativeRect(this.left, this.top, this.right, this.bottom);
  }
  set rect(value: RelativeRect) {
    assertOutsideRenderPaint();
    this.left = value.left;
    this.top = value.top;
    this.right = value.right;
    this.bottom = value.bottom;
  }
  positionedChildConstraints(
    size: Size,
    session: import('../../hosting/taffy.ts').TaffySession,
  ): LayoutResult<BoxConstraints> {
    invariant(
      this.isPositioned,
      'non-positioned-child',
      'Positioned constraints require positioned parent data',
    );
    return afterLayout(
      session.stackChild({
        parent: size,
        bounds: taffyBounds(new BoxConstraints()),
        fit: 'Loose',
        alignment: { x: 0, y: 0 },
        child: this._taffySlot(),
      }),
      ({ bounds: b }) => new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height),
    );
  }
}
export type StackFit = 'loose' | 'expand' | 'passthrough';
export interface RenderStackOptions {
  readonly children?: readonly RenderBox<RenderObject>[];
  readonly alignment?: AlignmentGeometry;
  readonly textDirection?: 'ltr' | 'rtl' | null;
  readonly fit?: StackFit;
  readonly clipBehavior?: Clip;
}
export class RenderStack extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderStack';
  static {
    registerTaffyBox(
      this.prototype,
      (node) => {
        const alignment = node._resolvedAlignment;
        return {
          stack: {
            alignment: { x: alignment.x, y: alignment.y },
            fit: node.wireFit,
            slots: node.stackLayoutChildren.map((child) =>
              (child.parentData as StackParentData)._taffySlot(),
            ),
          },
        };
      },
      (node, overflow) => {
        node.visualOverflow = overflow;
      },
      (node) => {
        const a = node.alignment,
          proto = Object.getPrototypeOf(a);
        return (
          (proto === Alignment.prototype ||
            (proto === AlignmentDirectional.prototype && node.textDirection !== null)) &&
          !Object.hasOwn(a, 'resolve') &&
          !Object.hasOwn(a, 'alongOffset') &&
          node.children.every(
            (child) =>
              child.parentData instanceof StackParentData &&
              Object.getPrototypeOf(child.parentData) === StackParentData.prototype &&
              !Object.hasOwn(child.parentData, 'positionedChildConstraints'),
          )
        );
      },
      true,
    );
  }
  protected get stackLayoutChildren(): readonly RenderBox<RenderObject>[] {
    return this.children;
  }
  private sizing: StackFit = 'loose';
  private _alignment: AlignmentGeometry = AlignmentDirectional.topStart;
  private _textDirection: 'ltr' | 'rtl' | null = null;
  private _resolvedAlignmentCache: Alignment | undefined;
  private clipping: Clip = 'hardEdge';
  constructor(options: RenderStackOptions = {}) {
    super();
    const alignment = options.alignment ?? AlignmentDirectional.topStart,
      direction = options.textDirection ?? null,
      fit = options.fit ?? 'loose',
      clip = options.clipBehavior ?? 'hardEdge';
    invariant(
      alignment instanceof AlignmentGeometry,
      'invalid-stack-alignment',
      'AlignmentGeometry is required',
    );
    invariant(
      direction === null || direction === 'ltr' || direction === 'rtl',
      'invalid-text-direction',
      'Unknown stack text direction',
    );
    invariant(
      ['loose', 'expand', 'passthrough'].includes(fit),
      'invalid-stack-fit',
      'Unknown StackFit',
    );
    invariant(
      ['none', 'hardEdge', 'antiAlias', 'antiAliasWithSaveLayer'].includes(clip),
      'invalid-clip',
      'Unknown stack clip',
    );
    this._alignment = alignment;
    this._textDirection = direction;
    this.sizing = fit;
    this.clipping = clip;
    if (options.children) this.setChildren(options.children);
  }
  private get _resolvedAlignment(): Alignment {
    return (this._resolvedAlignmentCache ??= this.alignment.resolve(this.textDirection));
  }
  private _markNeedResolution(): void {
    this._resolvedAlignmentCache = undefined;
    this.markNeedsLayout();
  }
  get alignment(): AlignmentGeometry {
    return this._alignment;
  }
  set alignment(value: AlignmentGeometry) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value instanceof AlignmentGeometry,
      'invalid-stack-alignment',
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
      'Unknown stack text direction',
    );
    if (this._textDirection === value) return;
    this._textDirection = value;
    this._markNeedResolution();
  }
  get fit(): StackFit {
    return this.sizing;
  }
  set fit(value: StackFit) {
    this.assertCanMutateLayoutProperty();
    invariant(
      ['loose', 'expand', 'passthrough'].includes(value),
      'invalid-stack-fit',
      'Unknown StackFit',
    );
    if (value !== this.sizing) {
      this.sizing = value;
      this.markNeedsLayout();
    }
  }
  get alignmentX(): number {
    return this.alignment.resolve(this.textDirection ?? 'ltr').x;
  }
  set alignmentX(value: number) {
    invariant(Number.isFinite(value), 'invalid-stack-alignment', 'Stack alignment must be finite');
    this.alignment = new Alignment(value, this.alignmentY);
  }
  get alignmentY(): number {
    return this.alignment.resolve(this.textDirection ?? 'ltr').y;
  }
  set alignmentY(value: number) {
    invariant(Number.isFinite(value), 'invalid-stack-alignment', 'Stack alignment must be finite');
    this.alignment = new Alignment(this.alignmentX, value);
  }
  get clipBehavior(): Clip {
    return this.clipping;
  }
  set clipBehavior(value: Clip) {
    this.assertCanMutateLayoutProperty();
    invariant(
      ['none', 'hardEdge', 'antiAlias', 'antiAliasWithSaveLayer'].includes(value),
      'invalid-clip',
      'Unknown stack clip',
    );
    if (value !== this.clipping) {
      this.clipping = value;
      this.markNeedsPaint();
    }
  }
  private readonly visualOverflowValue = new PublishedLayoutValue(false);
  private get visualOverflow() {
    return this.visualOverflowValue.value;
  }
  private set visualOverflow(value: boolean) {
    this.visualOverflowValue.value = value;
  }
  override get clips(): boolean {
    return this.clipBehavior !== 'none' && this.visualOverflow;
  }
  override setupParentData(child: RenderObject): void {
    if (!(child.parentData instanceof StackParentData)) child.parentData = new StackParentData();
  }
  private get wireFit() {
    return ({ loose: 'Loose', expand: 'Expand', passthrough: 'Passthrough' } as const)[this.sizing];
  }
  private stackSize(constraints: BoxConstraints, dry: boolean): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      invariant(session, 'missing-taffy-session', 'Stack requires a Taffy layout session');
      // An empty Stack has no retained child dependencies. Its ordinary Rust
      // Stack result is reusable for every instance with the same constraints.
      if (!dry && this.children.length) {
        const managed = managedBoxLayout(this, constraints, false, session);
        if (managed !== undefined) return managed;
      }
      const children = this.stackLayoutChildren;
      const slots = children.map((child) => (child.parentData as StackParentData)._taffySlot());
      const alignment = dry ? null : this._resolvedAlignment;
      const request = {
        bounds: taffyBounds(constraints),
        fit: this.wireFit,
        alignment: { x: alignment?.x ?? 0, y: alignment?.y ?? 0 },
        positions: !dry,
        children: slots,
      };
      let step = yield* readLayout(session.layoutStack(request));
      while (step.requests.length) {
        for (const demand of step.requests) {
          const child = children[demand.index]!;
          const data = child.parentData as StackParentData;
          const b = demand.bounds;
          const inner =
            step.size &&
            data.isPositioned &&
            data.positionedChildConstraints !== StackParentData.prototype.positionedChildConstraints
              ? yield* readLayout(data.positionedChildConstraints(step.size, session))
              : new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
          slots[demand.index]!.size = dry
            ? yield* readLayout(dryChild(child, inner))
            : yield* readLayout(wetChild(child, inner));
        }
        step = yield* readLayout(session.layoutStack(request));
      }
      invariant(step.size, 'invalid-stack-result', 'Taffy did not return the Stack size');
      if (!dry) {
        this.visualOverflow = step.overflow;
        for (let i = 0; i < children.length; i++) {
          const child = children[i]!;
          child.layoutOffset = this.stackOffset(child, step.size, alignment!, step.offsets[i]!);
        }
      }
      return step.size;
    });
  }
  private stackOffset(
    child: RenderBox<RenderObject>,
    size: Size,
    alignment: Alignment,
    offset: Offset,
  ): Offset {
    if (alignment.alongOffset === Alignment.prototype.alongOffset) return offset;
    const data = child.parentData as StackParentData;
    const delta = new OffsetValue(size.width - child.size.width, size.height - child.size.height);
    if (!data.isPositioned) return alignment.alongOffset(delta);
    return {
      x:
        data.left === undefined && data.right === undefined
          ? alignment.alongOffset(delta).dx
          : offset.x,
      y:
        data.top === undefined && data.bottom === undefined
          ? alignment.alongOffset(delta).dy
          : offset.y,
    };
  }
  protected computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.stackSize(constraints, true);
  }
  protected performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.stackSize(constraints, false);
  }
  private maxNonPositionedIntrinsic(
    childSize: (child: RenderBox<RenderObject>) => LayoutResult<number>,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const extents = [];
      for (const child of this.stackLayoutChildren)
        if (!(child.parentData as StackParentData).isPositioned)
          extents.push(yield* readLayout(childSize(child)));
      const session = this.layoutSession;
      invariant(session, 'missing-taffy-session', 'Stack requires a Taffy layout session');
      return session.stackIntrinsic(extents);
    });
  }
  protected computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.maxNonPositionedIntrinsic((child) => child.getMinIntrinsicWidth(height));
  }
  protected computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.maxNonPositionedIntrinsic((child) => child.getMaxIntrinsicWidth(height));
  }
  protected computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.maxNonPositionedIntrinsic((child) => child.getMinIntrinsicHeight(width));
  }
  protected computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.maxNonPositionedIntrinsic((child) => child.getMaxIntrinsicHeight(width));
  }
  protected dryStackBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
    children: readonly RenderBox<RenderObject>[],
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const parent = yield* readLayout(this.getDryLayout(constraints));
      const session = this.layoutSession;
      invariant(session, 'missing-taffy-session', 'Stack requires a Taffy layout session');
      const alignment = this._resolvedAlignment;
      const slots = [];
      for (const child of children) {
        const data = child.parentData as StackParentData;
        const query = {
          parent,
          bounds: taffyBounds(constraints),
          fit: this.wireFit,
          alignment: { x: alignment.x, y: alignment.y },
          child: data._taffySlot(),
        };
        const { bounds: b } = yield* readLayout(session.stackChild(query));
        const inner =
          data.isPositioned &&
          data.positionedChildConstraints !== StackParentData.prototype.positionedChildConstraints
            ? yield* readLayout(data.positionedChildConstraints(parent, session))
            : new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
        const value = yield* readLayout(child.getDryBaseline(inner, baseline));
        if (value !== null) {
          query.child.size = yield* readLayout(child.getDryLayout(inner));
          const geometry = yield* readLayout(session.stackChild(query));
          const dy =
            alignment.alongOffset !== Alignment.prototype.alongOffset &&
            data.top === undefined &&
            data.bottom === undefined
              ? alignment.alongOffset(
                  new OffsetValue(
                    parent.width - query.child.size.width,
                    parent.height - query.child.size.height,
                  ),
                ).dy
              : geometry.offset.y;
          slots.push({ baseline: value, offset: dy });
        }
      }
      return this.requiredLayoutSession.positionedBaseline(slots);
    });
  }
  protected computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return this.dryStackBaseline(constraints, baseline, this.stackLayoutChildren);
  }
  protected computeDistanceToActualBaseline(baseline: TextBaseline): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const slots = [];
      for (const child of this.stackLayoutChildren) {
        const value = yield* readLayout(child.getDistanceToActualBaseline(baseline));
        if (value !== null) {
          slots.push({ baseline: value, offset: child.layoutOffset.y });
        }
      }
      return this.requiredLayoutSession.positionedBaseline(slots);
    });
  }
  protected paintStack(context: PaintingContext): void {
    super.paint(context);
  }
  override paint(context: PaintingContext): void {
    if (!this.clips) {
      this.paintStack(context);
      return;
    }
    context.save();
    try {
      context.clipRect(this.paintBounds, { doAntiAlias: this.clipBehavior !== 'hardEdge' });
      if (this.clipBehavior === 'antiAliasWithSaveLayer') {
        context.saveLayer(this.paintBounds, new Paint());
        try {
          this.paintStack(context);
        } finally {
          context.restore();
        }
      } else this.paintStack(context);
    } finally {
      context.restore();
    }
  }
}
export class RenderDecoratedBox extends RenderConstrainedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderDecoratedBox';
  private value: Decoration;
  private placement: DecorationPosition = 'background';
  private config = ImageConfiguration.empty;
  private painter: BoxPainter | null = null;
  private generation = 0;
  constructor(decoration: Decoration | number, radius = 0) {
    super();
    this.value =
      typeof decoration === 'number'
        ? new BoxDecoration({
            color: decoration,
            borderRadius: radius > 0 ? BorderRadius.circular(radius) : null,
          })
        : decoration;
    this.value.debugAssertIsValid();
  }
  get decoration(): Decoration {
    return this.value;
  }
  set decoration(value: Decoration) {
    this.assertCanMutateLayoutProperty();
    value.debugAssertIsValid();
    if (valueEquals(value, this.value)) return;
    this.value = value;
    try {
      this.releasePainter();
    } finally {
      this.markDecorationNeedsPaint();
    }
  }
  get position(): DecorationPosition {
    return this.placement;
  }
  set position(value: DecorationPosition) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === 'background' || value === 'foreground',
      'invalid-decoration-position',
      'Unknown decoration position',
    );
    if (this.placement === value) return;
    this.placement = value;
    this.markDecorationNeedsPaint();
  }
  get configuration(): ImageConfiguration {
    return this.config;
  }
  set configuration(value: ImageConfiguration) {
    this.assertCanMutateLayoutProperty();
    if (this.config.equals(value)) return;
    this.config = value;
    this.markDecorationNeedsPaint();
  }
  /** Legacy color/radius constructor and properties remain available. */
  get color(): number {
    return this.value instanceof BoxDecoration ? (this.value.color ?? 0) : 0;
  }
  set color(value: number) {
    invariant(
      this.value instanceof BoxDecoration,
      'invalid-decoration',
      'color requires a BoxDecoration',
    );
    this.decoration = this.value.copyWith({ color: value });
  }
  get radius(): number {
    return this.value instanceof BoxDecoration
      ? (this.value.borderRadius?.resolve('ltr').topLeft.x ?? 0)
      : 0;
  }
  set radius(value: number) {
    invariant(
      this.value instanceof BoxDecoration,
      'invalid-decoration',
      'radius requires a BoxDecoration',
    );
    const { color, border, boxShadow, gradient, backgroundBlendMode, shape } = this.value;
    this.decoration = new BoxDecoration({
      color,
      border,
      boxShadow,
      gradient,
      backgroundBlendMode,
      shape,
      borderRadius: value > 0 ? BorderRadius.circular(value) : null,
    });
  }
  private markDecorationNeedsPaint(): void {
    if (this.hasDefaultPaintSemantics(RenderDecoratedBox.prototype)) this.markNeedsPaintOnly();
    else this.markNeedsPaint();
  }
  private releasePainter(): void {
    const painter = this.painter;
    this.painter = null;
    this.generation++;
    painter?.dispose();
  }
  protected override hitTestSelf(position: Offset): boolean {
    return this.value.hitTest(this.size, position, { textDirection: this.config.textDirection });
  }
  override paint(context: PaintingContext): void {
    if (!this.painter) {
      const generation = this.generation;
      this.painter = this.value.createBoxPainter(() => {
        if (this.attached && !this.debugDisposed && generation === this.generation)
          this.markDecorationNeedsPaint();
      });
    }
    const paint = () =>
      this.painter!.paint(context, OffsetValue.zero, this.config.copyWith({ size: this.size }));
    if (this.placement === 'background') paint();
    super.paint(context);
    if (this.placement === 'foreground') paint();
  }
  private finishAndRelease(action: () => void, eligible: () => boolean): void {
    const errors: unknown[] = [];
    try {
      action();
    } catch (error) {
      errors.push(error);
    }
    if (eligible())
      try {
        this.releasePainter();
      } catch (error) {
        errors.push(error);
      }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, 'Decoration and render teardown failed');
  }
  override detach(): void {
    this.finishAndRelease(
      () => super.detach(),
      () => !this.attached,
    );
  }
  override dispose(): void {
    this.finishAndRelease(
      () => super.dispose(),
      () => this.debugDisposed,
    );
  }
}
export class RenderClip extends RenderConstrainedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderClip';
  override get clips(): boolean {
    return true;
  }
  override paint(context: PaintingContext): void {
    context.save();
    context.clip({ x: 0, y: 0, ...this.size });
    super.paint(context);
    context.restore();
  }
}
export interface TransformOptions {
  readonly origin?: Offset | null;
  readonly alignment?: AlignmentGeometry | Offset | null;
  readonly textDirection?: 'ltr' | 'rtl' | null;
  readonly transformHitTests?: boolean;
  readonly filterQuality?: FilterQuality | null;
}
export class RenderTransform extends RenderConstrainedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderTransform';
  private value: TransformMatrix;
  private pivot: Offset | null = null;
  private aligned: AlignmentGeometry | null = null;
  private textFlow: 'ltr' | 'rtl' | null = null;
  private hitTransforms = true;
  private quality: FilterQuality | null = null;
  private readonly filteredLayer = new LayerHandle<ImageFilterLayer>();
  constructor(matrix: readonly number[] | Float64Array, options: TransformOptions = {}) {
    super();
    invariant(
      Object.keys(options).every((key) =>
        ['origin', 'alignment', 'textDirection', 'transformHitTests', 'filterQuality'].includes(
          key,
        ),
      ),
      'unsupported-transform',
      'Unknown transform option',
    );
    this.value = captureTransform(matrix);
    this.origin = options.origin ?? null;
    this.alignment = options.alignment ?? null;
    this.textDirection = options.textDirection ?? null;
    this.transformHitTests = options.transformHitTests ?? true;
    this.filterQuality = options.filterQuality ?? null;
  }
  get matrix(): TransformMatrix {
    return this.value;
  }
  set matrix(value: readonly number[] | Float64Array) {
    this.assertCanMutateLayoutProperty();
    const next = captureTransform(value);
    if (this.value.length === next.length && next.every((n, i) => n === this.value[i])) return;
    this.value = next;
    this.markTransformNeedsPaint();
  }
  set transform(value: readonly number[] | Float64Array) {
    this.matrix = value;
  }
  private capturePoint(value: Offset | null): Offset | null {
    if (value === null) return null;
    const { x, y } = value;
    invariant(
      Number.isFinite(x) && Number.isFinite(y),
      'invalid-transform',
      'Transform origin/alignment must be finite',
    );
    return Object.freeze({ x, y });
  }
  get origin(): Offset | null {
    return this.pivot;
  }
  set origin(value: Offset | null) {
    this.assertCanMutateLayoutProperty();
    const next = this.capturePoint(value);
    if (next?.x === this.pivot?.x && next?.y === this.pivot?.y) return;
    this.pivot = next;
    this.markTransformNeedsPaint();
  }
  get alignment(): AlignmentGeometry | null {
    return this.aligned;
  }
  set alignment(value: AlignmentGeometry | Offset | null) {
    this.assertCanMutateLayoutProperty();
    const point = value instanceof AlignmentGeometry ? null : this.capturePoint(value),
      next =
        value instanceof AlignmentGeometry
          ? value
          : point === null
            ? null
            : new Alignment(point.x, point.y);
    if (this.aligned === null ? next === null : this.aligned.equals(next)) return;
    this.aligned = next;
    this.markTransformNeedsPaint();
  }
  get textDirection(): 'ltr' | 'rtl' | null {
    return this.textFlow;
  }
  set textDirection(value: 'ltr' | 'rtl' | null) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === null || value === 'ltr' || value === 'rtl',
      'invalid-text-direction',
      'Unknown transform text direction',
    );
    if (value === this.textFlow) return;
    this.textFlow = value;
    this.markTransformNeedsPaint();
  }
  get transformHitTests(): boolean {
    return this.hitTransforms;
  }
  set transformHitTests(value: boolean) {
    this.assertCanMutateLayoutProperty();
    invariant(typeof value === 'boolean', 'invalid-transform', 'transformHitTests must be boolean');
    this.hitTransforms = value;
  }
  get filterQuality(): FilterQuality | null {
    return this.quality;
  }
  set filterQuality(value: FilterQuality | null) {
    this.assertCanMutateLayoutProperty();
    invariant(
      value === null || ['none', 'low', 'medium', 'high'].includes(value),
      'invalid-filter-quality',
      'Unknown transform filter quality',
    );
    if (value === this.quality) return;
    this.quality = value;
    this.markTransformNeedsPaint();
  }
  private markTransformNeedsPaint(): void {
    if (this.hasDefaultPaintSemantics(RenderTransform.prototype))
      this.markNeedsPaintAfterGeometryChange();
    else this.markNeedsPaint();
  }
  private get effective(): TransformMatrix {
    const origin = this.pivot,
      alignment = this.aligned?.resolve(this.textFlow);
    if (!origin && !alignment) return this.value;
    let result: TransformMatrix = identity;
    if (origin) result = multiply(result, translate(origin.x, origin.y));
    const point = alignment?.alongSize(this.size);
    if (point) result = multiply(result, translate(point.dx, point.dy));
    result = multiply(result, this.value);
    if (point) result = multiply(result, translate(-point.dx, -point.dy));
    if (origin) result = multiply(result, translate(-origin.x, -origin.y));
    return result;
  }
  protected override childTransform(child: RenderObject): TransformMatrix {
    return multiply(this.effective, super.childTransform(child));
  }
  override paint(context: PaintingContext): void {
    const child = this.children[0];
    if (!child) {
      this.filteredLayer.dispose();
      return;
    }
    if (this.quality === null) {
      this.filteredLayer.dispose();
      if (inverse(this.effective)) super.paint(context);
      return;
    }
    const filter = ImageFilter.matrix(fullTransform(this.effective), {
        filterQuality: this.quality,
      }),
      layer = this.filteredLayer.layer ?? new ImageFilterLayer({ imageFilter: filter }),
      hold = new LayerHandle(layer);
    try {
      layer.imageFilter = filter;
      context.pushLayer(
        layer,
        (childContext) => childContext.paintChild(child, super.childTransform(child)),
        { x: 0, y: 0 },
        this.paintBounds,
      );
      this.filteredLayer.layer = layer;
    } finally {
      hold.dispose();
    }
  }
  override detach(): void {
    try {
      super.detach();
    } finally {
      if (!this.attached) this.filteredLayer.dispose();
    }
  }
  override dispose(): void {
    try {
      super.dispose();
    } finally {
      if (this.debugDisposed) this.filteredLayer.dispose();
    }
  }
  override hitTest(
    position: Offset,
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    return this.hitTestChildren(position, result, toLocal);
  }
  hitTestChildren(
    position: Offset,
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    const child = this.children[0];
    if (!child) return false;
    const matrix = inversePaintTransform(
      this.hitTransforms ? this.childTransform(child) : super.childTransform(child),
    );
    return (
      !!matrix && child.hitTest(transform(matrix, position), result, multiply(matrix, toLocal))
    );
  }
  setIdentity(): void {
    this.matrix = identity;
  }
  rotateX(radians: number): void {
    const c = Math.cos(radians),
      s = Math.sin(radians);
    this.matrix = multiply(
      this.value,
      captureTransform([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]),
    );
  }
  rotateY(radians: number): void {
    const c = Math.cos(radians),
      s = Math.sin(radians);
    this.matrix = multiply(
      this.value,
      captureTransform([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]),
    );
  }
  rotateZ(radians: number): void {
    const c = Math.cos(radians),
      s = Math.sin(radians);
    this.matrix = multiply(this.value, [c, s, -s, c, 0, 0]);
  }
  translate(x: number, y = 0, z = 0): void {
    this.matrix = multiply(
      this.value,
      captureTransform([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]),
    );
  }
  scale(x: number, y = x, z = x): void {
    this.matrix = multiply(
      this.value,
      captureTransform([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]),
    );
  }
}
export class RenderImage extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderImage';
  protected override get childCountLimit(): number {
    return 0;
  }
  override setChildren(children: readonly RenderBox[]): void {
    invariant(children.length === 0, 'invalid-render-child', 'RenderImage cannot have children');
    super.setChildren(children);
  }
  constructor(
    public resource: ResourceId,
    public width: number,
    public height: number,
  ) {
    super();
  }
  protected computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutMeasurements(this.requiredLayoutSession).measuredSize({
      bounds: taffyBounds(constraints),
      natural: { width: this.width, height: this.height },
    });
  }
  protected computeMinIntrinsicWidth(_height: number): number {
    return this.width;
  }
  protected computeMaxIntrinsicWidth(_height: number): number {
    return this.width;
  }
  protected computeMinIntrinsicHeight(_width: number): number {
    return this.height;
  }
  protected computeMaxIntrinsicHeight(_width: number): number {
    return this.height;
  }
  protected performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutMeasurements(this.requiredLayoutSession).measuredSize({
      bounds: taffyBounds(constraints),
      natural: { width: this.width, height: this.height },
    });
  }
  override paint(context: PaintingContext): void {
    context.image(this.resource, { x: 0, y: 0, ...this.size });
  }
}
// These exact built-ins describe no size-dependent semantic configuration.
// Keep their source fragments on resize and refresh bounds/clip/transforms;
// custom subclasses, instance hooks and changed child membership stay conservative.
RenderBox._registerGeometryLayoutSemantics(
  ...[
    RenderProxyBox,
    RenderConstrainedBox,
    RenderPadding,
    RenderPositionedBox,
    RenderAlign,
    RenderLimitedBox,
    RenderAspectRatio,
    RenderIntrinsicWidth,
    RenderIntrinsicHeight,
    RenderIgnoreBaseline,
    RenderBaseline,
    RenderFlex,
    RenderStack,
    RenderDecoratedBox,
    RenderClip,
    RenderTransform,
    RenderImage,
  ].map((type) => type.prototype),
);
/** Shared selection identity; concrete paragraphs own their source configuration and layout. */
export abstract class RenderParagraph extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderParagraph';
  protected override get childCountLimit(): number {
    return 0;
  }
  override setChildren(children: readonly RenderBox[]): void {
    invariant(
      children.length <= this.childCountLimit,
      'invalid-render-child',
      'RenderParagraph child capacity exceeded',
    );
    super.setChildren(children);
  }
  private static nextSemanticsId = 0;
  readonly semanticsId = 'text-' + ++RenderParagraph.nextSemanticsId;
  private readonly shapedParagraph = new PublishedLayoutValue<TextLayout | undefined>(undefined);
  get paragraph(): TextLayout | undefined {
    return this.shapedParagraph.value;
  }
  set paragraph(value: TextLayout | undefined) {
    this.shapedParagraph.value = value;
  }
  private selectionRegistrar: SelectionRegistrar | null = null;
  private fragments: readonly SelectableParagraphFragment[] | null = null;
  private highlightColor: number | null = null;
  private readonly horizontalTextOffset = new PublishedLayoutValue(0);
  protected get paintOffsetX(): number {
    return this.horizontalTextOffset.value;
  }
  protected set paintOffsetX(value: number) {
    this.horizontalTextOffset.value = value;
  }
  constructor(protected painter: TextPainter) {
    super();
  }
  abstract get paragraphOptions(): ParagraphLayoutOptions;
  abstract set paragraphOptions(value: ParagraphLayoutOptions);
  abstract get plainText(): string;
  get textDirection(): 'ltr' | 'rtl' {
    return this.selectionPainter.textDirection ?? 'ltr';
  }
  get registrar(): SelectionRegistrar | null {
    return this.selectionRegistrar;
  }
  set registrar(value: SelectionRegistrar | null) {
    this.assertCanMutateLayoutProperty();
    if (value === this.selectionRegistrar) return;
    this.disposeSelectionFragments();
    this.selectionRegistrar = value;
    this.registerSelectionFragments();
  }
  get selectionColor(): number | null {
    return this.highlightColor;
  }
  set selectionColor(value: number | null) {
    if (value === this.highlightColor) return;
    this.highlightColor = value;
    if (this.fragments?.some((fragment) => fragment.value.hasSelection)) this.markNeedsPaint();
  }
  get selections(): readonly TextSelection[] {
    return (
      this.fragments?.flatMap((fragment) => (fragment.selection ? [fragment.selection] : [])) ?? []
    );
  }
  selectableBelongsToParagraph(selectable: Selectable): boolean {
    return this.fragments?.includes(selectable as SelectableParagraphFragment) ?? false;
  }
  /** @internal The source paragraph and fragment share painter/layout state. */
  get selectionPainter(): TextPainter {
    return this.painter;
  }
  /** @internal Nested WidgetSpan paragraph boundary traversal. */
  get selectionFragments(): readonly SelectableParagraphFragment[] | null {
    return this.fragments;
  }
  getPositionForOffset(offset: Offset): TextPosition {
    return this.selectionPainter.getPositionForOffset(offset);
  }
  getBoxesForSelection(
    selection: TextSelection,
    options: {
      readonly boxHeightStyle?: BoxHeightStyle;
      readonly boxWidthStyle?: BoxWidthStyle;
    } = {},
  ): readonly TextBox[] {
    return this.selectionPainter.getBoxesForSelection(selection, options);
  }
  getOffsetForCaret(
    position: TextPosition,
    caretPrototype: { readonly width: number },
  ): OffsetValue {
    return this.selectionPainter.getOffsetForCaret(position, caretPrototype);
  }
  getFullHeightForCaret(position: TextPosition): number {
    return this.selectionPainter.getFullHeightForCaret(position, RectValue.zero);
  }
  getWordBoundary(position: TextPosition): TextRange {
    return this.selectionPainter.getWordBoundary(position);
  }
  /** @internal Source handle anchor is at the bottom of the caret. */
  selectionOffsetForPosition(position: TextPosition): OffsetValue {
    return this.getOffsetForCaret(position, RectValue.zero).translate(
      0,
      this.getFullHeightForCaret(position),
    );
  }
  getSelectionLineRects(position: TextPosition): { caret: RectValue; line: RectValue } {
    const offset = this.getOffsetForCaret(position, { width: 1 });
    const caret = RectValue.fromLTWH(offset.dx, offset.dy, 1, this.getFullHeightForCaret(position));
    if (!this.selectionPainter.plainText.length) return { caret, line: caret };
    const { start, end } = this.selectionPainter.getLineBoundary(position);
    let left = caret.left,
      right = caret.right;
    for (const box of this.getBoxesForSelection(
      new TextSelection({ baseOffset: start, extentOffset: end }),
    )) {
      left = Math.min(left, box.left);
      right = Math.max(right, box.right);
    }
    return { caret, line: RectValue.fromLTRB(left, caret.top, right, caret.bottom) };
  }
  private registerSelectionFragments(): void {
    if (this.selectionRegistrar === null) return;
    if (this.fragments === null) {
      const text = this.plainText,
        fragments: SelectableParagraphFragment[] = [];
      let start = 0;
      while (start < text.length) {
        let end = text.indexOf('\ufffc', start);
        if (start !== end) {
          if (end === -1) end = text.length;
          fragments.push(
            new SelectableParagraphFragment({
              paragraph: this,
              paragraphType: RenderParagraph,
              fullText: text,
              range: new TextRange({ start, end }),
            }),
          );
          start = end;
        }
        start++;
      }
      this.fragments = fragments;
      this.markNeedsCompositingBitsUpdate();
    }
    for (const fragment of this.fragments) this.selectionRegistrar.add(fragment);
  }
  private disposeSelectionFragments(): void {
    if (this.fragments === null) return;
    const fragments = this.fragments;
    this.fragments = null;
    if (!this.debugDisposed) this.markNeedsCompositingBitsUpdate();
    const errors: unknown[] = [];
    for (const fragment of fragments) {
      if (this.selectionRegistrar)
        try {
          this.selectionRegistrar.remove(fragment);
        } catch (error) {
          errors.push(error);
        }
      try {
        fragment.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Paragraph selection teardown failed');
  }
  protected replaceSelectionFragments(): void {
    this.disposeSelectionFragments();
    this.registerSelectionFragments();
  }
  protected invalidateSelectionLayout(): void {
    for (const fragment of this.fragments ?? []) fragment.didChangeParagraphLayout();
  }
  override markNeedsLayout(): void {
    this.invalidateSelectionLayout();
    super.markNeedsLayout();
  }
  protected paintSelections(context: PaintingContext): void {
    if (!this.fragments) return;
    if (this.clips) {
      context.save();
      context.clipRect({ x: 0, y: 0, ...this.size });
    }
    try {
      for (const fragment of this.fragments) fragment.paintSelection(context);
    } finally {
      if (this.clips) context.restore();
    }
  }
  protected paintSelectionHandles(context: PaintingContext): void {
    for (const fragment of this.fragments ?? []) fragment.paintHandles(context);
  }
  get baseline(): number {
    return this.paragraph?.alphabeticBaseline ?? 0;
  }
  abstract get hasVisualOverflow(): boolean;
  override detach(): void {
    try {
      super.detach();
    } finally {
      if (!this.attached) {
        this.paragraph = undefined;
        this.painter._releaseLayoutResources();
      }
    }
  }
  override dispose(): void {
    const errors: unknown[] = [];
    try {
      super.dispose();
    } catch (error) {
      errors.push(error);
    }
    if (this.debugDisposed) {
      try {
        this.disposeSelectionFragments();
      } catch (error) {
        errors.push(error);
      }
      this.selectionRegistrar = null;
      try {
        this.painter.dispose();
      } catch (error) {
        errors.push(error);
      } finally {
        this.paragraph = undefined;
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Paragraph teardown failed');
  }
}

RenderObject._registerInputGeometryHooks(RenderFlex.prototype);
RenderObject._registerInputGeometryHooks(RenderProxyBox.prototype, undefined, false);
RenderObject._registerInputGeometryHooks(RenderStack.prototype);
RenderObject._registerInputGeometryHooks(RenderClip.prototype);
RenderObject._registerSemanticsGeometryPrototype(
  RenderShiftedBox.prototype,
  RenderAligningShiftedBox.prototype,
);
