// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Square finite dividers have no user subtree or state boundary. One owner
// computes their box geometry; the canonical decoration owner still paints.
import {
  afterLayout,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import {
  LeafRenderObjectWidget,
  LeafRenderObjectElement,
} from '@urivf/core/framework/widgets/framework';
import type { BuildContext } from '@urivf/core/framework/widgets/framework';
import { Directionality, Localizations } from '@urivf/core/framework/widgets/app-data';
import { RenderConstrainedBox, RenderDecoratedBox } from '@urivf/core/framework/rendering/boxes';
import type { RenderObject, TextBaseline } from '@urivf/core/framework/rendering/object';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import { ImageConfiguration } from '@urivf/core/framework/painting/image-configuration';
import type { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import type { EdgeInsetsDirectional } from '@urivf/core/framework/painting/edge-insets';
import type { Size } from '@urivf/core/ui/geometry';

interface Configuration {
  readonly vertical: boolean;
  readonly extent: number;
  readonly thickness: number;
  readonly margin: EdgeInsetsDirectional;
  readonly decoration: BoxDecoration;
}
const extentConstraints = (c: Configuration) =>
  BoxConstraints.tightFor(c.vertical ? c.extent : undefined, c.vertical ? undefined : c.extent);
class DividerElement extends LeafRenderObjectElement {
  protected override synchronizeRenderObjectChildren(): void {}
}
export class DividerRenderWidget extends LeafRenderObjectWidget {
  constructor(readonly configuration: Configuration) {
    super();
    configuration.decoration.debugAssertIsValid();
  }
  override createElement(): LeafRenderObjectElement {
    return new DividerElement(this);
  }
  createRenderObject(): RenderDivider {
    return new RenderDivider(this.configuration);
  }
  updateRenderObject(context: BuildContext, render: RenderObject): void {
    // Center, margin and decoration originally read these ambient owners in
    // separate pure scopes. Keep their lookup order and distinct directions.
    void context.maybeDependOn(Directionality)?.direction;
    const direction = context.maybeDependOn(Directionality)?.direction ?? null;
    const painting = new ImageConfiguration({
      images: context.services.images ?? null,
      textDirection: context.maybeDependOn(Directionality)?.direction ?? null,
      devicePixelRatio: context.services.readMetrics('scale').scale,
      locale: context.maybeDependOn(Localizations)?.locale ?? null,
    });
    (render as RenderDivider).configure(this.configuration, direction, painting);
  }
}
class RenderDivider extends RenderConstrainedBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderDivider';
  private readonly line: RenderDecoratedBox;
  private direction: 'ltr' | 'rtl' | null = null;
  constructor(private configuration: Configuration) {
    const line = new RenderDecoratedBox(configuration.decoration);
    super(extentConstraints(configuration), line);
    this.line = line;
  }
  configure(
    value: Configuration,
    direction: 'ltr' | 'rtl' | null,
    painting: ImageConfiguration,
  ): void {
    const old = this.configuration;
    this.assertCanMutateLayoutProperty();
    this.additionalConstraints = extentConstraints(value);
    this.line.decoration = value.decoration;
    this.line.configuration = painting;
    if (
      value.vertical !== old.vertical ||
      value.thickness !== old.thickness ||
      !value.margin.equals(old.margin) ||
      direction !== this.direction
    )
      this.markNeedsLayout();
    this.configuration = value;
    this.direction = direction;
  }
  private geometry(constraints: BoxConstraints) {
    const c = this.configuration,
      box = this.additionalConstraints.enforce(constraints);
    box.debugAssertIsValid({ isAppliedConstraint: true });
    return this.requiredLayoutSession.layoutDivider({
      bounds: taffyBounds(box),
      vertical: c.vertical,
      extent: c.extent,
      thickness: c.thickness,
      padding: c.margin.resolve(this.direction),
    });
  }
  protected override computeMinIntrinsicWidth(_height: number): LayoutResult<number> {
    return afterLayout(this.geometry(new BoxConstraints()), (v) => v.intrinsic.width);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.computeMinIntrinsicWidth(height);
  }
  protected override computeMinIntrinsicHeight(_width: number): LayoutResult<number> {
    return afterLayout(this.geometry(new BoxConstraints()), (v) => v.intrinsic.height);
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.computeMinIntrinsicHeight(width);
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return afterLayout(this.geometry(constraints), (v) => v.size);
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    _baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return afterLayout(this.geometry(constraints), () => null);
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const geometry = yield* readLayout(this.geometry(constraints));
      yield* readLayout(
        this.line.layout(BoxConstraints.tight(geometry.line), { parentUsesSize: true }),
      );
      this.line.layoutOffset = geometry.offset;
      return geometry.size;
    });
  }
  override dispose(): void {
    if (this.debugDisposed) return;
    const errors: unknown[] = [];
    try {
      super.dispose();
    } catch (error) {
      errors.push(error);
    }
    if (this.debugDisposed)
      try {
        this.line.dispose();
      } catch (error) {
        errors.push(error);
      }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Divider decoration retirement failed');
  }
}
RenderConstrainedBox._registerGeometryLayoutSemantics(RenderDivider.prototype);
