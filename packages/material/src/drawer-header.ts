// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/drawer_header.dart @ 71e4717a61786faab4c7aa39825989305ed29e8a
import { Curves } from '@urivf/core/framework/animation/curves';
import type { Curve } from '@urivf/core/framework/animation/curves';
import { Border } from '@urivf/core/framework/painting/box-border';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import type { Decoration } from '@urivf/core/framework/painting/decoration';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import type { EdgeInsetsGeometry } from '@urivf/core/framework/painting/edge-insets';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { Container } from '@urivf/core/framework/widgets/container';
import { DefaultTextStyle } from '@urivf/core/framework/widgets/default-text-style';
import { StatelessWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget, WidgetOptions } from '@urivf/core/framework/widgets/framework';
import { AnimatedContainer } from '@urivf/core/framework/widgets/implicit-animations';
import { Divider } from './divider.ts';
import { debugCheckHasMaterial } from './debug.ts';
import { Durations } from './motion.ts';
import { Theme } from './theme.ts';

const drawerHeaderHeight = 161;
const defaultMargin = EdgeInsets.only({ bottom: 8 });
const defaultPadding = EdgeInsets.fromLTRB(16, 16, 16, 8);

export interface DrawerHeaderOptions extends WidgetOptions {
  readonly child: Widget | null;
  readonly decoration?: Decoration | null;
  readonly margin?: EdgeInsetsGeometry | null;
  readonly padding?: EdgeInsetsGeometry;
  readonly duration?: number;
  readonly curve?: Curve;
}

export class DrawerHeader extends StatelessWidget {
  readonly options: Readonly<DrawerHeaderOptions>;

  constructor(options: DrawerHeaderOptions) {
    super(options.key ?? null);
    this.options = Object.freeze({ ...options });
  }

  override build(context: BuildContext): Widget {
    debugCheckHasMaterial(context);
    const {
      child,
      curve = Curves.fastOutSlowIn,
      decoration = null,
      duration = Durations.medium1,
      margin = defaultMargin,
      padding = defaultPadding,
    } = this.options;
    const statusBarHeight = MediaQuery.paddingOf(context).top;
    const style = Theme.of(context).textTheme.bodyLarge!;
    return new Container({
      height: statusBarHeight + drawerHeaderHeight,
      margin,
      decoration: new BoxDecoration({
        border: new Border({ bottom: Divider.createBorderSide(context) }),
      }),
      child: new AnimatedContainer({
        curve,
        duration,
        decoration,
        padding: padding.add(EdgeInsets.only({ top: statusBarHeight })),
        child: child
          ? new DefaultTextStyle(
              style,
              MediaQuery.removePadding({ context, child, removeTop: true }),
            )
          : null,
      }),
    });
  }
}
