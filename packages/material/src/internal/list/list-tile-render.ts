// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Source four-slot geometry on the current Core render protocol.
import {
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import {
  MultiChildRenderObjectWidget,
  SingleChildRenderObjectWidget,
} from '@urivf/core/framework/widgets/framework';
import type { Widget, BuildContext } from '@urivf/core/framework/widgets/framework';
import { SizedBox } from '@urivf/core/framework/widgets/basic';
import { RenderBox as CoreRenderBox, RenderObject } from '@urivf/core/framework/rendering/object';
import { RenderProxyBox } from '@urivf/core/framework/rendering/boxes';
import type { TextBaseline, HitTestEntry } from '@urivf/core/framework/rendering/object';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import type { PaintingContext } from '@urivf/core/framework/painting/context';
import type { Offset, Size, TransformMatrix } from '@urivf/core/ui/geometry';
import {
  identity,
  multiply,
  transform,
  inversePaintTransform,
  contains,
} from '@urivf/core/ui/geometry';
import { invariant } from '@urivf/core/foundation/errors';
import type { VisualDensity } from '../../theme-data.ts';
import { ListTileTitleAlignment } from './list-tile-types.ts';
type RenderBox = CoreRenderBox<RenderObject>;
export interface ListTileRenderOptions {
  readonly leading: Widget | null;
  readonly title: Widget;
  readonly subtitle: Widget | null;
  readonly trailing: Widget | null;
  readonly isDense: boolean;
  readonly isThreeLine: boolean;
  readonly visualDensity: VisualDensity;
  readonly textDirection: 'ltr' | 'rtl';
  readonly titleBaselineType: TextBaseline;
  readonly subtitleBaselineType: TextBaseline | null;
  readonly horizontalTitleGap: number;
  readonly minVerticalPadding: number;
  readonly minLeadingWidth: number;
  readonly minTileHeight: number | null;
  readonly titleAlignment: ListTileTitleAlignment;
}
interface TileSizes {
  readonly titleY: number;
  readonly textConstraints: BoxConstraints;
  readonly size: Size;
  readonly positions: readonly (Offset | null)[];
}
export class RenderListTile extends CoreRenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderListTile';
  constructor(private options: ListTileRenderOptions) {
    super();
  }
  protected override get childCountLimit(): number {
    return 4;
  }
  configure(options: ListTileRenderOptions): void {
    this.options = options;
    this.markNeedsLayout();
  }
  private get leading(): RenderBox | null {
    return this.options.leading === null ? null : this.children[0]!;
  }
  private get title(): RenderBox {
    return this.children[1]!;
  }
  private get subtitle(): RenderBox | null {
    return this.options.subtitle === null ? null : this.children[2]!;
  }
  private get trailing(): RenderBox | null {
    return this.options.trailing === null ? null : this.children[3]!;
  }
  private get orderedChildren(): readonly RenderBox[] {
    return [this.leading, this.title, this.subtitle, this.trailing].filter(
      (r): r is RenderBox => r !== null,
    );
  }
  private get style() {
    const o = this.options;
    return {
      dense: o.isDense,
      three_lines: o.isThreeLine,
      subtitle: this.subtitle !== null,
      ltr: o.textDirection === 'ltr',
      align: (['ThreeLine', 'TitleHeight', 'Top', 'Center', 'Bottom'] as const)[
        o.titleAlignment.index
      ]!,
      min_leading: o.minLeadingWidth,
      gap: o.horizontalTitleGap,
      density_x: o.visualDensity.horizontal,
      density_y: o.visualDensity.vertical,
      density_height: o.visualDensity.baseSizeAdjustment.dy,
      padding: o.minVerticalPadding,
      minimum: o.minTileHeight,
    };
  }
  private width(height: number, max: boolean): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const get = (r: RenderBox | null) =>
          layoutSteps(this, function* () {
            return r === null
              ? 0
              : max
                ? yield* readLayout(r.getMaxIntrinsicWidth(height))
                : yield* readLayout(r.getMinIntrinsicWidth(height));
          }),
        leading = this.leading;
      return this.requiredLayoutSession.tileIntrinsic({
        width: true,
        style: this.style,
        leading: leading === null ? null : yield* readLayout(get(leading)),
        title: yield* readLayout(get(this.title)),
        subtitle: yield* readLayout(get(this.subtitle)),
        trailing: (yield* readLayout(this.trailing?.getMaxIntrinsicWidth(height))) ?? 0,
      });
    });
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.width(height, false);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.width(height, true);
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.tileIntrinsic({
        width: false,
        style: this.style,
        leading: null,
        title: yield* readLayout(this.title.getMinIntrinsicHeight(width)),
        subtitle: (yield* readLayout(this.subtitle?.getMinIntrinsicHeight(width))) ?? 0,
        trailing: 0,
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
      const b = yield* readLayout(this.title.getDistanceToActualBaseline(baseline));
      return b === null ? null : b + this.title.layoutOffset.y;
    });
  }
  private sizes(constraints: BoxConstraints, dry: boolean): LayoutResult<TileSizes> {
    return layoutSteps(this, function* () {
      const o = this.options,
        session = this.requiredLayoutSession;
      const input = { bounds: taffyBounds(constraints), style: this.style };
      let plan = yield* readLayout(session.tilePlan({ ...input, leading: null, trailing: null }));
      const box = (b: typeof plan.icons) =>
        new BoxConstraints(b.min_width, b.max_width, b.min_height, b.max_height);
      const icons = box(plan.icons),
        layout = (r: RenderBox, c: BoxConstraints): LayoutResult<Size> => {
          return layoutSteps(this, function* () {
            if (dry) return yield* readLayout(r.getDryLayout(c));
            yield* readLayout(r.layout(c, { parentUsesSize: true }));
            return r.size;
          });
        },
        baseline = (
          r: RenderBox,
          c: BoxConstraints,
          b: TextBaseline,
        ): LayoutResult<number | null> =>
          layoutSteps(this, function* () {
            return dry
              ? yield* readLayout(r.getDryBaseline(c, b))
              : yield* readLayout(r.getDistanceToBaseline(b, { onlyReal: true }));
          });
      const leading = this.leading,
        trailing = this.trailing,
        leadingSize = leading === null ? null : yield* readLayout(layout(leading, icons)),
        trailingSize = trailing === null ? null : yield* readLayout(layout(trailing, icons));
      if (leadingSize || trailingSize)
        plan = yield* readLayout(
          session.tilePlan({ ...input, leading: leadingSize, trailing: trailingSize }),
        );
      const textConstraints = box(plan.text);
      const titleSize = yield* readLayout(layout(this.title, textConstraints));
      let titleBaseline: number | null = null,
        subtitle = null;
      if (this.subtitle) {
        const size = yield* readLayout(layout(this.subtitle, textConstraints));
        titleBaseline = yield* readLayout(
          baseline(this.title, textConstraints, o.titleBaselineType),
        );
        invariant(
          o.subtitleBaselineType !== null,
          'missing-subtitle-baseline',
          'ListTile subtitle requires a baseline type',
        );
        subtitle = {
          size,
          baseline: yield* readLayout(
            baseline(this.subtitle, textConstraints, o.subtitleBaselineType),
          ),
        };
      }
      const result = yield* readLayout(
        session.layoutTile({
          ...input,
          plan,
          leading: leadingSize,
          trailing: trailingSize,
          title: { size: titleSize, baseline: titleBaseline },
          subtitle,
        }),
      );
      return {
        titleY: result.title_y,
        textConstraints,
        size: result.size,
        positions: result.offsets,
      };
    });
  }
  protected override computeDryLayout(c: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.sizes(c, true))).size;
    });
  }
  protected override computeDryBaseline(
    c: BoxConstraints,
    b: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const s = yield* readLayout(this.sizes(c, true)),
        value = yield* readLayout(this.title.getDryBaseline(s.textConstraints, b));
      return value === null ? null : value + s.titleY;
    });
  }
  protected override performLayout(c: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const s = yield* readLayout(this.sizes(c, false));
      for (let i = 0; i < 4; i++) {
        const child = this.children[i]!;
        const position = s.positions[i];
        if (position) child.layoutOffset = position;
        else {
          yield* readLayout(child.layout(BoxConstraints.tightFor(0, 0), { parentUsesSize: true }));
          child.layoutOffset = { x: 0, y: 0 };
        }
      }
      return s.size;
    });
  }
  protected override hitTestSelf(_position: Offset): boolean {
    return true;
  }
  override hitTest(
    position: Offset,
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
    for (const child of this.orderedChildren) {
      const matrix = inversePaintTransform(this.childTransform(child));
      if (matrix && child.hitTest(transform(matrix, position), result, multiply(matrix, toLocal)))
        break;
    }
    result.push({ target: this, transform: toLocal });
    return true;
  }
  override paint(context: PaintingContext): void {
    for (const child of this.orderedChildren) this.paintChild(context, child);
  }
}
export class ListTileRenderWidget extends MultiChildRenderObjectWidget {
  constructor(readonly options: ListTileRenderOptions) {
    super(
      [
        options.leading ?? SizedBox.shrink(),
        options.title,
        options.subtitle ?? SizedBox.shrink(),
        options.trailing ?? SizedBox.shrink(),
      ].map((child) => new ListTileSlot(child)),
    );
  }
  createRenderObject(): RenderObject {
    return new RenderListTile(this.options);
  }
  override updateRenderObject(_context: BuildContext, render: RenderObject): void {
    invariant(
      render instanceof RenderListTile,
      'invalid-list-tile-owner',
      'ListTile requires its owning four-slot RenderBox',
    );
    render.configure(this.options);
  }
}
// Each source slot owns one persistent proxy. Replacing a slot's Widget retires
// that slot's old render child before insertion, without transient fifth children
// in the fixed-capacity list renderer or moving sibling State/focus owners.
class ListTileSlot extends SingleChildRenderObjectWidget {
  createRenderObject(): RenderObject {
    return new RenderProxyBox();
  }
}
