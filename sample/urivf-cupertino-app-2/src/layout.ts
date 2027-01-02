// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import {
  Builder,
  Center,
  Column,
  ConstrainedBox,
  Padding,
  Text,
} from '@urivf/core/framework/widgets/basic';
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

/** A browser shows the page where it does not show the view, as some do behind their bars. */
export function matchPageBackground(argb: number): void {
  if (typeof document === 'undefined') return;
  const rgb = (argb & 0xffffff).toString(16).padStart(6, '0');
  document.body.style.backgroundColor = '#' + rgb;
}

/** With `behindBars` the child reaches behind both bars, and has to keep its content clear of them. */
export function page(
  context: BuildContext,
  title: string,
  child: Widget,
  { behindBars = false }: { readonly behindBars?: boolean } = {},
): Widget {
  return new CupertinoPageScaffold({
    navigationBar: new CupertinoNavigationBar({ middle: new Text(title) }),
    backgroundColor: color(context, CupertinoColors.systemGroupedBackground),
    child: new SafeArea({ top: !behindBars, bottom: !behindBars, child }),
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
    new Builder((inner) => {
      const { top, bottom } = MediaQuery.paddingOf(inner);
      return new SingleBoxScrollView({
        padding: EdgeInsets.only({ top, bottom }),
        child: new Center(
          new ConstrainedBox(
            new Padding(padding, new Column(children, { crossAlign: 'stretch' })),
            new BoxConstraints(0, 680),
          ),
        ),
      });
    }),
    { behindBars: true },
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
