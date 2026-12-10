// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
import { layoutSteps, readLayout, type LayoutResult } from '../rendering/layout-result.ts';
import { MultiChildRenderObjectWidget } from './framework.ts';
import type { Widget, WidgetOptions, BuildContext } from './framework.ts';
import { Directionality } from './app-data.ts';
import { VerticalDirection } from '../painting/basic-types.ts';
import type { MainAxisAlignment } from '../rendering/boxes.ts';
import { RenderBox } from '../rendering/object.ts';
import type { RenderObject, TextBaseline } from '../rendering/object.ts';
import { type BoxConstraints, taffyBounds } from '../rendering/constraints.ts';
import type { Size } from '../../ui/geometry.ts';
import { invariant } from '../../foundation/errors.ts';
import { DoubleProperty, EnumProperty } from '../../foundation/diagnostic-properties.ts';
import type { DiagnosticPropertiesBuilder } from '../../foundation/diagnostics.ts';

export const OverflowBarAlignment = Object.freeze({
  start: 'start',
  end: 'end',
  center: 'center',
} as const);
export type OverflowBarAlignment = (typeof OverflowBarAlignment)[keyof typeof OverflowBarAlignment];
export interface OverflowBarOptions extends WidgetOptions {
  /** @dartType double */ readonly spacing?: number;
  readonly alignment?: MainAxisAlignment | null;
  /** @dartType double */ readonly overflowSpacing?: number;
  readonly overflowAlignment?: OverflowBarAlignment;
  readonly overflowDirection?: VerticalDirection;
  readonly textDirection?: 'ltr' | 'rtl' | null;
  /** @internal Used by a ButtonBar with an explicit Row sizing policy. */
  readonly mainAxisSize?: 'min' | 'max';
  /** @internal Measures the row before applying the column's width constraint. */
  readonly measureUnconstrainedWidth?: boolean;
  readonly children?: readonly Widget[];
}
/** A horizontal bar which uses a vertical column when the children exceed its width. */
export class OverflowBar extends MultiChildRenderObjectWidget {
  /** @dartType double */ readonly spacing: number;
  readonly alignment: MainAxisAlignment | null;
  /** @dartType double */ readonly overflowSpacing: number;
  readonly overflowAlignment: OverflowBarAlignment;
  readonly overflowDirection: VerticalDirection;
  readonly textDirection: 'ltr' | 'rtl' | null;
  readonly mainAxisSize: 'min' | 'max' | null;
  readonly measureUnconstrainedWidth: boolean;
  /** @dartParam spacing double
   * @dartParam overflowSpacing double */
  constructor(options: OverflowBarOptions = {}) {
    super(options.children ?? [], options);
    this.spacing = options.spacing ?? 0;
    this.alignment = options.alignment ?? null;
    this.overflowSpacing = options.overflowSpacing ?? 0;
    this.overflowAlignment = options.overflowAlignment ?? OverflowBarAlignment.start;
    this.overflowDirection = options.overflowDirection ?? VerticalDirection.down;
    this.textDirection = options.textDirection ?? null;
    this.mainAxisSize = options.mainAxisSize ?? null;
    this.measureUnconstrainedWidth = options.measureUnconstrainedWidth ?? false;
  }
  createRenderObject(context: BuildContext): RenderObject {
    return new RenderOverflowBar(this, this.textDirection ?? Directionality.of(context));
  }
  updateRenderObject(context: BuildContext, render: RenderOverflowBar): void {
    render.configure(this, this.textDirection ?? Directionality.of(context));
  }
  override debugFillProperties(properties: DiagnosticPropertiesBuilder): void {
    super.debugFillProperties(properties);
    properties.add(new DoubleProperty('spacing', this.spacing, { defaultValue: 0 }));
    properties.add(new EnumProperty('alignment', this.alignment, { defaultValue: null }));
    properties.add(
      new DoubleProperty('overflowSpacing', this.overflowSpacing, { defaultValue: 0 }),
    );
    properties.add(
      new EnumProperty('overflowAlignment', this.overflowAlignment, {
        defaultValue: OverflowBarAlignment.start,
      }),
    );
    properties.add(
      new EnumProperty('overflowDirection', this.overflowDirection, {
        defaultValue: VerticalDirection.down,
      }),
    );
    properties.add(new EnumProperty('textDirection', this.textDirection, { defaultValue: null }));
  }
}
const wireAlignment = {
  start: 'Start',
  end: 'End',
  center: 'Center',
  spaceAround: 'SpaceAround',
  spaceBetween: 'SpaceBetween',
  spaceEvenly: 'SpaceEvenly',
} as const;
class RenderOverflowBar extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderOverflowBar';
  private options: OverflowBar;
  private direction: 'ltr' | 'rtl';
  constructor(options: OverflowBar, direction: 'ltr' | 'rtl') {
    super();
    this.options = options;
    this.direction = direction;
  }
  configure(options: OverflowBar, direction: 'ltr' | 'rtl'): void {
    const old = this.options;
    this.assertCanMutateLayoutProperty();
    this.options = options;
    if (
      old.spacing !== options.spacing ||
      old.alignment !== options.alignment ||
      old.overflowSpacing !== options.overflowSpacing ||
      old.overflowAlignment !== options.overflowAlignment ||
      old.overflowDirection !== options.overflowDirection ||
      old.mainAxisSize !== options.mainAxisSize ||
      old.measureUnconstrainedWidth !== options.measureUnconstrainedWidth ||
      this.direction !== direction
    ) {
      this.direction = direction;
      this.markNeedsLayout();
    }
  }
  private measure(constraints: BoxConstraints, dry: boolean) {
    return layoutSteps(this, function* () {
      const loose = constraints.loosen();
      const options = this.options;
      const measureChildren = (childConstraints: BoxConstraints): LayoutResult<Size[]> =>
        layoutSteps(this, function* () {
          const sizes: Size[] = [];
          for (const child of this.children) {
            if (dry) sizes.push(yield* readLayout(child.getDryLayout(childConstraints)));
            else {
              yield* readLayout(child.layout(childConstraints, { parentUsesSize: true }));
              sizes.push(child.size);
            }
          }
          return sizes;
        });
      const horizontal = options.measureUnconstrainedWidth
        ? loose.copyWith({ maxWidth: Infinity })
        : loose;
      let sizes = yield* readLayout(measureChildren(horizontal));
      const session = this.requiredLayoutSession;
      const run = yield* readLayout(
        session.overflowBarWidth({
          widths: sizes.map((s) => s.width),
          spacing: options.spacing,
          available: constraints.maxWidth,
        }),
      );
      if (run.overflow && options.measureUnconstrainedWidth)
        sizes = yield* readLayout(measureChildren(constraints.copyWith({ minWidth: 0 })));
      const expand =
        options.mainAxisSize === null
          ? options.alignment !== null
          : options.mainAxisSize === 'max' && constraints.hasBoundedWidth;
      const result = yield* readLayout(
        session.overflowBar({
          bounds: taffyBounds(constraints),
          run,
          sizes,
          expand,
          rtl: this.direction === 'rtl',
          reverse: options.overflowDirection === VerticalDirection.up,
          alignment: wireAlignment[options.alignment ?? 'start'],
          cross: wireAlignment[options.overflowAlignment],
          spacing: options.spacing,
          vertical_spacing: options.overflowSpacing,
        }),
      );
      return { ...result, sizes, overflow: run.overflow };
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      invariant(
        Number.isFinite(this.options.spacing) && Number.isFinite(this.options.overflowSpacing),
        'invalid-overflow-spacing',
        'OverflowBar spacing must be finite',
      );
      const measured = yield* readLayout(this.measure(constraints, false)),
        positions = measured.offsets;
      this.children.forEach((child, i) => {
        child.layoutOffset = positions[i]!;
      });
      return measured.size;
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.measure(constraints, true))).size;
    });
  }
  protected override computeMinIntrinsicWidth(_height: number): LayoutResult<number> {
    return this.intrinsicWidth(false);
  }
  protected override computeMaxIntrinsicWidth(_height: number): LayoutResult<number> {
    return this.intrinsicWidth(true);
  }
  private intrinsicWidth(max: boolean): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const widths: number[] = [];
      for (const child of this.children)
        widths.push(
          yield* readLayout(
            max ? child.getMaxIntrinsicWidth(Infinity) : child.getMinIntrinsicWidth(Infinity),
          ),
        );
      return (yield* readLayout(
        this.requiredLayoutSession.overflowBarWidth({
          widths,
          spacing: this.options.spacing,
          available: Infinity,
        }),
      )).width;
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicHeight(width, false);
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicHeight(width, true);
  }
  private intrinsicHeight(width: number, max: boolean): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (!this.children.length) return 0;
      const overflow = (yield* readLayout(this.intrinsicWidth(false))) > width;
      const heights: number[] = [];
      for (const child of this.children)
        heights.push(
          yield* readLayout(
            max
              ? yield* readLayout(child.getMaxIntrinsicHeight(width))
              : yield* readLayout(child.getMinIntrinsicHeight(width)),
          ),
        );
      return this.requiredLayoutSession.overflowBarHeight({
        heights,
        overflow,
        spacing: this.options.overflowSpacing,
      });
    });
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const slots = [];
      for (const child of this.children)
        slots.push({
          baseline: yield* readLayout(child.getDistanceToActualBaseline(baseline)),
          offset: child.layoutOffset.y,
        });
      return this.requiredLayoutSession.positionedBaseline(slots);
    });
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const measured = yield* readLayout(this.measure(constraints, true)),
        order = this.children.map((_, i) => i);
      if (this.options.overflowDirection === VerticalDirection.up) order.reverse();
      const baselines = [];
      for (const i of order)
        baselines.push(
          yield* readLayout(this.children[i]!.getDryBaseline(constraints.loosen(), baseline)),
        );
      return this.requiredLayoutSession.overflowBarBaseline({
        sizes: order.map((i) => measured.sizes[i]!.height),
        baselines,
        overflow: measured.overflow,
        spacing: this.options.overflowSpacing,
      });
    });
  }
}
