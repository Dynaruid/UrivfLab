// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/input_decorator.dart
// Revision: 71e4717a61786faab4c7aa39825989305ed29e8a
import { isEngineLayoutSession, type TaffySession } from '@urivf/core/hosting/taffy';
import type {
  ChildDemand,
  DecorationGeometry,
  DecorationInput,
} from '@urivf/core/hosting/taffy.generated';
import {
  PublishedLayoutValue,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import {
  MultiChildRenderObjectWidget,
  LeafRenderObjectWidget,
} from '@urivf/core/framework/widgets/framework';
import type { Widget, BuildContext } from '@urivf/core/framework/widgets/framework';
import { KeyedSubtree } from '@urivf/core/framework/widgets/basic';
import { ValueKey } from '@urivf/core/foundation/key';
import type { Key } from '@urivf/core/foundation/key';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import { RenderRepaintBoundary } from '@urivf/core/framework/rendering/repaint-boundary';
import type {
  RenderObject,
  TextBaseline,
  PipelineOwner,
} from '@urivf/core/framework/rendering/object';
import type { ValueListenable } from '@urivf/core/foundation/notifier';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import type { PaintingContext } from '@urivf/core/framework/painting/context';
import type { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import type { TextAlignVertical } from '@urivf/core/framework/painting/text-align-vertical';
import {
  ChildSemanticsConfigurationsResultBuilder,
  SemanticsTag,
} from '@urivf/core/framework/semantics/semantics';
import type { SemanticsConfiguration } from '@urivf/core/framework/semantics/semantics';
import { Paint } from '@urivf/core/ui/paint';
import { Rect } from '@urivf/core/ui/rect';
import { multiply } from '@urivf/core/ui/geometry';
import type { Size, Offset, TransformMatrix } from '@urivf/core/ui/geometry';
import { invariant } from '@urivf/core/foundation/errors';
import type { InputBorder } from '../../input-border.ts';

export const finalLabelScale = 0.75;
export const inputExtraPadding = 4;
export const decorationSemanticsTags = {
  prefix: new SemanticsTag('InputDecorator.prefix'),
  prefixIcon: new SemanticsTag('InputDecorator.prefixIcon'),
  suffix: new SemanticsTag('InputDecorator.suffix'),
  suffixIcon: new SemanticsTag('InputDecorator.suffixIcon'),
} as const;
const accessoryTags = Object.values(decorationSemanticsTags);
const subtextCounterPadding = 16;
const subtextGap = 4;

export type DecorationSlot =
  | 'container'
  | 'icon'
  | 'input'
  | 'hint'
  | 'prefixIcon'
  | 'suffixIcon'
  | 'prefix'
  | 'suffix'
  | 'label'
  | 'helperError'
  | 'counter';
export interface DecorationLayoutConfiguration {
  readonly padding: EdgeInsets;
  readonly direction: 'ltr' | 'rtl';
  readonly baseline: TextBaseline;
  readonly floatingLabelHeight: number;
  readonly labelProgress: number;
  readonly labelAlignment: number;
  readonly outline: boolean;
  readonly borderStrokeOffset: number;
  readonly hasLabel: boolean;
  readonly labelVisible: boolean;
  readonly isEmpty: boolean;
  readonly isCollapsed: boolean;
  readonly isDense: boolean;
  readonly maintainHintSize: boolean;
  readonly hintVisible: boolean;
  readonly maintainLabelSize: boolean;
  readonly alignLabelWithHint: boolean;
  readonly density: { readonly width: number; readonly height: number };
  readonly inputGap: number;
  readonly expands: boolean;
  readonly vertical: TextAlignVertical | null;
}
export interface DecorationBorderConfiguration {
  readonly border: InputBorder;
  readonly fill: number;
  readonly direction: 'ltr' | 'rtl';
  readonly progress: number;
}
export class DecorationBorder extends LeafRenderObjectWidget {
  constructor(
    readonly configuration: DecorationBorderConfiguration,
    key: Key | null = null,
    readonly animation: ValueListenable<DecorationBorderConfiguration> | null = null,
  ) {
    super(key);
  }
  createRenderObject(): RenderObject {
    return new RenderDecorationBorder(this.configuration, this.animation);
  }
  updateRenderObject(_context: BuildContext, object: RenderObject): void {
    invariant(
      object instanceof RenderDecorationBorder,
      'invalid-decoration-border',
      'Expected the input border render owner',
    );
    object.configure(this.configuration, this.animation);
  }
}
class RenderDecorationBorder extends RenderRepaintBoundary {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderDecorationBorder';
  private listening = false;
  private readonly animationChanged = () => {
    if (this.attached) this.markNeedsPaintOnly();
  };
  private gapStartValue: number | null = null;
  private gapExtentValue = 0;
  get gapStart(): number | null {
    return this.gapStartValue;
  }
  set gapStart(value: number | null) {
    if (value === this.gapStartValue) return;
    this.gapStartValue = value;
    this.markNeedsPaintOnly();
  }
  get gapExtent(): number {
    return this.gapExtentValue;
  }
  set gapExtent(value: number) {
    if (value === this.gapExtentValue) return;
    this.gapExtentValue = value;
    this.markNeedsPaintOnly();
  }
  protected override get childCountLimit(): number {
    return 0;
  }
  constructor(
    private configuration: DecorationBorderConfiguration,
    private animation: ValueListenable<DecorationBorderConfiguration> | null,
  ) {
    super();
  }
  private startListening(): void {
    if (!this.listening && this.animation && this.attached) {
      this.animation.addListener(this.animationChanged);
      this.listening = true;
    }
  }
  private stopListening(): void {
    if (this.listening) {
      this.listening = false;
      this.animation!.removeListener(this.animationChanged);
    }
  }
  override attach(owner: PipelineOwner): void {
    super.attach(owner);
    this.startListening();
  }
  override detach(): void {
    try {
      super.detach();
    } finally {
      if (!this.attached) this.stopListening();
    }
  }
  override dispose(): void {
    try {
      super.dispose();
    } finally {
      if (this.debugDisposed) this.stopListening();
    }
  }
  configure(
    value: DecorationBorderConfiguration,
    animation: ValueListenable<DecorationBorderConfiguration> | null,
  ): void {
    if (this.animation !== animation) {
      this.stopListening();
      this.animation = animation;
      this.startListening();
    }
    this.configuration = value;
    this.markNeedsPaintOnly();
  }
  protected override computeDryLayout(constraints: BoxConstraints): Size {
    return constraints.smallest;
  }
  protected override performLayout(constraints: BoxConstraints): Size {
    return this.computeDryLayout(constraints);
  }
  override paint(context: PaintingContext): void {
    const c = this.animation?.value ?? this.configuration,
      rect = Rect.fromLTWH(0, 0, this.size.width, this.size.height);
    if (c.fill >>> 24) {
      const options = { textDirection: c.direction };
      const paint = new Paint({ color: c.fill });
      if (c.border.preferPaintInterior) c.border.paintInterior(context, rect, paint, options);
      else context.drawPath(c.border.getOuterPath(rect, options), paint);
    }
    c.border.paint(context, rect, {
      textDirection: c.direction,
      gapStart: this.gapStart,
      gapExtent: this.gapExtent,
      gapPercentage: c.progress,
    });
  }
}
export class DecorationLayout extends MultiChildRenderObjectWidget {
  readonly slots: readonly DecorationSlot[];
  constructor(
    slots: ReadonlyMap<DecorationSlot, Widget>,
    readonly configuration: DecorationLayoutConfiguration,
  ) {
    super([...slots].map(([slot, child]) => new KeyedSubtree({ key: new ValueKey(slot), child })));
    this.slots = Object.freeze([...slots.keys()]);
  }
  createRenderObject(): RenderObject {
    return new RenderInputDecoration(this.slots, this.configuration);
  }
  updateRenderObject(_context: BuildContext, object: RenderObject): void {
    invariant(
      object instanceof RenderInputDecoration,
      'invalid-input-decorator-render',
      'Expected the canonical input decoration render owner',
    );
    object.configure(this.slots, this.configuration);
  }
}
interface Measured {
  readonly size: Size;
  readonly baseline: number;
  readonly constraints: BoxConstraints;
}
interface Measurement {
  readonly size: Size;
  readonly offsets: ReadonlyMap<DecorationSlot, Offset>;
  readonly baseline: number;
  readonly labelScale: number;
  readonly gapStart: number | null;
  readonly gapExtent: number;
  readonly input: Measured;
}
const decorationOrder: readonly DecorationSlot[] = [
  'icon',
  'prefixIcon',
  'suffixIcon',
  'prefix',
  'suffix',
  'counter',
  'helperError',
  'label',
  'input',
  'hint',
  'container',
];
type ChildBaselineGetter = (
  child: RenderBox<RenderObject>,
  box: BoxConstraints,
) => LayoutResult<number | null>;
const zero: Measured = {
  size: { width: 0, height: 0 },
  baseline: 0,
  constraints: new BoxConstraints(),
};
interface MeasuredDecorationSlot {
  demand: ChildDemand;
  width: number;
  height: number;
  baseline: number;
}
interface DecorationPlan {
  slots: MeasuredDecorationSlot[];
  result: DecorationGeometry;
}
const decorationPlans = new WeakMap<TaffySession, Map<string, DecorationPlan[]>>();
function decorationPlanKey({ bounds: b, style: s, present }: DecorationInput): string {
  const p = s.padding;
  return [
    b.min_width,
    b.max_width,
    b.min_height,
    b.max_height,
    present.reduce((mask, value) => (mask << 1) | Number(value), 0),
    p.left,
    p.top,
    p.right,
    p.bottom,
    s.rtl,
    s.floating_height,
    s.progress,
    s.alignment,
    s.outline,
    s.stroke_offset,
    s.label,
    s.inline_label,
    s.inline_hint,
    s.collapsed,
    s.compact,
    s.align_hint,
    s.density,
    s.gap,
    s.expands,
    s.vertical,
  ]
    .map((v) => (Object.is(v, -0) ? '-0' : String(v)))
    .join('/');
}
const layoutFields = [
  'direction',
  'baseline',
  'floatingLabelHeight',
  'labelProgress',
  'labelAlignment',
  'outline',
  'borderStrokeOffset',
  'hasLabel',
  'labelVisible',
  'isEmpty',
  'isCollapsed',
  'isDense',
  'maintainHintSize',
  'hintVisible',
  'maintainLabelSize',
  'alignLabelWithHint',
  'inputGap',
  'expands',
] as const;
const captureLayout = (value: DecorationLayoutConfiguration): DecorationLayoutConfiguration =>
  Object.freeze({ ...value, density: Object.freeze({ ...value.density }) });
export class RenderInputDecoration extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderInputDecoration';
  private readonly applied = new PublishedLayoutValue<Measurement | null>(null);
  private get measured() {
    return this.applied.value;
  }
  private set measured(value: Measurement | null) {
    this.applied.value = value;
  }
  private slots: readonly DecorationSlot[];
  private configuration: DecorationLayoutConfiguration;
  constructor(slots: readonly DecorationSlot[], configuration: DecorationLayoutConfiguration) {
    super();
    this.slots = Object.freeze([...slots]);
    this.configuration = captureLayout(configuration);
  }
  configure(slots: readonly DecorationSlot[], configuration: DecorationLayoutConfiguration): void {
    const previous = this.configuration,
      changed =
        this.slots.length !== slots.length ||
        this.slots.some((slot, index) => slot !== slots[index]) ||
        !previous.padding.equals(configuration.padding) ||
        layoutFields.some((field) => previous[field] !== configuration[field]) ||
        previous.density.width !== configuration.density.width ||
        previous.density.height !== configuration.density.height ||
        previous.vertical?.y !== configuration.vertical?.y;
    this.slots = Object.freeze([...slots]);
    this.configuration = captureLayout(configuration);
    if (changed) this.markNeedsLayout();
  }
  private childFor(slot: DecorationSlot): RenderBox<RenderObject> | undefined {
    return this.children[this.slots.indexOf(slot)];
  }
  get container(): RenderBox<RenderObject> | null {
    return this.childFor('container') ?? null;
  }
  dropdownWidths(height: number): LayoutResult<{ label: number; accessories: number }> {
    return layoutSteps(this, function* () {
      const leading = this.childFor('prefixIcon');
      const trailing = this.childFor('suffixIcon');
      const label = this.childFor('label');
      return {
        label: label
          ? (yield* readLayout(label.getMaxIntrinsicWidth(height))) + inputExtraPadding * 2
          : 0,
        accessories:
          (leading ? (yield* readLayout(leading.getMaxIntrinsicWidth(height))) + 16 : 0) +
          ((yield* readLayout(trailing?.getMaxIntrinsicWidth(height))) ?? 0),
      };
    });
  }
  private measure(constraints: BoxConstraints, dry: boolean): LayoutResult<Measurement> {
    return layoutSteps(this, function* () {
      invariant(
        constraints.hasBoundedWidth,
        'unbounded-input-decoration',
        'InputDecorator requires bounded width',
      );
      const c = this.configuration;
      const measured = new Map<DecorationSlot, Measured>();
      const offsets = new Map<DecorationSlot, Offset>();
      const baselineFor: ChildBaselineGetter = dry
        ? (child, box) => child.getDryBaseline(box, c.baseline)
        : (child) => child.getDistanceToActualBaseline(c.baseline);
      invariant(
        !c.expands || constraints.hasBoundedHeight,
        'unbounded-expanded-input',
        'Expanded input requires bounded height',
      );
      const diagnostics = this.owner?._frameDiagnostics;
      const measure = (
        slot: DecorationSlot,
        box: BoxConstraints,
        alignToBaseline = true,
      ): LayoutResult<Measured> => {
        return layoutSteps(this, function* () {
          const child = this.childFor(slot);
          if (!child) return zero;
          const began = diagnostics?.recorder.now();
          const size = dry
            ? yield* readLayout(child.getDryLayout(box))
            : (yield* readLayout(child.layout(box, { parentUsesSize: true })), child.size);
          const baselineBegan = diagnostics?.recorder.recordDecoration(
            diagnostics.token,
            'input-decoration-size',
            slot,
            dry,
            began!,
          );
          const baseline = alignToBaseline
            ? ((yield* readLayout(baselineFor(child, box))) ?? size.height)
            : 0;
          if (alignToBaseline)
            diagnostics?.recorder.recordDecoration(
              diagnostics.token,
              'input-decoration-baseline',
              slot,
              dry,
              baselineBegan!,
            );
          const value = { size, baseline, constraints: box };
          measured.set(slot, value);
          return value;
        });
      };
      const present = decorationOrder.map((slot) => !!this.childFor(slot));
      const request = {
        bounds: taffyBounds(constraints),
        present,
        style: {
          padding: c.padding,
          rtl: c.direction === 'rtl',
          floating_height: c.floatingLabelHeight,
          progress: c.labelProgress,
          alignment: c.labelAlignment,
          outline: c.outline,
          stroke_offset: c.borderStrokeOffset,
          label: c.hasLabel,
          inline_label:
            c.hasLabel && c.labelProgress === 0 && (c.labelVisible || c.maintainLabelSize),
          inline_hint: c.maintainHintSize || (c.isEmpty && c.hintVisible),
          collapsed: c.isCollapsed,
          compact: c.isDense || c.isCollapsed || c.expands,
          align_hint: c.alignLabelWithHint,
          density: c.density.height,
          gap: c.inputGap,
          expands: c.expands,
          vertical: c.vertical?.y ?? null,
        },
        measured: decorationOrder.map(() => null as Measured | null),
      };
      const session = this.requiredLayoutSession;
      let cache = decorationPlans.get(session);
      if (!cache && isEngineLayoutSession(session))
        decorationPlans.set(session, (cache = new Map()));
      const key = cache ? decorationPlanKey(request) : '';
      const previous = cache?.get(key) ?? [];
      let matches = previous;
      const slots: MeasuredDecorationSlot[] = [];
      for (;;) {
        // Every real child and baseline is queried in Rust's original order.
        // On a different answer resume with the answers already obtained.
        const plan = matches[0],
          known = plan?.slots[slots.length];
        const step = plan
          ? { demands: known ? [known.demand] : [], result: known ? null : plan.result }
          : yield* readLayout(session.inputDecoration(request));
        if (step.result) {
          const r = step.result;
          if (cache && !plan) {
            if (!cache.has(key) && cache.size >= 64) cache.delete(cache.keys().next().value!);
            cache.set(key, [
              {
                slots,
                result: {
                  ...r,
                  size: Object.freeze({ ...r.size }),
                  offsets: r.offsets.map((v) => Object.freeze({ ...v })),
                },
              },
              ...previous.slice(0, 3),
            ]);
          }
          for (const [i, slot] of decorationOrder.entries())
            if (present[i]) offsets.set(slot, r.offsets[i]!);
          return {
            size: r.size,
            offsets,
            baseline: r.baseline,
            input: measured.get('input') ?? zero,
            labelScale: r.scale,
            gapStart: r.gap_start,
            gapExtent: r.gap_extent,
          };
        }
        invariant(
          step.demands.length,
          'invalid-decoration-demand',
          'Input decoration made no progress',
        );
        for (const d of step.demands) {
          invariant(
            present[d.index] && !request.measured[d.index],
            'invalid-decoration-demand',
            'Input decoration requested an invalid slot',
          );
          const b = d.bounds;
          const actual = yield* readLayout(
            measure(
              decorationOrder[d.index]!,
              new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height),
              d.baseline,
            ),
          );
          request.measured[d.index] = actual;
          if (cache) {
            const i = slots.length;
            matches = matches.filter((candidate) => {
              const prior = candidate.slots[i];
              return (
                prior &&
                Object.is(prior.width, actual.size.width) &&
                Object.is(prior.height, actual.size.height) &&
                Object.is(prior.baseline, actual.baseline)
              );
            });
            slots.push({
              demand: d,
              width: actual.size.width,
              height: actual.size.height,
              baseline: actual.baseline,
            });
          }
        }
      }
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const measured = yield* readLayout(this.measure(constraints, false));
      this.measured = measured;
      this.slots.forEach((slot, index) => {
        const offset = measured.offsets.get(slot);
        if (offset) this.children[index]!.layoutOffset = offset;
      });
      const border = this.childFor('container');
      if (border instanceof RenderDecorationBorder) {
        border.gapStart = measured.gapStart;
        border.gapExtent = measured.gapExtent;
      }
      return measured.size;
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.measure(constraints, true))).size;
    });
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const measured = yield* readLayout(this.measure(constraints, true));
      const input = this.childFor('input');
      if (!input || baseline === this.configuration.baseline) return measured.baseline;
      const target =
        (yield* readLayout(input.getDryBaseline(measured.input.constraints, baseline))) ??
        measured.input.size.height;
      return measured.baseline + target - measured.input.baseline;
    });
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const measured = this.measured;
      if (!measured) return null;
      const input = this.childFor('input');
      if (!input || baseline === this.configuration.baseline) return measured.baseline;
      const target =
        (yield* readLayout(input.getDistanceToActualBaseline(baseline))) ??
        measured.input.size.height;
      return measured.baseline + target - measured.input.baseline;
    });
  }
  protected override childTransform(child: RenderObject): TransformMatrix {
    const matrix = super.childTransform(child),
      scale = this.measured?.labelScale ?? 1;
    return child === this.childFor('label') ? multiply(matrix, [scale, 0, 0, scale, 0, 0]) : matrix;
  }
  private intrinsicWidth(max: boolean, height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const c = this.configuration,
        p = c.padding,
        get = (slot: DecorationSlot) => {
          return layoutSteps(this, function* () {
            const child = this.childFor(slot);
            return child
              ? max
                ? yield* readLayout(child.getMaxIntrinsicWidth(height))
                : yield* readLayout(child.getMinIntrinsicWidth(height))
              : 0;
          });
        };
      const start = this.childFor('prefixIcon')
          ? (yield* readLayout(get('prefixIcon'))) + inputExtraPadding
          : p.left + c.inputGap,
        finish = this.childFor('suffixIcon')
          ? (yield* readLayout(get('suffixIcon'))) + inputExtraPadding
          : p.right + c.inputGap;
      const content =
        Math.max(
          yield* readLayout(get('input')),
          c.maintainHintSize || (c.isEmpty && c.hintVisible) ? yield* readLayout(get('hint')) : 0,
          c.labelVisible || c.maintainLabelSize ? yield* readLayout(get('label')) : 0,
        ) +
        (yield* readLayout(get('prefix'))) +
        (yield* readLayout(get('suffix')));
      return (
        (yield* readLayout(get('icon'))) +
        Math.max(
          start + content + finish,
          p.horizontal +
            c.inputGap * 2 +
            (yield* readLayout(get('helperError'))) +
            (yield* readLayout(get('counter'))) +
            (this.childFor('counter') ? subtextCounterPadding : 0),
        )
      );
    });
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.intrinsicWidth(false, height);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.intrinsicWidth(true, height);
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const c = this.configuration;
      const h = (slot: DecorationSlot, available: number) =>
        layoutSteps(this, function* () {
          return (yield* readLayout(this.childFor(slot)?.getMinIntrinsicHeight(available))) ?? 0;
        });
      const w = (slot: DecorationSlot, height: number) =>
        layoutSteps(this, function* () {
          return (yield* readLayout(this.childFor(slot)?.getMinIntrinsicWidth(height))) ?? 0;
        });
      const icon = yield* readLayout(h('icon', width));
      const containerWidth = Math.max(0, width - (yield* readLayout(w('icon', icon))));
      const prefixIcon = yield* readLayout(h('prefixIcon', containerWidth));
      const suffixIcon = yield* readLayout(h('suffixIcon', containerWidth));
      const contentWidth = Math.max(0, containerWidth - c.padding.horizontal - c.inputGap * 2);
      const counter = yield* readLayout(h('counter', contentWidth));
      const counterWidth = this.childFor('counter')
        ? (yield* readLayout(w('counter', counter))) + subtextCounterPadding
        : 0;
      const helper = yield* readLayout(h('helperError', Math.max(0, contentWidth - counterWidth)));
      const subtext = Math.max(counter, helper);
      const prefix = yield* readLayout(h('prefix', contentWidth));
      const suffix = yield* readLayout(h('suffix', contentWidth));
      const inputWidth = Math.max(
        0,
        contentWidth -
          (yield* readLayout(w('prefix', prefix))) -
          (yield* readLayout(w('suffix', suffix))) -
          (yield* readLayout(w('prefixIcon', prefixIcon))) -
          (yield* readLayout(w('suffixIcon', suffixIcon))),
      );
      const hint = c.isEmpty && c.hintVisible ? yield* readLayout(h('hint', inputWidth)) : 0;
      const label = this.childFor('label') ? c.floatingLabelHeight : 0;
      const height =
        c.padding.vertical +
        label +
        Math.max(yield* readLayout(h('input', inputWidth)), hint, prefix, suffix) +
        c.density.height;
      const minHeight = c.isDense || c.expands ? 0 : 48;
      return (
        Math.max(icon, height, prefixIcon, suffixIcon, minHeight) +
        (subtext ? subtext + subtextGap : 0)
      );
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.computeMinIntrinsicHeight(width);
  }
  private readonly groupDecorationSemantics = (children: readonly SemanticsConfiguration[]) => {
    const result = new ChildSemanticsConfigurationsResultBuilder();
    const groups = new Map<SemanticsTag, SemanticsConfiguration[]>();
    for (const child of children) {
      const tag = accessoryTags.find((candidate) => child.tagsChildrenWith(candidate));
      if (tag) {
        let group = groups.get(tag);
        if (!group) groups.set(tag, (group = []));
        group.push(child);
      } else result.markAsMergeUp(child);
    }
    for (const group of groups.values()) result.markAsSiblingMergeGroup(group);
    return result.build();
  };
  override describeSemanticsConfiguration(config: SemanticsConfiguration): void {
    super.describeSemanticsConfiguration(config);
    config.childConfigurationsDelegate = this.groupDecorationSemantics;
  }
}
RenderBox._registerInputGeometryHooks(RenderInputDecoration.prototype, undefined, false);
