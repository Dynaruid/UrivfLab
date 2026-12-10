// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/badge.dart @ 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  afterLayout,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import {
  StatelessWidget,
  SingleChildRenderObjectWidget,
} from '@urivf/core/framework/widgets/framework';
import type { Widget, WidgetOptions, BuildContext } from '@urivf/core/framework/widgets/framework';
import { SizedBox, Text, Stack, Positioned } from '@urivf/core/framework/widgets/basic';
import { Container } from '@urivf/core/framework/widgets/container';
import { DefaultTextStyle } from '@urivf/core/framework/widgets/default-text-style';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import { Alignment, AlignmentDirectional } from '@urivf/core/framework/painting/alignment';
import type { AlignmentGeometry } from '@urivf/core/framework/painting/alignment';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import type { EdgeInsetsGeometry } from '@urivf/core/framework/painting/edge-insets';
import type { TextStyle } from '@urivf/core/framework/painting/text-style';
import { StadiumBorder } from '@urivf/core/framework/painting/stadium-border';
import { ColorShapeDecoration } from '@urivf/core/framework/painting/color-shape-decoration';
import { RenderAligningShiftedBox } from '@urivf/core/framework/rendering/shifted-box';
import { RenderProxyBox } from '@urivf/core/framework/rendering/boxes';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import type { RenderBox, RenderObject, TextBaseline } from '@urivf/core/framework/rendering/object';
import type { Size } from '@urivf/core/ui/geometry';
import { Offset } from '@urivf/core/ui/offset';
import type { Color } from '@urivf/core/ui/color';
import { invariant } from '@urivf/core/foundation/errors';
import { BadgeTheme } from './badge-theme.ts';
import { Theme } from './theme.ts';
import { materialSchemeColor } from './internal/theme/default-color-schemes.ts';

export interface BadgeOptions extends WidgetOptions {
  readonly backgroundColor?: Color | null;
  readonly textColor?: Color | null;
  /** @dartType double? */ readonly smallSize?: number | null;
  /** @dartType double? */ readonly largeSize?: number | null;
  readonly textStyle?: TextStyle | null;
  readonly padding?: EdgeInsetsGeometry | null;
  readonly alignment?: AlignmentGeometry | null;
  readonly offset?: Offset | null;
  readonly label?: Widget | null;
  readonly isLabelVisible?: boolean;
  readonly child?: Widget | null;
}
export interface BadgeCountOptions extends Omit<BadgeOptions, 'label'> {
  /** @dartType int */ readonly count: number;
  /** @dartType int */ readonly maxCount?: number;
}
const shape = new StadiumBorder(),
  padding = EdgeInsets.symmetric({ horizontal: 4 });

/** M3 status dot or intrinsic stadium label, positioned without changing its child's layout. */
export class Badge extends StatelessWidget {
  readonly backgroundColor: Color | null;
  readonly textColor: Color | null;
  /** @dartType double? */ readonly smallSize: number | null;
  /** @dartType double? */ readonly largeSize: number | null;
  readonly textStyle: TextStyle | null;
  readonly padding: EdgeInsetsGeometry | null;
  readonly alignment: AlignmentGeometry | null;
  readonly offset: Offset | null;
  readonly label: Widget | null;
  readonly isLabelVisible: boolean;
  readonly child: Widget | null;
  /** @dartParam smallSize double?
   * @dartParam largeSize double? */
  constructor(options: BadgeOptions = {}) {
    super(options.key ?? null);
    this.backgroundColor = options.backgroundColor ?? null;
    this.textColor = options.textColor ?? null;
    this.smallSize = options.smallSize ?? null;
    this.largeSize = options.largeSize ?? null;
    this.textStyle = options.textStyle ?? null;
    this.padding = options.padding ?? null;
    this.alignment = options.alignment ?? null;
    this.offset = options.offset ?? null;
    this.label = options.label ?? null;
    this.isLabelVisible = options.isLabelVisible ?? true;
    this.child = options.child ?? null;
  }
  /** @dartParam smallSize double?
   * @dartParam largeSize double?
   * @dartParam count int
   * @dartParam maxCount int */
  static count(options: BadgeCountOptions): Badge {
    const count = options.count,
      maxCount = options.maxCount ?? 999;
    invariant(
      Number.isSafeInteger(count) && count >= 0,
      'invalid-badge-count',
      'count must be a nonnegative safe integer',
    );
    invariant(
      Number.isSafeInteger(maxCount) && maxCount > 0,
      'invalid-badge-max-count',
      'maxCount must be a positive safe integer',
    );
    return new Badge({
      key: options.key ?? null,
      backgroundColor: options.backgroundColor ?? null,
      textColor: options.textColor ?? null,
      smallSize: options.smallSize ?? null,
      largeSize: options.largeSize ?? null,
      textStyle: options.textStyle ?? null,
      padding: options.padding ?? null,
      alignment: options.alignment ?? null,
      offset: options.offset ?? null,
      label: new Text(count > maxCount ? `${maxCount}+` : `${count}`),
      isLabelVisible: options.isLabelVisible ?? true,
      child: options.child ?? null,
    });
  }
  override build(context: BuildContext): Widget {
    if (!this.isLabelVisible) return this.child ?? new SizedBox();
    const badgeTheme = BadgeTheme.of(context),
      theme = () => Theme.of(context),
      hasLabel = this.label !== null;
    const decoration = new ColorShapeDecoration(
      shape,
      this.backgroundColor ??
        badgeTheme.backgroundColor ??
        materialSchemeColor(theme().colorScheme, 'error'),
    );
    const extent = hasLabel
      ? (this.largeSize ?? badgeTheme.largeSize ?? 16)
      : (this.smallSize ?? badgeTheme.smallSize ?? 6);
    const badge = hasLabel
      ? new DefaultTextStyle(
          (this.textStyle ?? badgeTheme.textStyle ?? theme().textTheme.labelSmall!).copyWith({
            color: (
              this.textColor ??
              badgeTheme.textColor ??
              materialSchemeColor(theme().colorScheme, 'onError')
            ).toARGB32(),
          }),
          new IntrinsicHorizontalStadium(
            extent,
            new Container({
              clipBehavior: 'antiAlias',
              decoration,
              padding: this.padding ?? badgeTheme.padding ?? padding,
              alignment: Alignment.center,
              child: this.label,
            }),
          ),
        )
      : new Container({ width: extent, height: extent, clipBehavior: 'antiAlias', decoration });
    if (this.child === null) return badge;
    const direction = Directionality.of(context),
      offset = (
        this.offset ??
        badgeTheme.offset ??
        new Offset(direction === 'ltr' ? 4 : -4, -4)
      ).add(new Offset(0, 8));
    return new Stack(
      [
        this.child,
        Positioned.fill(
          new BadgePosition(
            this.alignment ?? badgeTheme.alignment ?? AlignmentDirectional.topEnd,
            hasLabel ? offset : Offset.zero,
            extent,
            hasLabel,
            badge,
          ),
        ),
      ],
      { clipBehavior: 'none' },
    );
  }
}

class BadgePosition extends SingleChildRenderObjectWidget {
  constructor(
    readonly alignment: AlignmentGeometry,
    readonly offset: Offset,
    readonly widthOffset: number,
    readonly hasLabel: boolean,
    child: Widget,
  ) {
    super(child);
  }
  createRenderObject(context: BuildContext): RenderObject {
    return new RenderBadge(
      this.alignment,
      this.offset,
      this.widthOffset,
      this.hasLabel,
      Directionality.maybeOf(context),
    );
  }
  updateRenderObject(context: BuildContext, render: RenderBadge): void {
    render.alignment = this.alignment;
    render.textDirection = Directionality.maybeOf(context);
    render.configure(this.offset, this.widthOffset, this.hasLabel);
  }
}
class RenderBadge extends RenderAligningShiftedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderBadge';
  constructor(
    alignment: AlignmentGeometry,
    private badgeOffset: Offset,
    private widthOffset: number,
    private hasLabel: boolean,
    direction: 'ltr' | 'rtl' | null,
  ) {
    super({ alignment, textDirection: direction });
  }
  configure(offset: Offset, widthOffset: number, hasLabel: boolean): void {
    if (
      this.badgeOffset.equals(offset) &&
      this.widthOffset === widthOffset &&
      this.hasLabel === hasLabel
    )
      return;
    this.assertCanMutateLayoutProperty();
    this.badgeOffset = offset;
    this.widthOffset = widthOffset;
    this.hasLabel = hasLabel;
    this.markNeedsLayout();
  }
  private location(size: Size, height: number): LayoutResult<Offset> {
    return layoutSteps(this, function* () {
      const alignment = yield* readLayout(
        this.alignedOffset(size, { width: this.widthOffset, height: 0 }),
      );
      const o = yield* readLayout(
        this.requiredLayoutSession.badgeOffset({
          base: this.badgeOffset,
          alignment,
          height,
          label: this.hasLabel,
        }),
      );
      return new Offset(o.x, o.y);
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      invariant(
        constraints.hasBoundedWidth && constraints.hasBoundedHeight,
        'unbounded-badge',
        'Badge positioning requires bounded dimensions',
      );
      const child = this.child!,
        size = constraints.biggest;
      yield* readLayout(child.layout(new BoxConstraints(), { parentUsesSize: true }));
      child.layoutOffset = yield* readLayout(this.location(size, child.size.height));
      return size;
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): Size {
    return constraints.biggest;
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const child = this.child;
      if (!child) return null;
      const loose = new BoxConstraints(),
        value = yield* readLayout(child.getDryBaseline(loose, baseline));
      return value === null
        ? null
        : value +
            (yield* readLayout(
              this.location(
                yield* readLayout(this.getDryLayout(constraints)),
                (yield* readLayout(child.getDryLayout(loose))).height,
              ),
            )).dy;
    });
  }
}
class IntrinsicHorizontalStadium extends SingleChildRenderObjectWidget {
  constructor(
    readonly minSize: number,
    child: Widget,
  ) {
    super(child);
  }
  createRenderObject(): RenderObject {
    return new RenderIntrinsicHorizontalStadium(this.minSize);
  }
  updateRenderObject(_context: BuildContext, render: RenderIntrinsicHorizontalStadium): void {
    render.minSize = this.minSize;
  }
}
class RenderIntrinsicHorizontalStadium extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderIntrinsicHorizontalStadium';
  constructor(private minimum: number) {
    super();
  }
  set minSize(value: number) {
    if (this.minimum === value) return;
    this.assertCanMutateLayoutProperty();
    this.minimum = value;
    this.markNeedsLayout();
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.getMaxIntrinsicWidth(height);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicWidth = super.computeMaxIntrinsicWidth.bind(this);
    return layoutSteps(this, function* () {
      return Math.max(
        yield* readLayout(this.getMaxIntrinsicHeight(Infinity)),
        yield* readLayout(parentComputeMaxIntrinsicWidth(height)),
      );
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.getMaxIntrinsicHeight(width);
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    const parentComputeMaxIntrinsicHeight = super.computeMaxIntrinsicHeight.bind(this);
    return layoutSteps(this, function* () {
      return Math.max(this.minimum, yield* readLayout(parentComputeMaxIntrinsicHeight(width)));
    });
  }
  private childConstraints(
    child: RenderBox<RenderObject>,
    constraints: BoxConstraints,
  ): LayoutResult<BoxConstraints> {
    return layoutSteps(this, function* () {
      const height = yield* readLayout(child.getMaxIntrinsicHeight(constraints.maxWidth));
      const width = yield* readLayout(child.getMaxIntrinsicWidth(constraints.maxHeight));
      const b = yield* readLayout(
        this.requiredLayoutSession.stadiumBounds({
          bounds: taffyBounds(constraints),
          minimum: this.minimum,
          height,
          width,
        }),
      );
      return new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
    });
  }
  private measure(constraints: BoxConstraints, dry: boolean): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const child = this.child!,
        c = yield* readLayout(this.childConstraints(child, constraints));
      if (!dry) {
        yield* readLayout(child.layout(c, { parentUsesSize: true }));
        child.layoutOffset = Offset.zero;
      }
      const size = dry ? yield* readLayout(child.getDryLayout(c)) : child.size;
      return this.requiredLayoutSession.stadiumSize(size);
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.measure(constraints, false);
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.measure(constraints, true);
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      return yield* readLayout(
        this.child!.getDryBaseline(
          yield* readLayout(this.childConstraints(this.child!, constraints)),
          baseline,
        ),
      );
    });
  }
}
RenderProxyBox._registerGeometryLayoutSemantics(
  RenderBadge.prototype,
  RenderIntrinsicHorizontalStadium.prototype,
);
