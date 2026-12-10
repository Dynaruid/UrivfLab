// SPDX-License-Identifier: BSD-3-Clause
// Reviewed Flutter rendering/wrap.dart; provenance and deliberate pin corrections are in upstream/flutter-coverage.json.
import { managedBoxLayout, managedBoxQuery, registerTaffyBox } from './taffy-tree.ts';
import { execution } from './layout-context.ts';
import { invariant } from '../../foundation/errors.ts';
import type { TaffySession } from '../../hosting/taffy.ts';
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import type { Size, Offset } from '../../ui/geometry.ts';
import type { PaintingContext } from '../painting/context.ts';
import { BoxConstraints } from './constraints.ts';
import { RenderBox, ContainerBoxParentData } from './object.ts';
import type { RenderObject, TextBaseline } from './object.ts';
export type WrapAlignment =
  | 'start'
  | 'end'
  | 'center'
  | 'spaceBetween'
  | 'spaceAround'
  | 'spaceEvenly';
export type WrapCrossAlignment = 'start' | 'end' | 'center';
/** Existing frame replay supports antialiased rectangle clipping. Other Clip modes need the paint/layer expansion. */
export type WrapClipBehavior = 'none' | 'antiAlias';
export interface RenderWrapOptions {
  readonly children?: readonly RenderBox<RenderObject>[];
  readonly taffy?: TaffySession;
  readonly direction?: 'horizontal' | 'vertical';
  readonly alignment?: WrapAlignment;
  readonly spacing?: number;
  readonly runAlignment?: WrapAlignment;
  readonly runSpacing?: number;
  readonly crossAxisAlignment?: WrapCrossAlignment;
  readonly textDirection?: 'ltr' | 'rtl' | null;
  readonly verticalDirection?: 'up' | 'down';
  readonly clipBehavior?: WrapClipBehavior;
}
export class WrapParentData extends ContainerBoxParentData<RenderBox<RenderObject>> {}
interface Measurement {
  readonly size: Size;
  readonly offsets: readonly Offset[];
  readonly constraints: BoxConstraints;
  readonly overflow: boolean;
}
const alignments: readonly WrapAlignment[] = [
  'start',
  'end',
  'center',
  'spaceBetween',
  'spaceAround',
  'spaceEvenly',
];
function choice<T>(value: T, values: readonly T[]): T {
  invariant(values.includes(value), 'invalid-wrap-option', 'Unknown Wrap option');
  return value;
}
function finite(value: number): number {
  invariant(Number.isFinite(value), 'invalid-wrap-spacing', 'Wrap spacing must be finite');
  return value;
}
const wireAlignment = {
  start: 'Start',
  end: 'End',
  center: 'Center',
  spaceBetween: 'SpaceBetween',
  spaceAround: 'SpaceAround',
  spaceEvenly: 'SpaceEvenly',
} as const;
export class RenderWrap extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderWrap';
  private axis: 'horizontal' | 'vertical';
  private mainAlignment: WrapAlignment;
  private gap: number;
  private runsAlignment: WrapAlignment;
  private runGap: number;
  private crossAlignment: WrapCrossAlignment;
  private textFlow: 'ltr' | 'rtl' | null;
  private verticalFlow: 'up' | 'down';
  private clipping: WrapClipBehavior;
  static {
    registerTaffyBox(
      this.prototype,
      (node, dry) => {
        if (!dry) node.validateDirections();
        return { wrap: node.policy() };
      },
      (node, overflow) => node.setOverflow(overflow),
    );
  }
  private policy() {
    const horizontal = this.axis === 'horizontal';
    return {
      horizontal,
      flip_main: horizontal ? this.textFlow === 'rtl' : this.verticalFlow === 'up',
      flip_cross: horizontal ? this.verticalFlow === 'up' : this.textFlow === 'rtl',
      alignment: wireAlignment[this.mainAlignment],
      run_alignment: wireAlignment[this.runsAlignment],
      cross_alignment: wireAlignment[this.crossAlignment],
      spacing: this.gap,
      run_spacing: this.runGap,
    };
  }
  private setOverflow(value: boolean): void {
    if (execution.draft)
      execution.draft.write(this, 'overflow', value, (overflow) => {
        this.visualOverflow = overflow;
      });
    else this.visualOverflow = value;
  }
  private visualOverflow = false;
  constructor(options: RenderWrapOptions = {}) {
    super();
    if (options.taffy) this.setLayoutSession(options.taffy);
    this.axis = choice(options.direction ?? 'horizontal', ['horizontal', 'vertical']);
    this.mainAlignment = choice(options.alignment ?? 'start', alignments);
    this.gap = finite(options.spacing ?? 0);
    this.runsAlignment = choice(options.runAlignment ?? 'start', alignments);
    this.runGap = finite(options.runSpacing ?? 0);
    this.crossAlignment = choice(options.crossAxisAlignment ?? 'start', ['start', 'end', 'center']);
    this.textFlow = choice(options.textDirection ?? null, ['ltr', 'rtl', null]);
    this.verticalFlow = choice(options.verticalDirection ?? 'down', ['up', 'down']);
    this.clipping = choice(options.clipBehavior ?? 'none', ['none', 'antiAlias']);
    if (options.children) this.setChildren(options.children);
  }
  private change<T>(old: T, value: T, assign: () => void): void {
    if (old !== value) {
      assign();
      this.markNeedsLayout();
    }
  }
  get direction(): 'horizontal' | 'vertical' {
    return this.axis;
  }
  set direction(value: 'horizontal' | 'vertical') {
    this.assertCanMutateLayoutProperty();
    choice(value, ['horizontal', 'vertical']);
    this.change(this.axis, value, () => {
      this.axis = value;
    });
  }
  get alignment(): WrapAlignment {
    return this.mainAlignment;
  }
  set alignment(value: WrapAlignment) {
    this.assertCanMutateLayoutProperty();
    choice(value, alignments);
    this.change(this.mainAlignment, value, () => {
      this.mainAlignment = value;
    });
  }
  get spacing(): number {
    return this.gap;
  }
  set spacing(value: number) {
    this.assertCanMutateLayoutProperty();
    finite(value);
    this.change(this.gap, value, () => {
      this.gap = value;
    });
  }
  get runAlignment(): WrapAlignment {
    return this.runsAlignment;
  }
  set runAlignment(value: WrapAlignment) {
    this.assertCanMutateLayoutProperty();
    choice(value, alignments);
    this.change(this.runsAlignment, value, () => {
      this.runsAlignment = value;
    });
  }
  get runSpacing(): number {
    return this.runGap;
  }
  set runSpacing(value: number) {
    this.assertCanMutateLayoutProperty();
    finite(value);
    this.change(this.runGap, value, () => {
      this.runGap = value;
    });
  }
  get crossAxisAlignment(): WrapCrossAlignment {
    return this.crossAlignment;
  }
  set crossAxisAlignment(value: WrapCrossAlignment) {
    this.assertCanMutateLayoutProperty();
    choice(value, ['start', 'end', 'center']);
    this.change(this.crossAlignment, value, () => {
      this.crossAlignment = value;
    });
  }
  get textDirection(): 'ltr' | 'rtl' | null {
    return this.textFlow;
  }
  set textDirection(value: 'ltr' | 'rtl' | null) {
    this.assertCanMutateLayoutProperty();
    choice(value, ['ltr', 'rtl', null]);
    this.change(this.textFlow, value, () => {
      this.textFlow = value;
    });
  }
  get verticalDirection(): 'up' | 'down' {
    return this.verticalFlow;
  }
  set verticalDirection(value: 'up' | 'down') {
    this.assertCanMutateLayoutProperty();
    choice(value, ['up', 'down']);
    this.change(this.verticalFlow, value, () => {
      this.verticalFlow = value;
    });
  }
  get clipBehavior(): WrapClipBehavior {
    return this.clipping;
  }
  set clipBehavior(value: WrapClipBehavior) {
    this.assertCanMutateLayoutProperty();
    choice(value, ['none', 'antiAlias']);
    if (value !== this.clipping) {
      this.clipping = value;
      this.markNeedsPaint();
    }
  }
  override setupParentData(child: RenderObject): void {
    invariant(child instanceof RenderBox, 'invalid-wrap-child', 'Wrap requires box children');
    if (!(child.parentData instanceof WrapParentData)) child.parentData = new WrapParentData();
  }
  private validateDirections(): void {
    const horizontal = this.axis === 'horizontal',
      needs = horizontal
        ? this.children.length > 1 || this.mainAlignment === 'start' || this.mainAlignment === 'end'
        : this.runsAlignment === 'start' ||
          this.runsAlignment === 'end' ||
          this.crossAlignment !== 'center';
    invariant(
      this.textFlow !== null || !needs,
      'missing-wrap-direction',
      'Wrap requires textDirection to resolve horizontal order/start/end',
    );
  }
  private measure(
    constraints: BoxConstraints,
    dry: boolean,
    position = true,
  ): LayoutResult<Measurement> {
    return layoutSteps(this, function* () {
      if (position) this.validateDirections();
      const session = this.layoutSession;
      invariant(session, 'missing-taffy-session', 'Wrap requires a Taffy layout session');
      const horizontal = this.axis === 'horizontal';
      const inner = horizontal
        ? new BoxConstraints(0, constraints.maxWidth)
        : new BoxConstraints(0, Infinity, 0, constraints.maxHeight);
      const sizes: Size[] = [];
      for (const child of this.children) {
        if (dry) sizes.push(yield* readLayout(child.getDryLayout(inner)));
        else {
          yield* readLayout(child.layout(inner, { parentUsesSize: true }));
          sizes.push(child.size);
        }
      }
      const result = session.layoutWrap({
        min_width: constraints.minWidth,
        max_width: constraints.maxWidth,
        min_height: constraints.minHeight,
        max_height: constraints.maxHeight,
        ...this.policy(),
        children: sizes,
      });
      return afterLayout(result, (value) => {
        invariant(
          value.offsets.length === sizes.length,
          'taffy-wrap-offsets',
          'Taffy returned an incorrect number of Wrap offsets',
        );
        return { ...value, constraints: inner };
      });
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      if (session) {
        const managed = yield* readLayout(managedBoxLayout(this, constraints, false, session));
        if (managed !== undefined) return managed;
      }
      const children = this.children;
      return afterLayout(this.measure(constraints, false), (result) => {
        for (let i = 0; i < children.length; i++) children[i]!.layoutOffset = result.offsets[i]!;
        this.setOverflow(result.overflow);
        return result.size;
      });
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      if (session) {
        const managed = yield* readLayout(managedBoxLayout(this, constraints, true, session));
        if (managed !== undefined) return managed;
      }
      return afterLayout(this.measure(constraints, true, false), (result) => result.size);
    });
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      this.validateDirections();
      const session = this.layoutSession;
      const managed =
        session &&
        (yield* readLayout(
          managedBoxQuery(
            this,
            constraints,
            'DryBaseline',
            baseline === 'ideographic' ? 1 : 0,
            session,
          ),
        ));
      if (managed !== undefined) return managed;
      return layoutSteps(this, function* () {
        const result = yield* readLayout(this.measure(constraints, true));
        const slots = [];
        for (const [i, child] of this.children.entries()) {
          const value = yield* readLayout(child.getDryBaseline(result.constraints, baseline));
          slots.push({ offset: result.offsets[i]!.y, baseline: value });
        }
        return this.requiredLayoutSession.positionedBaseline(slots);
      });
    });
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      const managed =
        session &&
        (yield* readLayout(
          managedBoxQuery(
            this,
            this.constraints,
            'Baseline',
            baseline === 'ideographic' ? 1 : 0,
            session,
          ),
        ));
      if (managed !== undefined) return managed;
      return layoutSteps(this, function* () {
        const slots = [];
        for (const child of this.children) {
          const value = yield* readLayout(child.getDistanceToActualBaseline(baseline));
          slots.push({ offset: child.layoutOffset.y, baseline: value });
        }
        return this.requiredLayoutSession.positionedBaseline(slots);
      });
    });
  }
  private intrinsicMain(min: boolean): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const extents: number[] = [];
      for (const child of this.children) {
        const extent =
          this.axis === 'horizontal'
            ? min
              ? yield* readLayout(child.getMinIntrinsicWidth(Infinity))
              : yield* readLayout(child.getMaxIntrinsicWidth(Infinity))
            : min
              ? yield* readLayout(child.getMinIntrinsicHeight(Infinity))
              : yield* readLayout(child.getMaxIntrinsicHeight(Infinity));
        extents.push(extent);
      }
      return this.requiredLayoutSession.wrapIntrinsic({ minimum: min, spacing: this.gap, extents });
    });
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      const managed =
        session &&
        (yield* readLayout(
          managedBoxQuery(this, new BoxConstraints(), 'MinWidth', height, session),
        ));
      if (managed !== undefined) return managed;
      return layoutSteps(this, function* () {
        return this.axis === 'horizontal'
          ? yield* readLayout(this.intrinsicMain(true))
          : (yield* readLayout(this.getDryLayout(new BoxConstraints(0, Infinity, 0, height))))
              .width;
      });
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      const managed =
        session &&
        (yield* readLayout(
          managedBoxQuery(this, new BoxConstraints(), 'MaxWidth', height, session),
        ));
      if (managed !== undefined) return managed;
      return layoutSteps(this, function* () {
        return this.axis === 'horizontal'
          ? yield* readLayout(this.intrinsicMain(false))
          : (yield* readLayout(this.getDryLayout(new BoxConstraints(0, Infinity, 0, height))))
              .width;
      });
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      const managed =
        session &&
        (yield* readLayout(
          managedBoxQuery(this, new BoxConstraints(), 'MinHeight', width, session),
        ));
      if (managed !== undefined) return managed;
      return layoutSteps(this, function* () {
        return this.axis === 'vertical'
          ? yield* readLayout(this.intrinsicMain(true))
          : (yield* readLayout(this.getDryLayout(new BoxConstraints(0, width)))).height;
      });
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const session = this.layoutSession;
      const managed =
        session &&
        (yield* readLayout(
          managedBoxQuery(this, new BoxConstraints(), 'MaxHeight', width, session),
        ));
      if (managed !== undefined) return managed;
      return layoutSteps(this, function* () {
        return this.axis === 'vertical'
          ? yield* readLayout(this.intrinsicMain(false))
          : (yield* readLayout(this.getDryLayout(new BoxConstraints(0, width)))).height;
      });
    });
  }
  override get clips(): boolean {
    return (
      (execution.draft?.read(this, 'overflow', this.visualOverflow) ?? this.visualOverflow) &&
      this.clipping !== 'none'
    );
  }
  override paint(context: PaintingContext): void {
    if (this.clips) {
      context.save();
      context.clip({ x: 0, y: 0, ...this.size });
      try {
        super.paint(context);
      } finally {
        context.restore();
      }
    } else super.paint(context);
  }
}
RenderBox._registerGeometryLayoutSemantics(RenderWrap.prototype);
