// SPDX-License-Identifier: BSD-3-Clause
import { FoundationPlatform } from '../../foundation/platform.ts';
import { EdgeInsets } from '../painting/edge-insets.ts';
import { Localizations } from './app-data.ts';
import { ColoredBox, Padding, SizedBox, Text } from './basic.ts';
import { ContextMenuButtonFocus } from './context-menu-controller.ts';
import type { ContextMenuButtonItem } from './context-menu-button-item.ts';
import { CustomSingleChildLayout } from './custom-layout.ts';
import { DesktopTextSelectionToolbarLayoutDelegate } from './desktop-text-selection-toolbar-layout-delegate.ts';
import type { BuildContext, Widget } from './framework.ts';
import { GestureDetector } from './gesture-detector.ts';
import { Semantics } from './semantics.ts';
import type { TextSelectionToolbarAnchors } from './text-selection-toolbar-anchors.ts';
import { TextSelectionToolbarLayoutDelegate } from './text-selection-toolbar-layout-delegate.ts';
import { WidgetsLocalizations } from './widgets-localizations.ts';
import { Wrap } from './wrap.ts';

export function buildDefaultTextSelectionToolbar(
  context: BuildContext,
  { primaryAnchor, secondaryAnchor }: TextSelectionToolbarAnchors,
  items: readonly ContextMenuButtonItem[],
): Widget {
  if (!items.length) return SizedBox.shrink();
  const locale = context.maybeDependOn(Localizations);
  const labels =
    locale?.resource(WidgetsLocalizations) ??
    WidgetsLocalizations.forLocale(locale?.locale ?? 'en', locale?.fallback);
  const buttons: Widget[] = [];
  for (const item of items) {
    const label = item.label ?? labels.textSelectionButtonLabel(item.type);
    if (!label) continue;
    buttons.push(
      new ContextMenuButtonFocus(
        new Semantics({
          label,
          button: true,
          enabled: item.onPressed !== null,
          onTap: item.onPressed,
          excludeSemantics: true,
          child: new GestureDetector(
            new Padding(EdgeInsets.all(12), new Text(label, { color: 0xff202124 })),
            { onTap: item.onPressed, excludeFromSemantics: true },
          ),
        }),
        item.onPressed,
      ),
    );
  }
  return new CustomSingleChildLayout(
    new ColoredBox({ color: 0xfff1f3f4, child: new Wrap(buttons) }),
    ['android', 'iOS'].includes(FoundationPlatform.defaultTargetPlatform)
      ? new TextSelectionToolbarLayoutDelegate({
          anchorAbove: primaryAnchor,
          anchorBelow: secondaryAnchor ?? primaryAnchor,
        })
      : new DesktopTextSelectionToolbarLayoutDelegate({ anchor: primaryAnchor }),
  );
}
