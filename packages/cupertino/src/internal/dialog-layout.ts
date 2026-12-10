// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/cupertino/dialog.dart @ 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import { invariant } from '@urivf/core/foundation/errors';
import { BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import {
  ColoredBox,
  Column,
  Positioned,
  SizedBox,
  Stack,
} from '@urivf/core/framework/widgets/basic';
import {
  MultiChildRenderObjectWidget,
  State,
  StatefulWidget,
} from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { NotificationListener } from '@urivf/core/framework/widgets/notification-listener';
import { ScrollUpdateNotification } from '@urivf/core/framework/widgets/scroll-notification';
import type { Size } from '@urivf/core/ui/geometry';

export const dialogDividerThickness = 0.3;

export function dialogDivider(color: number): Widget {
  return new SizedBox(dialogDividerThickness, dialogDividerThickness, new ColoredBox({ color }));
}

export class DialogActionsLayout extends MultiChildRenderObjectWidget {
  override createRenderObject(context: BuildContext): RenderDialogActionsLayout {
    return new RenderDialogActionsLayout(Directionality.of(context));
  }

  override updateRenderObject(context: BuildContext, render: RenderDialogActionsLayout): void {
    render.configure(Directionality.of(context));
  }
}

class RenderDialogActionsLayout extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderDialogActionsLayout';
  constructor(private direction: 'ltr' | 'rtl') {
    super();
  }

  configure(direction: 'ltr' | 'rtl'): void {
    if (this.direction === direction) return;
    this.direction = direction;
    this.markNeedsLayout();
  }

  private actionSlots(width: number) {
    return layoutSteps(this, function* () {
      const input = {
        width,
        divider: dialogDividerThickness,
        count: this.children.length,
        rtl: this.direction === 'rtl',
        first: null as number | null,
        last: null as number | null,
      };
      let row = yield* readLayout(this.requiredLayoutSession.dialogSlots(input));
      while (row.request !== null) {
        const index = row.request;
        const value = yield* readLayout(this.children[index]!.getMaxIntrinsicWidth(Infinity));
        if (index === 0) input.first = value;
        else input.last = value;
        row = yield* readLayout(this.requiredLayoutSession.dialogSlots(input));
      }
      return row;
    });
  }
  private intrinsicHeight(
    width: number,
    measure: (child: RenderBox, width: number) => LayoutResult<number>,
  ): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const children = this.children as readonly RenderBox[];
      const row = yield* readLayout(this.actionSlots(width)),
        heights: number[] = [];
      if (row.horizontal) {
        heights.push(
          yield* readLayout(measure(children[0]!, row.slot)),
          yield* readLayout(measure(children[2]!, row.slot)),
        );
      } else {
        for (const child of children) heights.push(yield* readLayout(measure(child, width)));
      }
      return (yield* readLayout(
        this.requiredLayoutSession.dialogOffsets({ heights, horizontal: row.horizontal }),
      )).height;
    });
  }

  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicHeight(width, (child, w) => child.getMinIntrinsicHeight(w));
  }

  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicHeight(width, (child, w) => child.getMaxIntrinsicHeight(w));
  }

  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return constraints.constrain({
        width: constraints.maxWidth,
        height: yield* readLayout(this.getMinIntrinsicHeight(constraints.maxWidth)),
      });
    });
  }

  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const width = constraints.maxWidth;
      invariant(
        Number.isFinite(width),
        'dialog-actions-width',
        'Dialog actions need bounded width',
      );
      const children = this.children as readonly RenderBox[];
      const row = yield* readLayout(this.actionSlots(width));
      if (row.horizontal) {
        const size = yield* readLayout(this.getDryLayout(constraints));
        for (const [index, child] of children.entries()) {
          const childWidth = row.widths[index]!;
          yield* readLayout(
            child.layout(BoxConstraints.tightFor(childWidth, size.height), {
              parentUsesSize: true,
            }),
          );
          child.layoutOffset = { x: row.offsets[index]!, y: 0 };
        }
        return size;
      }
      const rowConstraints = new BoxConstraints(width, width);
      const heights: number[] = [];
      for (const child of children) {
        yield* readLayout(child.layout(rowConstraints, { parentUsesSize: true }));
        heights.push(child.size.height);
      }
      const positions = yield* readLayout(
        this.requiredLayoutSession.dialogOffsets({ heights, horizontal: false }),
      );
      for (const [index, child] of children.entries())
        child.layoutOffset = { x: 0, y: positions.offsets[index]! };
      return this.requiredLayoutSession.measuredSize({
        bounds: taffyBounds(constraints),
        natural: { width, height: positions.height },
      });
    });
  }
}

export class PriorityDialogColumn extends MultiChildRenderObjectWidget {
  constructor(
    top: Widget,
    bottom: Widget,
    readonly bottomMinHeight: number,
  ) {
    super([top, bottom]);
  }

  override createRenderObject(): RenderPriorityDialogColumn {
    return new RenderPriorityDialogColumn(this.bottomMinHeight);
  }

  override updateRenderObject(_context: BuildContext, render: RenderPriorityDialogColumn): void {
    render.configure(this.bottomMinHeight);
  }
}

class RenderPriorityDialogColumn extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderPriorityDialogColumn';
  constructor(private bottomMinHeight: number) {
    super();
  }

  protected override get childCountLimit(): number {
    return 2;
  }

  configure(bottomMinHeight: number): void {
    if (this.bottomMinHeight === bottomMinHeight) return;
    this.bottomMinHeight = bottomMinHeight;
    this.markNeedsLayout();
  }

  private heights(
    width: number,
    limit: number,
  ): LayoutResult<{ readonly top: number; readonly bottom: number }> {
    return layoutSteps(this, function* () {
      const [top, bottom] = this.children as readonly [RenderBox, RenderBox];
      const topIntrinsic = yield* readLayout(top.getMinIntrinsicHeight(width));
      const bottomIntrinsic = yield* readLayout(bottom.getMinIntrinsicHeight(width));
      return this.requiredLayoutSession.dialogSections({
        top: topIntrinsic,
        bottom: bottomIntrinsic,
        limit,
        reserve: this.bottomMinHeight,
      });
    });
  }

  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const [top, bottom] = this.children as readonly [RenderBox, RenderBox];
      return (
        (yield* readLayout(top.getMinIntrinsicHeight(width))) +
        (yield* readLayout(bottom.getMinIntrinsicHeight(width)))
      );
    });
  }

  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      const [top, bottom] = this.children as readonly [RenderBox, RenderBox];
      return (
        (yield* readLayout(top.getMaxIntrinsicHeight(width))) +
        (yield* readLayout(bottom.getMaxIntrinsicHeight(width)))
      );
    });
  }

  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const width = constraints.maxWidth;
      const height = yield* readLayout(this.heights(width, constraints.maxHeight));
      return constraints.constrain({ width, height: height.top + height.bottom });
    });
  }

  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const width = constraints.maxWidth;
      invariant(
        Number.isFinite(width),
        'dialog-column-width',
        'Dialog sections require finite width',
      );
      const [top, bottom] = this.children as readonly [RenderBox, RenderBox];
      const height = yield* readLayout(this.heights(width, constraints.maxHeight));
      yield* readLayout(
        top.layout(BoxConstraints.tightFor(width, height.top), { parentUsesSize: true }),
      );
      yield* readLayout(
        bottom.layout(BoxConstraints.tightFor(width, height.bottom), { parentUsesSize: true }),
      );
      top.layoutOffset = { x: 0, y: 0 };
      bottom.layoutOffset = { x: 0, y: height.top };
      return constraints.constrain({ width, height: height.top + height.bottom });
    });
  }
}

export class DialogOverscrollBackground extends StatefulWidget {
  constructor(
    readonly color: number,
    readonly child: Widget,
  ) {
    super();
  }
  override createState(): State<DialogOverscrollBackground> {
    return new DialogOverscrollBackgroundState();
  }
}

class DialogOverscrollBackgroundState extends State<DialogOverscrollBackground> {
  private top = 0;
  private bottom = 0;

  private readonly onScroll = (notification: ScrollUpdateNotification): boolean => {
    if (notification.depth !== 0) return false;
    const { pixels, minScrollExtent, maxScrollExtent, viewportDimension } = notification.metrics;
    const top = Math.min(viewportDimension, Math.max(0, minScrollExtent - pixels));
    const bottom = Math.min(viewportDimension, Math.max(0, pixels - maxScrollExtent));
    if (top !== this.top || bottom !== this.bottom)
      this.setState(() => {
        this.top = top;
        this.bottom = bottom;
      });
    return false;
  };

  override build(): Widget {
    const color = this.widget.color;
    return new Stack([
      Positioned.fill(
        new Column(
          [
            new SizedBox(undefined, this.top, new ColoredBox({ color })),
            new SizedBox(undefined, this.bottom, new ColoredBox({ color })),
          ],
          { mainAxisAlignment: 'spaceBetween', crossAlign: 'stretch' },
        ),
      ),
      new NotificationListener({
        child: this.widget.child,
        notificationType: ScrollUpdateNotification,
        onNotification: this.onScroll,
      }),
    ]);
  }
}
