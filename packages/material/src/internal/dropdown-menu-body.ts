// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/dropdown_menu.dart
// Revision: 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  mapLayout,
  PublishedLayoutValue,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import type { PaintingContext } from '@urivf/core/framework/painting/context';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import type { HitTestEntry, RenderObject } from '@urivf/core/framework/rendering/object';
import { MultiChildRenderObjectWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import type { Offset, Size, TransformMatrix } from '@urivf/core/ui/geometry';
import { RenderInputDecoration } from './input/input-decorator-layout.ts';

export const minimumDropdownWidth = 112;

export class DropdownMenuBody extends MultiChildRenderObjectWidget {
  constructor(
    field: Widget,
    readonly probes: readonly Widget[] | null,
    readonly width: number | null,
  ) {
    super(probes ? [field, ...probes] : [field]);
  }

  override createRenderObject(): RenderDropdownMenuBody {
    return new RenderDropdownMenuBody(this.width, this.probes !== null);
  }
  override updateRenderObject(_context: BuildContext, render: RenderObject): void {
    if (render instanceof RenderDropdownMenuBody)
      render.configure(this.width, this.probes !== null);
  }
}

class RenderDropdownMenuBody extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderDropdownMenuBody';
  private readonly lastItemWidth = new PublishedLayoutValue(0);
  constructor(
    private width: number | null,
    private measuringItems: boolean,
  ) {
    super();
  }

  configure(width: number | null, measuringItems: boolean): void {
    if (this.width === width && this.measuringItems === measuringItems) return;
    this.width = width;
    this.measuringItems = measuringItems;
    this.markNeedsLayout();
  }

  private get field(): RenderBox<RenderObject> | null {
    const child = this.children[0];
    return child instanceof RenderBox ? child : null;
  }

  private measureItems(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const widths = yield* readLayout(
        mapLayout(this.children.slice(1), (child) => child.getMaxIntrinsicWidth(height)),
      );
      return yield* readLayout(this.requiredLayoutSession.stackIntrinsic(widths));
    });
  }

  private preferredWidth(height: number, itemWidth?: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      if (this.width !== null) return this.width;
      const item =
        itemWidth ??
        (this.measuringItems
          ? yield* readLayout(this.measureItems(height))
          : this.lastItemWidth.value);
      const field = this.field;
      const widths = field
        ? yield* readLayout(findInputDecoration(field)?.dropdownWidths(height))
        : undefined;
      return yield* readLayout(
        this.requiredLayoutSession.dropdownField({
          minimum: minimumDropdownWidth,
          item,
          label: widths?.label ?? 0,
          accessories: widths?.accessories ?? 0,
        }),
      );
    });
  }

  private fieldConstraints(
    constraints: BoxConstraints,
    itemWidth?: number,
  ): LayoutResult<BoxConstraints> {
    return layoutSteps(this, function* () {
      return constraints.tighten(
        constraints.constrainWidth(
          yield* readLayout(this.preferredWidth(constraints.maxHeight, itemWidth)),
        ),
      );
    });
  }

  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      if (this.measuringItems) {
        this.lastItemWidth.value = yield* readLayout(this.measureItems(constraints.maxHeight));
      }
      const inner = yield* readLayout(this.fieldConstraints(constraints, this.lastItemWidth.value));
      const field = this.field;
      yield* readLayout(field?.layout(inner, { parentUsesSize: true }));
      yield* readLayout(
        mapLayout(this.children.slice(1), (probe) => {
          return layoutSteps(this, function* () {
            if (probe instanceof RenderBox)
              yield* readLayout(probe.layout(inner.loosen(), { parentUsesSize: true }));
          });
        }),
      );
      return field?.size ?? inner.smallest;
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const inner = yield* readLayout(this.fieldConstraints(constraints));
      return (yield* readLayout(this.field?.getDryLayout(inner))) ?? inner.smallest;
    });
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.preferredWidth(height);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.preferredWidth(height);
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.field?.getMinIntrinsicHeight(width))) ?? 0;
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.field?.getMaxIntrinsicHeight(width))) ?? 0;
    });
  }
  override paintsChild(child: RenderObject): boolean {
    return this.field === child;
  }
  override paint(context: PaintingContext): void {
    if (this.field) this.paintChild(context, this.field);
  }
  override hitTest(position: Offset, result: HitTestEntry[], transform?: TransformMatrix): boolean {
    return this.field?.hitTest(position, result, transform) ?? false;
  }
  override visitChildrenForSemantics(visitor: (child: RenderObject) => void): void {
    if (this.field) visitor(this.field);
  }
}

function findInputDecoration(render: RenderObject): RenderInputDecoration | null {
  if (render instanceof RenderInputDecoration) return render;
  for (const child of render.children) {
    const decoration = findInputDecoration(child);
    if (decoration) return decoration;
  }
  return null;
}
