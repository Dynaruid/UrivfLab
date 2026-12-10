// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/cupertino/segmented_control.dart
// Revision: 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  PublishedLayoutValue,
  afterLayout,
  mapLayout,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import { FoundationPlatform } from '@urivf/core/foundation/platform';
import { AnimationController } from '@urivf/core/framework/animation/animation-controller';
import type { PaintingContext } from '@urivf/core/framework/painting/context';
import { BorderRadius } from '@urivf/core/framework/painting/border-radius';
import { RoundedSuperellipseBorder } from '@urivf/core/framework/painting/rounded-superellipse-border';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import type { EdgeInsetsGeometry } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { valueEquals } from '@urivf/core/framework/painting/value-equality';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import type { RenderObject } from '@urivf/core/framework/rendering/object';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { Directionality, MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { Center, Padding } from '@urivf/core/framework/widgets/basic';
import { DefaultTextStyle } from '@urivf/core/framework/widgets/default-text-style';
import {
  MultiChildRenderObjectWidget,
  State,
  StatefulWidget,
} from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget, WidgetOptions } from '@urivf/core/framework/widgets/framework';
import { GestureDetector } from '@urivf/core/framework/widgets/gesture-detector';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { IconTheme } from '@urivf/core/framework/widgets/icon-theme';
import { IconThemeData } from '@urivf/core/framework/widgets/icon-theme-data';
import { MouseRegion } from '@urivf/core/framework/widgets/mouse-region';
import { UnconstrainedBox } from '@urivf/core/framework/widgets/overflow-box';
import { RadioGroup } from '@urivf/core/framework/widgets/radio-group';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { TickerProviderStateMixin } from '@urivf/core/framework/widgets/ticker-provider';
import { SystemMouseCursors } from '@urivf/core/services/mouse-cursor';
import { Color } from '@urivf/core/ui/color';
import type { Size } from '@urivf/core/ui/geometry';
import { Paint } from '@urivf/core/ui/paint';
import { Radius } from '@urivf/core/ui/radius';
import { Rect } from '@urivf/core/ui/rect';
import type { Path } from '@urivf/core/ui/path';
import { SegmentFocusButton } from './internal/segmented-control-focus.ts';
import type { SegmentFocusButtonState } from './internal/segmented-control-focus.ts';
import type { TextBaseline } from '@urivf/core/ui/typography';
import { resolveCupertinoColor } from './internal/colors/color-values.ts';
import type { CupertinoColor } from './internal/colors/color-values.ts';
import { CupertinoTheme } from './theme.ts';

const noDisabledChildren = new Set<never>();
const defaultPadding = EdgeInsets.symmetric({ horizontal: 16 });
const defaultDisabledText = new Color(0x737a7a7a);
const corner = Radius.circular(3);
const leftShape = new RoundedSuperellipseBorder({
  borderRadius: BorderRadius.only({ topLeft: corner, bottomLeft: corner }),
});
const rightShape = new RoundedSuperellipseBorder({
  borderRadius: BorderRadius.only({ topRight: corner, bottomRight: corner }),
});
const innerShape = new RoundedSuperellipseBorder({ borderRadius: BorderRadius.zero });

export interface CupertinoSegmentedControlOptions<T extends {}> extends WidgetOptions {
  readonly children: ReadonlyMap<T, Widget>;
  readonly onValueChanged: (value: T) => void;
  readonly groupValue?: T | null;
  readonly disabledChildren?: ReadonlySet<T>;
  readonly selectedColor?: CupertinoColor | null;
  readonly unselectedColor?: CupertinoColor | null;
  readonly borderColor?: CupertinoColor | null;
  readonly pressedColor?: CupertinoColor | null;
  readonly disabledColor?: CupertinoColor | null;
  readonly disabledTextColor?: CupertinoColor | null;
  readonly padding?: EdgeInsetsGeometry | null;
}

/** Classic bordered segmented control. Selection is owned by the caller. */
export class CupertinoSegmentedControl<T extends {}> extends StatefulWidget {
  constructor(readonly options: CupertinoSegmentedControlOptions<T>) {
    super(options.key ?? null);
    if (
      options.children.size < 2 ||
      (options.groupValue != null &&
        ![...options.children.keys()].some((value) => valueEquals(value, options.groupValue)))
    ) {
      throw new RangeError(
        'CupertinoSegmentedControl requires two or more segments and a valid groupValue',
      );
    }
  }

  get children(): ReadonlyMap<T, Widget> {
    return this.options.children;
  }
  get groupValue(): T | null {
    return this.options.groupValue ?? null;
  }
  get onValueChanged(): (value: T) => void {
    return this.options.onValueChanged;
  }
  get disabledChildren(): ReadonlySet<T> {
    return this.options.disabledChildren ?? noDisabledChildren;
  }
  get selectedColor(): CupertinoColor | null {
    return this.options.selectedColor ?? null;
  }
  get unselectedColor(): CupertinoColor | null {
    return this.options.unselectedColor ?? null;
  }
  get borderColor(): CupertinoColor | null {
    return this.options.borderColor ?? null;
  }
  get pressedColor(): CupertinoColor | null {
    return this.options.pressedColor ?? null;
  }
  get disabledColor(): CupertinoColor | null {
    return this.options.disabledColor ?? null;
  }
  get disabledTextColor(): CupertinoColor | null {
    return this.options.disabledTextColor ?? null;
  }
  get padding(): EdgeInsetsGeometry | null {
    return this.options.padding ?? null;
  }

  createState(): State<CupertinoSegmentedControl<T>> {
    return new SegmentedControlState<T>();
  }
}

interface Segment<T> {
  value: T;
  readonly radioId: number;
  readonly key: GlobalKey<SegmentFocusButtonState>;
  readonly animation: AnimationController;
  selected: boolean;
}

class SegmentedControlState<T extends {}> extends TickerProviderStateMixin<
  CupertinoSegmentedControl<T>
> {
  private readonly groupToken = {};
  private nextRadioId = 0;
  private segments: Segment<T>[] = [];
  private lastColors: readonly Color[] = [];
  private pressed: Segment<T> | null = null;
  private reduceMotion = false;

  private disabled(value: T): boolean {
    const disabled = this.widget.options.disabledChildren;
    return disabled !== undefined && [...disabled].some((entry) => valueEquals(entry, value));
  }

  private setPressed(segment: Segment<T> | null): void {
    if (this.pressed !== segment)
      this.setState(() => {
        this.pressed = segment;
      });
  }

  private request(segment: Segment<T>): void {
    if (this.disabled(segment.value)) return;
    segment.key.currentState?.focusNode.requestFocus();
    if (!segment.selected) this.widget.options.onValueChanged(segment.value);
  }

  private syncSegments(values: readonly T[], groupValue: T | null, colors: readonly Color[]): void {
    const previous = this.segments;
    const reset =
      previous.length !== values.length ||
      !colors.every((color, index) => color.equals(this.lastColors[index]));
    this.lastColors = colors;
    this.segments = values.map((value) => {
      const selected = valueEquals(value, groupValue);
      const existing = previous.find((segment) => valueEquals(value, segment.value));
      if (existing) {
        existing.value = value;
        if (reset) existing.animation.value = selected ? 1 : 0;
        else if (existing.selected !== selected) {
          if (selected) existing.animation.forward();
          else existing.animation.reverse();
        }
        existing.selected = selected;
        return existing;
      }
      const animation = new AnimationController({
        vsync: this,
        duration: 165,
        value: selected ? 1 : 0,
        disableAnimations: () => this.reduceMotion,
      });
      animation.addListener(() => this.setState(() => {}));
      return { value, radioId: this.nextRadioId++, key: new GlobalKey(), animation, selected };
    });
    for (const segment of previous)
      if (!this.segments.includes(segment)) segment.animation.dispose();
    if (
      this.pressed &&
      (!this.segments.includes(this.pressed) || this.disabled(this.pressed.value))
    )
      this.pressed = null;
  }

  override dispose(): void {
    for (const segment of this.segments) segment.animation.dispose();
    super.dispose();
  }

  build(context: BuildContext): Widget {
    const options = this.widget.options;
    const theme = CupertinoTheme.of(context);
    const primary = new Color(theme.primaryColor);
    const resolve = (color: CupertinoColor | null | undefined, fallback: Color) =>
      color == null ? fallback : resolveCupertinoColor(color, context);
    const selected = resolve(options.selectedColor, primary);
    const unselected = resolve(options.unselectedColor, new Color(theme.primaryContrastingColor));
    const border = resolve(options.borderColor, primary);
    const pressed = resolve(options.pressedColor, primary.withOpacity(0.2));
    const disabledSelected = resolve(options.disabledColor, selected.withOpacity(0.5));
    const disabledUnselected = resolve(options.disabledColor, unselected);
    const disabledText = resolve(options.disabledTextColor, defaultDisabledText);
    const groupValue = options.groupValue ?? null;
    const entries = [...options.children];
    this.reduceMotion = context.maybeDependOn(MediaQuery)?.data.disableAnimations ?? false;
    this.syncSegments(
      entries.map(([value]) => value),
      groupValue,
      [selected, unselected, border, pressed, disabledSelected, disabledUnselected, disabledText],
    );
    const inheritedStyle = DefaultTextStyle.of(context)?.style ?? new TextStyle();
    const background: Color[] = [];
    const children = entries.map(([, child], index) => {
      const segment = this.segments[index]!;
      const disabled = this.disabled(segment.value);
      const { selected: active, animation } = segment;
      const text = disabled
        ? disabledText
        : animation.isAnimating
          ? Color.lerp(selected, unselected, animation.value)!
          : active
            ? unselected
            : selected;
      background.push(
        disabled
          ? active
            ? disabledSelected
            : disabledUnselected
          : animation.isAnimating
            ? Color.lerp(active ? pressed : unselected, selected, animation.value)!
            : active
              ? selected
              : this.pressed === segment
                ? pressed
                : unselected,
      );
      const label = new IconTheme(
        new IconThemeData({ color: text }),
        new DefaultTextStyle(
          inheritedStyle.copyWith({ color: text.toARGB32() }),
          new Center(child),
        ),
      );
      return new SegmentFocusButton(
        this.groupToken,
        segment.radioId,
        !disabled,
        new MouseRegion(
          new GestureDetector(
            new Semantics({
              button: true,
              enabled: !disabled,
              selected: active,
              inMutuallyExclusiveGroup: true,
              onTap: disabled ? null : () => this.request(segment),
              child: label,
            }),
            {
              behavior: HitTestBehavior.opaque,
              excludeFromSemantics: true,
              onTapDown: disabled
                ? null
                : () => {
                    if (this.pressed === null && !segment.selected) this.setPressed(segment);
                  },
              onTapCancel: disabled ? null : () => this.setPressed(null),
              onTap: () => {
                if (disabled) return;
                if (this.pressed === segment) {
                  this.setPressed(null);
                  this.request(segment);
                } else {
                  segment.key.currentState?.focusNode.requestFocus();
                }
              },
            },
          ),
          FoundationPlatform.hostEnvironment.kind === 'web'
            ? { cursor: SystemMouseCursors.click }
            : {},
        ),
        segment.key,
      );
    });
    return new RadioGroup({
      typeToken: this.groupToken,
      groupValue: this.segments.find((segment) => segment.selected)?.radioId ?? null,
      onChanged: (id) => {
        const segment = this.segments.find((entry) => entry.radioId === id);
        if (segment && !this.disabled(segment.value)) options.onValueChanged(segment.value);
      },
      child: new Padding(
        options.padding ?? defaultPadding,
        new UnconstrainedBox(
          new SegmentStrip(children, Directionality.of(context) === 'rtl', background, border),
          { constrainedAxis: 'horizontal' },
        ),
      ),
    });
  }
}

class SegmentStrip extends MultiChildRenderObjectWidget {
  constructor(
    children: readonly Widget[],
    readonly rtl: boolean,
    readonly background: readonly Color[],
    readonly border: Color,
  ) {
    super(children);
  }
  createRenderObject(): RenderSegmentStrip {
    return new RenderSegmentStrip(this);
  }
  updateRenderObject(_context: BuildContext, render: RenderSegmentStrip): void {
    render.update(this);
  }
}

class RenderSegmentStrip extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSegmentStrip';
  private readonly paths = new PublishedLayoutValue<readonly (Path | null)[]>([]);
  constructor(private style: SegmentStrip) {
    super();
  }
  update(style: SegmentStrip): void {
    if (this.style.rtl !== style.rtl) this.markNeedsLayout();
    this.style = style;
    this.markNeedsPaint();
  }
  private segmentIntrinsic(
    horizontal: boolean,
    query: (child: RenderBox<RenderObject>) => LayoutResult<number>,
  ): LayoutResult<number> {
    return afterLayout(mapLayout(this.children, query), (measured) =>
      this.requiredLayoutSession.segmentIntrinsic({ horizontal, measured }),
    );
  }
  protected override computeMinIntrinsicWidth(height: number) {
    return this.segmentIntrinsic(true, (c) => c.getMinIntrinsicWidth(height));
  }
  protected override computeMaxIntrinsicWidth(height: number) {
    return this.segmentIntrinsic(true, (c) => c.getMaxIntrinsicWidth(height));
  }
  protected override computeMinIntrinsicHeight(width: number) {
    return this.segmentIntrinsic(false, (c) => c.getMinIntrinsicHeight(width));
  }
  protected override computeMaxIntrinsicHeight(width: number) {
    return this.segmentIntrinsic(false, (c) => c.getMaxIntrinsicHeight(width));
  }
  private measure(constraints: BoxConstraints) {
    return layoutSteps(this, function* () {
      const bounds = taffyBounds(constraints);
      const widths = yield* readLayout(
        mapLayout(this.children, (c) => c.getMaxIntrinsicWidth(Infinity)),
      );
      const width = yield* readLayout(this.requiredLayoutSession.segmentWidth({ bounds, widths }));
      const heights = yield* readLayout(
        mapLayout(this.children, (c) => c.getMaxIntrinsicHeight(width)),
      );
      return this.requiredLayoutSession.segmentStrip({
        bounds,
        width,
        heights,
        rtl: this.style.rtl,
      });
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return afterLayout(this.measure(constraints), (result) => result.size);
  }
  private highestBaseline(query: (child: RenderBox<RenderObject>) => LayoutResult<number | null>) {
    return afterLayout(mapLayout(this.children, query), (values) =>
      this.requiredLayoutSession.highestBaseline(values),
    );
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const placement = yield* readLayout(this.measure(constraints));
      const { width, height } = placement.slot;
      const tight = BoxConstraints.tightFor(width, height);
      return yield* readLayout(
        this.highestBaseline((child) => child.getDryBaseline(tight, baseline)),
      );
    });
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return this.highestBaseline((child) => child.getDistanceToActualBaseline(baseline));
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const placement = yield* readLayout(this.measure(constraints));
      const { width, height } = placement.slot;
      const tight = BoxConstraints.tightFor(width, height);
      const count = this.children.length;
      this.paths.value = yield* readLayout(
        mapLayout(this.children, (child, index) => {
          return layoutSteps(this, function* () {
            yield* readLayout(child.layout(tight, { parentUsesSize: true }));
            const position = this.style.rtl ? count - 1 - index : index;
            const x = placement.offsets[index]!;
            child.layoutOffset = { x, y: 0 };
            if (width <= 0 || height <= 0) return null;
            const shape =
              position === 0 ? leftShape : position === count - 1 ? rightShape : innerShape;
            return shape.getOuterPath(Rect.fromLTWH(x, 0, width, height));
          });
        }),
      );
      return placement.size;
    });
  }
  override paint(context: PaintingContext): void {
    const { background, border } = this.style;
    const stroke = new Paint({ color: border.toARGB32(), style: 'stroke', strokeWidth: 1 });
    this.children.forEach((child, index) => {
      const path = this.paths.value[index];
      if (path) {
        context.drawPath(path, new Paint({ color: background[index]!.toARGB32() }));
        context.drawPath(path, stroke);
      }
      this.paintChild(context, child);
    });
  }
}
