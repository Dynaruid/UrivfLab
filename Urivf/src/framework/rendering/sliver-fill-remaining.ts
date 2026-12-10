// SPDX-License-Identifier: BSD-3-Clause
// Urivf fill-remaining contract: bounded inner viewport or intrinsic non-scroll content.
import { layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { invariant } from '../../foundation/errors.ts';
import {
  RenderSliverSingleBoxAdapter,
  RenderSliver,
  sliverMetrics,
  sliverGeometry,
  SliverPhysicalParentData,
} from './sliver.ts';
import type { SliverConstraints } from './sliver.ts';
import type { RenderBox } from './object.ts';
import { Axis } from '../painting/basic-types.ts';
import { Offset } from '../../ui/offset.ts';
export interface FillRemainingConfiguration {
  readonly hasScrollBody?: boolean;
  readonly fillOverscroll?: boolean;
}
function validate(value: FillRemainingConfiguration): void {
  invariant(
    (value.hasScrollBody === undefined || typeof value.hasScrollBody === 'boolean') &&
      (value.fillOverscroll === undefined || typeof value.fillOverscroll === 'boolean'),
    'invalid-fill-remaining-mode',
    'Fill remaining flags must be boolean',
  );
  invariant(
    !(value.hasScrollBody ?? true) || !value.fillOverscroll,
    'invalid-fill-remaining-mode',
    'Overscroll fill requires a non-scroll body',
  );
}
export class RenderSliverFillRemaining extends RenderSliverSingleBoxAdapter {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderSliverFillRemaining';
  private scrollBody = true;
  private overscroll = false;
  constructor(
    configuration: FillRemainingConfiguration & { readonly child?: RenderBox | null } = {},
  ) {
    validate(configuration);
    super({ child: configuration.child ?? null });
    this.configure(configuration);
  }
  configure(configuration: FillRemainingConfiguration): void {
    this.assertCanMutateLayoutProperty();
    validate(configuration);
    const scroll = configuration.hasScrollBody ?? true,
      over = configuration.fillOverscroll ?? false;
    if (this.scrollBody === scroll && this.overscroll === over) return;
    this.scrollBody = scroll;
    this.overscroll = over;
    this.markNeedsLayout();
  }
  get hasScrollBody(): boolean {
    return this.scrollBody;
  }
  get fillOverscroll(): boolean {
    return this.overscroll;
  }
  protected override performLayout(constraints: SliverConstraints): LayoutResult<void> {
    return layoutSteps(this, function* () {
      const child = this.child;
      const intrinsic =
        !this.scrollBody && child
          ? yield* readLayout(
              constraints.axis === Axis.vertical
                ? child.getMaxIntrinsicHeight(constraints.crossAxisExtent)
                : child.getMaxIntrinsicWidth(constraints.crossAxisExtent),
            )
          : 0;
      invariant(
        Number.isFinite(intrinsic) && intrinsic >= 0,
        'unbounded-fill-content',
        'Non-scroll fill content requires finite intrinsic extent',
      );
      const plan = yield* readLayout(
        this.requiredLayoutSession.fillRemaining({
          view: sliverMetrics(constraints),
          scroll_body: this.scrollBody,
          overscroll: this.overscroll,
          intrinsic,
          upright: this._getRightWayUp(constraints),
        }),
      );
      const childExtent = plan.extent;
      if (child)
        yield* readLayout(
          child.layout(
            constraints.asBoxConstraints({ minExtent: childExtent, maxExtent: childExtent }),
            { parentUsesSize: true },
          ),
        );
      const g = plan.geometry;
      if (this.calculatePaintOffset !== RenderSliver.prototype.calculatePaintOffset)
        g.layout = Math.min(
          g.paint,
          yield* readLayout(this.calculatePaintOffset(constraints, { from: 0, to: g.scroll })),
        );
      if (this.calculateCacheOffset !== RenderSliver.prototype.calculateCacheOffset)
        g.cache = yield* readLayout(
          this.calculateCacheOffset(constraints, { from: 0, to: g.scroll }),
        );
      this.geometry = sliverGeometry(g);
      if (child) {
        const position = plan.position,
          data = child.parentData;
        invariant(
          data instanceof SliverPhysicalParentData,
          'invalid-fill-parent-data',
          'Fill child requires physical sliver parent data',
        );
        data.paintOffset =
          constraints.axis === Axis.vertical ? new Offset(0, position) : new Offset(position, 0);
      }
    });
  }
}
