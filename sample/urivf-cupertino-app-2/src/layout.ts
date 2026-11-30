// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { Center, Column, ConstrainedBox, Padding, Text } from '@urivf/core/framework/widgets/basic';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { SafeArea } from '@urivf/core/framework/widgets/safe-area';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import type { Color } from '@urivf/core/ui/color';
import {
  CupertinoColors,
  CupertinoDynamicColor,
  CupertinoListSection,
  CupertinoNavigationBar,
  CupertinoPageScaffold,
} from '@urivf/cupertino/widgets';

export function color(context: BuildContext, value: Color): number {
  return CupertinoDynamicColor.resolve(value, context).toARGB32();
}

export function page(context: BuildContext, title: string, child: Widget): Widget {
  return new CupertinoPageScaffold({
    navigationBar: new CupertinoNavigationBar({ middle: new Text(title) }),
    backgroundColor: color(context, CupertinoColors.systemGroupedBackground),
    child: new SafeArea({ child }),
  });
}

export function scrollPage(
  context: BuildContext,
  title: string,
  children: readonly Widget[],
  padding = EdgeInsets.zero,
): Widget {
  return page(
    context,
    title,
    new SingleBoxScrollView({
      child: new Center(
        new ConstrainedBox(
          new Padding(padding, new Column(children, { crossAlign: 'stretch' })),
          new BoxConstraints(0, 680),
        ),
      ),
    }),
  );
}

export function section(title: string, ...children: Widget[]): Widget {
  return new RepaintBoundary(
    CupertinoListSection.insetGrouped({
      header: new Text(title),
      hasLeading: false,
      children,
    }),
  );
}
