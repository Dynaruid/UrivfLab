// SPDX-License-Identifier: BSD-3-Clause
import { FoundationPlatform } from '@urivf/core/foundation/platform';
import { Curves } from '@urivf/core/framework/animation/curves';
import { Axis } from '@urivf/core/framework/painting/basic-types';
import { BorderSide } from '@urivf/core/framework/painting/borders';
import { Border } from '@urivf/core/framework/painting/box-border';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { BackdropFilter } from '@urivf/core/framework/widgets/backdrop-filter';
import {
  Center,
  Column,
  ConstrainedBox,
  DecoratedBox,
  Expanded,
  Padding,
  Row,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { ClipRect } from '@urivf/core/framework/widgets/clip';
import { ControlInteraction } from '@urivf/core/framework/widgets/control-interaction';
import { DefaultTextStyle } from '@urivf/core/framework/widgets/default-text-style';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Element, Widget } from '@urivf/core/framework/widgets/framework';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { IconTheme } from '@urivf/core/framework/widgets/icon-theme';
import { IconThemeData } from '@urivf/core/framework/widgets/icon-theme-data';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { ScrollConfiguration } from '@urivf/core/framework/widgets/scroll-configuration';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Scrollable } from '@urivf/core/framework/widgets/scrollable';
import { ExcludeSemantics, Semantics } from '@urivf/core/framework/widgets/semantics';
import { TextFieldTapRegion } from '@urivf/core/framework/widgets/tap-region';
import { MouseCursor, SystemMouseCursors } from '@urivf/core/services/mouse-cursor';
import { Color } from '@urivf/core/ui/color';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { PointerDeviceKind } from '@urivf/core/ui/pointer';
import { SemanticsRole } from '@urivf/core/ui/semantics';
import {
  CupertinoColors,
  CupertinoDynamicColor,
  CupertinoLocalizations,
  CupertinoTabBar,
  CupertinoTheme,
} from '@urivf/cupertino/widgets';
import type { CupertinoTabBarOptions } from '@urivf/cupertino/widgets';

const tabGap = 8;
const edgePadding = 12;
const minTabWidth = 56;
const revealDuration = 250;
const blur = ImageFilter.blur({ sigmaX: 10, sigmaY: 10 });
// Desktop pointers can drag the row too.
const dragDevices = new Set([
  PointerDeviceKind.touch,
  PointerDeviceKind.mouse,
  PointerDeviceKind.stylus,
  PointerDeviceKind.trackpad,
]);

type ScrollableTabBarOptions = Pick<
  CupertinoTabBarOptions,
  'items' | 'onTap' | 'currentIndex' | 'key'
>;

/**
 * A CupertinoTabBar whose tabs keep their own width, with a small gap between them.
 * The tabs are centered while they fit and scroll sideways when they do not.
 */
export class ScrollableTabBar extends CupertinoTabBar {
  constructor(options: ScrollableTabBarOptions) {
    super(options);
  }

  // CupertinoTabScaffold copies the bar on every build, so the copy must keep this type.
  override copyWith(options: Partial<ScrollableTabBarOptions> = {}): ScrollableTabBar {
    return new ScrollableTabBar({
      key: options.key ?? this.key,
      items: options.items ?? this.items,
      onTap: options.onTap ?? this.onTap,
      currentIndex: options.currentIndex ?? this.currentIndex,
    });
  }

  override build(context: BuildContext): Widget {
    const theme = CupertinoTheme.of(context);
    const bottomPadding = MediaQuery.viewPaddingOf(context).bottom;
    const hairline = theme.brightness === 'dark' ? 0x29000000 : 0x4d000000;
    const surface = new DecoratedBox(
      new SizedBox(
        undefined,
        this.height + bottomPadding,
        new Padding(EdgeInsets.only({ bottom: bottomPadding }), new ScrollableTabRow(this)),
      ),
      {
        decoration: new BoxDecoration({
          color: theme.barBackgroundColor,
          border: new Border({ top: new BorderSide({ color: hairline, width: 0 }) }),
        }),
      },
    );
    return this.opaque(context)
      ? surface
      : new ClipRect(new BackdropFilter({ filter: blur, child: surface }));
  }
}

class ScrollableTabRow extends StatefulWidget {
  constructor(readonly bar: ScrollableTabBar) {
    super();
  }

  override createState(): State<ScrollableTabRow> {
    return new ScrollableTabRowState();
  }
}

class ScrollableTabRowState extends State<ScrollableTabRow> {
  private readonly tabKeys: GlobalKey[] = [];
  private viewportWidth = 0;

  override didUpdateWidget(old: ScrollableTabRow): void {
    super.didUpdateWidget(old);
    if (old.bar.currentIndex !== this.widget.bar.currentIndex)
      this.revealCurrentTab(revealDuration);
  }

  private revealCurrentTab(duration: number): void {
    (this.context as Element).owner.postFrame(() => {
      if (!this.mounted) return;
      const tab = this.tabKeys[this.widget.bar.currentIndex]?.currentContext;
      if (tab)
        void Scrollable.ensureVisible(tab, { alignment: 0.5, duration, curve: Curves.easeOut });
    });
  }

  override build(context: BuildContext): Widget {
    const { items } = this.widget.bar;
    while (this.tabKeys.length < items.length) this.tabKeys.push(new GlobalKey('tab'));
    const tabs = new Semantics({
      container: true,
      explicitChildNodes: true,
      role: SemanticsRole.tabBar,
      child: new Row(
        items.map((_, index) => this.tab(context, index)),
        { mainAxisAlignment: 'center', crossAxisAlignment: 'stretch', spacing: tabGap },
      ),
    });
    return new TextFieldTapRegion(
      new ScrollConfiguration({
        // A scrollbar would cover the labels.
        behavior: ScrollConfiguration.of(context).copyWith({ scrollbars: false, dragDevices }),
        child: new LayoutBuilder((_, { maxWidth }) => {
          if (this.viewportWidth !== maxWidth) {
            // Resizing or rotating must not leave the selected tab outside the view.
            this.viewportWidth = maxWidth;
            this.revealCurrentTab(0);
          }
          return new SingleBoxScrollView({
            scrollDirection: Axis.horizontal,
            padding: EdgeInsets.symmetric({ horizontal: edgePadding }),
            child: new ConstrainedBox(
              tabs,
              new BoxConstraints(Math.max(0, maxWidth - edgePadding * 2)),
            ),
          });
        }),
      }),
    );
  }

  private tab(context: BuildContext, index: number): Widget {
    const { bar } = this.widget;
    const { items, onTap, iconSize } = bar;
    const item = items[index]!;
    const theme = CupertinoTheme.of(context);
    const selected = index === bar.currentIndex;
    const tint = selected
      ? new Color(theme.primaryColor)
      : CupertinoDynamicColor.resolve(CupertinoColors.inactiveGray, context);
    const ordinal = CupertinoLocalizations.of(context).tabSemanticsLabel({
      tabIndex: index + 1,
      tabCount: items.length,
    });
    const visual = new ConstrainedBox(
      new Padding(
        EdgeInsets.only({ bottom: 4 }),
        new Column([
          new Expanded(new Center(selected ? item.activeIcon : item.icon)),
          ...(item.label === null ? [] : [new ExcludeSemantics({ child: new Text(item.label) })]),
        ]),
      ),
      new BoxConstraints(minTabWidth),
    );
    return new ControlInteraction(
      () =>
        IconTheme.merge({
          data: new IconThemeData({ color: tint, size: iconSize }),
          child: new DefaultTextStyle(
            theme.textTheme.tabLabelTextStyle.copyWith({ color: tint.toARGB32() }),
            visual,
          ),
        }),
      {
        key: this.tabKeys[index]!,
        enabled: onTap !== null,
        selected,
        onPressed: onTap === null ? null : () => onTap(index),
        requestFocusOnPointer: false,
        mouseCursor: FoundationPlatform.isWeb ? SystemMouseCursors.click : MouseCursor.defer,
        semantics: {
          role: SemanticsRole.tab,
          button: true,
          selected,
          label: item.semanticsLabel ?? item.label,
          hint: ordinal,
          tooltip: FoundationPlatform.isWeb ? ordinal : null,
        },
      },
    );
  }
}
