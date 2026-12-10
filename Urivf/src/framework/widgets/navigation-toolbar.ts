// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
import { layoutSteps, readLayout, type LayoutResult } from '../rendering/layout-result.ts';
import type { Size } from '../../ui/geometry.ts';
import type { TextDirection } from '../../ui/typography.ts';
import { BoxConstraints, boxConstraintsFromTaffy } from '../rendering/constraints.ts';
import { MultiChildLayoutDelegate, registerTaffyDelegate } from '../rendering/custom-layout.ts';
import { Directionality } from './app-data.ts';
import { CustomMultiChildLayout, LayoutId } from './custom-layout.ts';
import { StatelessWidget } from './framework.ts';
import type { BuildContext, Widget, WidgetOptions } from './framework.ts';

export interface NavigationToolbarOptions extends WidgetOptions {
  readonly leading?: Widget | null;
  readonly middle?: Widget | null;
  readonly trailing?: Widget | null;
  readonly centerMiddle?: boolean;
  readonly middleSpacing?: number;
}

export class NavigationToolbar extends StatelessWidget {
  static readonly kMiddleSpacing = 16;
  readonly leading: Widget | null;
  readonly middle: Widget | null;
  readonly trailing: Widget | null;
  readonly centerMiddle: boolean;
  readonly middleSpacing: number;

  constructor({
    key = null,
    leading = null,
    middle = null,
    trailing = null,
    centerMiddle = true,
    middleSpacing = NavigationToolbar.kMiddleSpacing,
  }: NavigationToolbarOptions = {}) {
    super(key);
    this.leading = leading;
    this.middle = middle;
    this.trailing = trailing;
    this.centerMiddle = centerMiddle;
    this.middleSpacing = middleSpacing;
  }

  override build(context: BuildContext): Widget {
    const children: LayoutId[] = [];
    if (this.leading) children.push(new LayoutId(this.leading, 'leading'));
    if (this.middle) children.push(new LayoutId(this.middle, 'middle'));
    if (this.trailing) children.push(new LayoutId(this.trailing, 'trailing'));
    return new CustomMultiChildLayout(
      children,
      new ToolbarLayout(this.centerMiddle, this.middleSpacing, Directionality.of(context)),
    );
  }
}

class ToolbarLayout extends MultiChildLayoutDelegate {
  static {
    registerTaffyDelegate(this.prototype, (delegate, has) => {
      const slots = (['leading', 'middle', 'trailing'] as const).filter(has);
      return {
        policy: {
          toolbar: {
            leading: slots.includes('leading'),
            middle: slots.includes('middle'),
            trailing: slots.includes('trailing'),
            spacing: delegate.middleSpacing,
            center: delegate.centerMiddle,
            rtl: delegate.direction === 'rtl',
          },
        },
        children: slots,
      };
    });
  }
  constructor(
    readonly centerMiddle: boolean,
    readonly middleSpacing: number,
    readonly direction: TextDirection,
  ) {
    super();
  }

  override performLayout({ width, height }: Size): LayoutResult<void> {
    return layoutSteps(this, function* () {
      const rtl = this.direction === 'rtl';
      const size = { width, height };
      const leading = this.hasChild('leading')
        ? yield* readLayout(
            this.layoutChild('leading', new BoxConstraints(0, width, height, height)),
          )
        : null;
      if (leading) {
        const start = yield* readLayout(
          this.layoutEngine.navigationToolbar({
            size,
            leading: leading.width,
            trailing: { width: 0, height: 0 },
            spacing: this.middleSpacing,
            center: this.centerMiddle,
            rtl,
            middle: null,
          }),
        );
        this.positionChild('leading', start.leading);
      }
      const trailing = this.hasChild('trailing')
        ? yield* readLayout(this.layoutChild('trailing', BoxConstraints.loose(size)))
        : null;
      const input = {
        size,
        leading: leading?.width ?? 0,
        trailing: trailing ?? { width: 0, height: 0 },
        spacing: this.middleSpacing,
        center: this.centerMiddle,
        rtl,
      };
      const plan = yield* readLayout(
        this.layoutEngine.navigationToolbar({ ...input, middle: null }),
      );
      if (trailing) this.positionChild('trailing', plan.trailing);
      if (this.hasChild('middle')) {
        const middle = yield* readLayout(
          this.layoutChild('middle', boxConstraintsFromTaffy(plan.slot)),
        );
        const placed = yield* readLayout(this.layoutEngine.navigationToolbar({ ...input, middle }));
        this.positionChild('middle', placed.middle);
      }
    });
  }

  override shouldRelayout(old: ToolbarLayout): boolean {
    return (
      old.centerMiddle !== this.centerMiddle ||
      old.middleSpacing !== this.middleSpacing ||
      old.direction !== this.direction
    );
  }
}
