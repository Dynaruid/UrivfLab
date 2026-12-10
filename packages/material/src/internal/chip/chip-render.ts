// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/chip.dart @ 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  PublishedLayoutValue,
  afterLayout,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import {
  MultiChildRenderObjectWidget,
  SingleChildRenderObjectWidget,
} from '@urivf/core/framework/widgets/framework';
import type { Widget, BuildContext } from '@urivf/core/framework/widgets/framework';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import { RenderBox, RenderObject } from '@urivf/core/framework/rendering/object';
import type {
  PipelineOwner,
  HitTestEntry,
  TextBaseline,
} from '@urivf/core/framework/rendering/object';
import { RenderConstrainedBox, RenderProxyBox } from '@urivf/core/framework/rendering/boxes';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import { LayerHandle, type OpacityLayer } from '@urivf/core/framework/rendering/layer';
import type { PaintingContext } from '@urivf/core/framework/painting/context';
import type { SemanticsConfiguration } from '@urivf/core/framework/semantics/semantics';
import type { Animation } from '@urivf/core/framework/animation/animation';
import { AnimationStatus } from '@urivf/core/framework/animation/animation';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import type { ShapeBorder } from '@urivf/core/framework/painting/borders';
import { Color } from '@urivf/core/ui/color';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { Rect } from '@urivf/core/ui/rect';
import { Offset } from '@urivf/core/ui/offset';
import type { Size, TransformMatrix } from '@urivf/core/ui/geometry';
import { identity, multiply, contains } from '@urivf/core/ui/geometry';
import { invariant } from '@urivf/core/foundation/errors';
import type { VisualDensity } from '../../theme-data.ts';
export interface ChipRenderTheme {
  readonly avatar: Widget;
  readonly label: Widget;
  readonly deleteIcon: Widget;
  readonly brightness: 'light' | 'dark';
  readonly padding: EdgeInsets;
  readonly visualDensity: VisualDensity;
  readonly labelPadding: EdgeInsets;
  readonly showAvatar: boolean;
  readonly showCheckmark: boolean;
  readonly checkmarkColor: Color | null;
  readonly canTapBody: boolean;
}
export interface ChipRenderOptions {
  readonly theme: ChipRenderTheme;
  readonly checkmarkAnimation: Animation<number>;
  readonly avatarDrawerAnimation: Animation<number>;
  readonly deleteDrawerAnimation: Animation<number>;
  readonly enableAnimation: Animation<number>;
  readonly avatarBorder: ShapeBorder;
  readonly avatarBoxConstraints: BoxConstraints | null;
  readonly deleteIconBoxConstraints: BoxConstraints | null;
}
export class ChipRenderWidget extends MultiChildRenderObjectWidget {
  constructor(readonly options: ChipRenderOptions) {
    super(
      [options.theme.avatar, options.theme.label, options.theme.deleteIcon].map(
        (child) => new ChipSlot(child),
      ),
    );
  }
  createRenderObject(context: BuildContext): RenderObject {
    return new RenderChip(this.options, Directionality.of(context));
  }
  override updateRenderObject(context: BuildContext, render: RenderObject): void {
    invariant(
      render instanceof RenderChip,
      'invalid-chip-render',
      'Chip requires its owning render box',
    );
    render.configure(this.options, Directionality.of(context));
  }
}
export function hitIsOnDeleteIcon(
  padding: EdgeInsets,
  labelPadding: EdgeInsets,
  position: {
    readonly x: number;
    readonly y: number;
  },
  chipSize: Size,
  deleteButtonSize: Size,
  direction: 'ltr' | 'rtl',
): boolean {
  const width = chipSize.width - padding.horizontal,
    x = position.x - padding.left,
    accessible = Math.min(
      width * 0.499,
      Math.min(labelPadding.right + deleteButtonSize.width, 24 + deleteButtonSize.width / 2),
    );
  return direction === 'ltr' ? x >= width - accessible : x <= accessible;
}
export class RenderChip extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderChip';
  private options: ChipRenderOptions;
  private direction: 'ltr' | 'rtl';
  private readonly deleteRect = new PublishedLayoutValue(Rect.zero);
  private readonly pressRect = new PublishedLayoutValue(Rect.zero);
  private readonly avatarOpacity = new LayerHandle<OpacityLayer>();
  private readonly labelOpacity = new LayerHandle<OpacityLayer>();
  private readonly deleteOpacity = new LayerHandle<OpacityLayer>();
  private subscriptions: { animation: Animation<number>; listener: () => void }[] = [];
  private readonly layoutChanged = () => {
    if (this.attached) this.markNeedsLayout();
  };
  private readonly paintChanged = () => {
    if (this.attached) this.markNeedsPaint();
  };
  constructor(options: ChipRenderOptions, direction: 'ltr' | 'rtl') {
    super();
    this.options = options;
    this.direction = direction;
  }
  protected override get childCountLimit(): number {
    return 3;
  }
  get theme(): ChipRenderTheme {
    return this.options.theme;
  }
  get avatar(): RenderBox<RenderObject> {
    return this.children[0]!;
  }
  get label(): RenderBox<RenderObject> {
    return this.children[1]!;
  }
  get deleteIcon(): RenderBox<RenderObject> {
    return this.children[2]!;
  }
  get deleteIconShowing(): boolean {
    return !this.options.deleteDrawerAnimation.isDismissed;
  }
  private startListening(): void {
    if (this.subscriptions.length || !this.attached) return;
    const options = this.options;
    try {
      for (const entry of [
        { animation: options.checkmarkAnimation, listener: this.paintChanged },
        { animation: options.avatarDrawerAnimation, listener: this.layoutChanged },
        { animation: options.deleteDrawerAnimation, listener: this.layoutChanged },
        { animation: options.enableAnimation, listener: this.paintChanged },
      ]) {
        this.subscriptions.push(entry);
        entry.animation.addListener(entry.listener);
      }
    } catch (error) {
      this.stopListening();
      throw error;
    }
  }
  private stopListening(): void {
    const entries = this.subscriptions;
    this.subscriptions = [];
    const errors: unknown[] = [];
    for (const entry of entries)
      try {
        entry.animation.removeListener(entry.listener);
      } catch (error) {
        errors.push(error);
      }
    if (errors.length) throw new AggregateError(errors, 'Chip animation listeners did not retire');
  }
  configure(options: ChipRenderOptions, direction: 'ltr' | 'rtl'): void {
    this.stopListening();
    this.options = options;
    this.direction = direction;
    this.startListening();
    this.markNeedsLayout();
    this.markNeedsPaint();
  }
  override attach(owner: PipelineOwner): void {
    super.attach(owner);
    this.startListening();
  }
  override detach(): void {
    try {
      super.detach();
    } finally {
      if (!this.attached) this.releaseResources();
    }
  }
  override dispose(): void {
    try {
      super.dispose();
    } finally {
      if (this.debugDisposed) this.releaseResources();
    }
  }
  private releaseResources(): void {
    try {
      this.stopListening();
    } finally {
      this.avatarOpacity.dispose();
      this.labelOpacity.dispose();
      this.deleteOpacity.dispose();
    }
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const extents = [
        yield* readLayout(this.avatar.getMinIntrinsicWidth(height)),
        yield* readLayout(this.label.getMinIntrinsicWidth(height)),
        yield* readLayout(this.deleteIcon.getMinIntrinsicWidth(height)),
      ];
      return this.requiredLayoutSession.chipIntrinsic({
        horizontal: true,
        padding: this.theme.padding.horizontal,
        label_padding: this.theme.labelPadding.horizontal,
        extents,
      });
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const extents = [
        yield* readLayout(this.avatar.getMaxIntrinsicWidth(height)),
        yield* readLayout(this.label.getMaxIntrinsicWidth(height)),
        yield* readLayout(this.deleteIcon.getMaxIntrinsicWidth(height)),
      ];
      return this.requiredLayoutSession.chipIntrinsic({
        horizontal: true,
        padding: this.theme.padding.horizontal,
        label_padding: this.theme.labelPadding.horizontal,
        extents,
      });
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.chipIntrinsic({
        horizontal: false,
        padding: this.theme.padding.vertical,
        label_padding: this.theme.labelPadding.vertical,
        extents: [yield* readLayout(this.label.getMinIntrinsicHeight(width))],
      });
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.computeMinIntrinsicHeight(width);
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const value = yield* readLayout(this.label.getDistanceToActualBaseline(baseline));
      return value === null ? null : value + this.label.layoutOffset.y;
    });
  }
  private sizes(constraints: BoxConstraints, dry: boolean) {
    return layoutSteps(this, function* () {
      const t = this.theme,
        o = this.options,
        raw = yield* readLayout(this.label.getDryLayout(constraints.loosen()));
      const style = {
        padding: t.padding,
        label_padding: t.labelPadding,
        density: t.visualDensity.baseSizeAdjustment.dy,
        avatar: t.showAvatar,
        checkmark: t.showCheckmark,
        delete: this.deleteIconShowing,
        body: t.canTapBody,
        rtl: this.direction === 'rtl',
        avatar_progress: o.avatarDrawerAnimation.value,
        delete_progress: o.deleteDrawerAnimation.value,
      };
      const input = {
        bounds: taffyBounds(constraints),
        style,
        raw,
        avatar: null as Size | null,
        delete: null as Size | null,
        label: null as Size | null,
      };
      const measure = (child: RenderBox<RenderObject>, box: BoxConstraints) =>
        dry
          ? child.getDryLayout(box)
          : afterLayout(child.layout(box, { parentUsesSize: true }), () => child.size);
      const session = this.requiredLayoutSession;
      const { icon_extent } = yield* readLayout(session.layoutChip(input));
      const icons = BoxConstraints.tightFor(icon_extent, icon_extent);
      input.avatar = yield* readLayout(measure(this.avatar, o.avatarBoxConstraints ?? icons));
      input.delete = yield* readLayout(
        measure(this.deleteIcon, o.deleteIconBoxConstraints ?? icons),
      );
      const b = (yield* readLayout(session.layoutChip(input))).label_bounds!;
      const labelConstraints = new BoxConstraints(
        b.min_width,
        b.max_width,
        b.min_height,
        b.max_height,
      );
      input.label = yield* readLayout(measure(this.label, labelConstraints));
      const placement = (yield* readLayout(session.layoutChip(input))).placement!;
      return { placement, labelConstraints };
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    return afterLayout(this.sizes(c, true), (s) => s.placement.size);
  }
  protected override computeDryBaseline(
    c: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const s = yield* readLayout(this.sizes(c, true));
      const value = yield* readLayout(this.label.getDryBaseline(s.labelConstraints, baseline));
      return this.requiredLayoutSession.positionedBaseline([
        { offset: s.placement.dry_label_y, baseline: value },
      ]);
    });
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return afterLayout(this.sizes(c, false), ({ placement: g }) => {
      this.avatar.layoutOffset = g.avatar;
      this.label.layoutOffset = g.label;
      this.deleteIcon.layoutOffset = g.delete;
      this.pressRect.value = Rect.fromLTWH(g.press.x, 0, g.press.width, g.press.height);
      this.deleteRect.value = Rect.fromLTWH(g.remove.x, 0, g.remove.width, g.remove.height);
      return g.size;
    });
  }
  protected override hitTestSelf(position: { readonly x: number; readonly y: number }): boolean {
    return this.deleteRect.value.contains(position) || this.pressRect.value.contains(position);
  }
  override hitTest(
    position: {
      readonly x: number;
      readonly y: number;
    },
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    if (
      !contains(
        {
          x: 0,
          y: 0,
          ...this.size,
        },
        position,
      )
    )
      return false;
    const child = hitIsOnDeleteIcon(
        this.theme.padding,
        this.theme.labelPadding,
        position,
        this.size,
        this.deleteIcon.size,
        this.direction,
      )
        ? this.deleteIcon
        : this.label,
      center = { x: child.size.width / 2, y: child.size.height / 2 },
      matrix: TransformMatrix = [0, 0, 0, 0, center.x, center.y];
    return child.hitTest(center, result, multiply(matrix, toLocal)) || this.hitTestSelf(position);
  }
  private boxRect(child: RenderBox<RenderObject>): Rect {
    return Rect.fromLTWH(
      child.layoutOffset.x,
      child.layoutOffset.y,
      child.size.width,
      child.size.height,
    );
  }
  private get disabledColor(): Color {
    const color = new Color(this.theme.brightness === 'light' ? 0xffffffff : 0xff000000);
    return this.options.enableAnimation.isCompleted
      ? new Color(0xffffffff)
      : Color.lerp(color.withAlpha(0x61), color, this.options.enableAnimation.value)!;
  }
  private paintGroup(
    context: PaintingContext,
    child: RenderBox<RenderObject>,
    opacity: LayerHandle<OpacityLayer>,
    paint: (context: PaintingContext) => void,
  ): void {
    const color = this.disabledColor;
    if (color.alpha === 255) {
      opacity.dispose();
      paint(context);
      return;
    }
    if (this.needsCompositing) {
      opacity.layer = context.pushOpacity(Offset.zero, color.alpha, paint, opacity.layer);
      return;
    }
    opacity.dispose();
    context.saveLayer(this.boxRect(child).inflate(20), new Paint({ color: color.toARGB32() }));
    try {
      paint(context);
    } finally {
      context.restore();
    }
  }
  private paintCheck(context: PaintingContext): void {
    const t = this.theme,
      o = this.options,
      animation = o.checkmarkAnimation;
    if (!t.showCheckmark || animation.isDismissed) return;
    if (t.showAvatar) {
      const rect = this.boxRect(this.avatar),
        paint = new Paint({
          color: Color.lerp(
            new Color(0x00000000),
            new Color(0x60191919),
            animation.value,
          )!.toARGB32(),
          blendMode: 'srcATop',
        });
      if (o.avatarBorder.preferPaintInterior) o.avatarBorder.paintInterior(context, rect, paint);
      else context.drawPath(o.avatarBorder.getOuterPath(rect), paint);
    }
    const fallback =
        t.brightness === 'light'
          ? t.showAvatar
            ? 0xffffffff
            : 0xde000000
          : t.showAvatar
            ? 0xff000000
            : 0xdeffffff,
      base = t.checkmarkColor ?? new Color(fallback),
      reverse = animation.status === AnimationStatus.reverse,
      color = reverse ? Color.lerp(new Color(0x00000000), base, animation.value)! : base,
      phase = reverse ? 1 : animation.value;
    if (phase === 0) return;
    const size = this.avatar.size.height * 0.75,
      origin = {
        x: this.avatar.layoutOffset.x + this.avatar.size.height * 0.125,
        y: this.avatar.layoutOffset.y + this.avatar.size.height * 0.125,
      },
      start = { x: size * 0.15, y: size * 0.45 },
      mid = { x: size * 0.4, y: size * 0.7 },
      end = { x: size * 0.85, y: size * 0.25 },
      path = new Path();
    path.moveTo(origin.x + start.x, origin.y + start.y);
    if (phase < 0.5) {
      const q = phase * 2;
      path.lineTo(
        origin.x + start.x + (mid.x - start.x) * q,
        origin.y + start.y + (mid.y - start.y) * q,
      );
    } else {
      const q = (phase - 0.5) * 2;
      path.lineTo(origin.x + mid.x, origin.y + mid.y);
      path.lineTo(origin.x + mid.x + (end.x - mid.x) * q, origin.y + mid.y + (end.y - mid.y) * q);
    }
    context.drawPath(
      path,
      new Paint({
        color: color.toARGB32(),
        style: 'stroke',
        strokeWidth: (2 * this.avatar.size.height) / 24,
      }),
    );
  }
  override paint(context: PaintingContext): void {
    if (this.theme.showAvatar || !this.options.avatarDrawerAnimation.isDismissed) {
      this.paintGroup(context, this.avatar, this.avatarOpacity, (group) => {
        this.paintChild(group, this.avatar);
        this.paintCheck(group);
      });
    } else {
      this.avatarOpacity.dispose();
    }
    if (this.deleteIconShowing) {
      this.paintGroup(context, this.deleteIcon, this.deleteOpacity, (group) => {
        this.paintChild(group, this.deleteIcon);
      });
    } else {
      this.deleteOpacity.dispose();
    }
    this.paintGroup(context, this.label, this.labelOpacity, (group) => {
      this.paintChild(group, this.label);
    });
  }
}
export class ChipRedirectingHitDetectionWidget extends SingleChildRenderObjectWidget {
  constructor(
    child: Widget,
    readonly constraints: BoxConstraints,
  ) {
    super(child);
  }
  createRenderObject(): RenderObject {
    return new RenderChipRedirectingHitDetection(this.constraints);
  }
  override updateRenderObject(_context: BuildContext, render: RenderObject): void {
    invariant(
      render instanceof RenderChipRedirectingHitDetection,
      'invalid-chip-hit-render',
      'Chip tap padding requires its owning render box',
    );
    render.additionalConstraints = this.constraints;
  }
}
class RenderChipRedirectingHitDetection extends RenderConstrainedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderChipRedirectingHitDetection';
  override hitTest(
    position: {
      readonly x: number;
      readonly y: number;
    },
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    if (
      !contains(
        {
          x: 0,
          y: 0,
          ...this.size,
        },
        position,
      ) ||
      !this.child
    )
      return false;
    const center = { x: position.x, y: this.size.height / 2 },
      matrix: TransformMatrix = [0, 0, 0, 0, center.x, center.y];
    return this.child.hitTest(center, result, multiply(matrix, toLocal));
  }
}
export class EnsureMinSemanticsSize extends SingleChildRenderObjectWidget {
  constructor(
    child: Widget,
    readonly semanticSize: Size,
  ) {
    super(child);
  }
  createRenderObject(): RenderObject {
    return new RenderEnsureMinSemanticsSize(this.semanticSize);
  }
  override updateRenderObject(_context: BuildContext, render: RenderObject): void {
    invariant(
      render instanceof RenderEnsureMinSemanticsSize,
      'invalid-chip-semantics-render',
      'Chip delete semantics requires its owning render box',
    );
    render.semanticSize = this.semanticSize;
  }
}
class RenderEnsureMinSemanticsSize extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderEnsureMinSemanticsSize';
  constructor(private minimum: Size) {
    super();
  }
  get semanticSize(): Size {
    return this.minimum;
  }
  set semanticSize(value: Size) {
    if (value.width === this.minimum.width && value.height === this.minimum.height) return;
    this.minimum = value;
    this.markNeedsSemanticsUpdate();
  }
  protected override get hasSourceSemanticsConfiguration(): boolean {
    return true;
  }
  override describeSemanticsConfiguration(config: SemanticsConfiguration): void {
    super.describeSemanticsConfiguration(config);
    config.isSemanticBoundary = true;
    config.isButton = true;
  }
  override get semanticBounds(): Rect {
    return Rect.fromCenter({
      center: new Offset(this.size.width / 2, this.size.height / 2),
      width: Math.max(this.minimum.width, this.size.width),
      height: Math.max(this.minimum.height, this.size.height),
    });
  }
}

class ChipSlot extends SingleChildRenderObjectWidget {
  constructor(child: Widget) {
    super(child);
  }
  createRenderObject(): RenderObject {
    return new RenderChipSlot();
  }
}
class RenderChipSlot extends RenderProxyBox {}
