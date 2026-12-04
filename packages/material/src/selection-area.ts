// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// SelectionArea's stable Region key and callback forwarding from the pinned
// material/selection_area.dart, including the default adaptive magnifier.
import { NativeTextSelectionToolbar } from '@urivf/core/framework/widgets/context-menu-controller';
import {
  prefersBrowserContextMenu,
  prefersDomSelection,
  type SelectionInteractionMode,
} from '@urivf/core/hosting/interaction';
import { StatefulWidget, State } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget, WidgetOptions } from '@urivf/core/framework/widgets/framework';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { Theme } from './theme.ts';
import { TextMagnifier } from './magnifier.ts';
import { invariant } from '@urivf/core/foundation/errors';
import {
  SelectableRegion,
  SelectableRegionState,
} from '@urivf/core/framework/widgets/selectable-region-state';
import type { SelectableRegionContextMenuBuilder } from '@urivf/core/framework/widgets/selectable-region-state';
import type { FocusNode } from '@urivf/core/framework/widgets/focus';
import type { TextSelectionControls } from '@urivf/core/framework/widgets/text-selection';
import { TextMagnifierConfiguration } from '@urivf/core/framework/widgets/magnifier';
import type { SelectedContent } from '@urivf/core/framework/rendering/selection';
import {
  cupertinoTextSelectionHandleControls,
  cupertinoDesktopTextSelectionHandleControls,
} from '@urivf/cupertino/text-selection';
import {
  materialTextSelectionHandleControls,
  desktopTextSelectionHandleControls,
} from './text-selection.ts';
import { AdaptiveTextSelectionToolbar } from './adaptive-text-selection-toolbar.ts';
export interface SelectionAreaOptions extends WidgetOptions {
  readonly selectionInteractionMode?: SelectionInteractionMode;
  readonly child: Widget;
  readonly focusNode?: FocusNode | null;
  readonly selectionControls?: TextSelectionControls | null;
  readonly contextMenuBuilder?: SelectableRegionContextMenuBuilder | null;
  readonly magnifierConfiguration?: TextMagnifierConfiguration | null;
  readonly onSelectionChanged?: ((content: SelectedContent | null) => void) | null;
}
export class SelectionArea extends StatefulWidget {
  readonly child: Widget;
  readonly focusNode: FocusNode | null;
  readonly selectionControls: TextSelectionControls | null;
  readonly contextMenuBuilder: SelectableRegionContextMenuBuilder | null;
  readonly magnifierConfiguration: TextMagnifierConfiguration | null;
  readonly onSelectionChanged: ((content: SelectedContent | null) => void) | null;
  readonly preferDomSelection: boolean;
  readonly preferBrowserContextMenu: boolean;
  constructor(options: SelectionAreaOptions) {
    const {
      child,
      focusNode = null,
      selectionControls = null,
      contextMenuBuilder = SelectionArea.defaultContextMenuBuilder,
      magnifierConfiguration = null,
      onSelectionChanged = null,
      key = null,
    } = options;
    super(key);
    this.preferDomSelection = prefersDomSelection(options);
    this.preferBrowserContextMenu = prefersBrowserContextMenu(options);
    this.child = child;
    this.focusNode = focusNode;
    this.selectionControls = selectionControls;
    this.contextMenuBuilder = contextMenuBuilder;
    this.magnifierConfiguration = magnifierConfiguration;
    this.onSelectionChanged = onSelectionChanged;
  }
  private static defaultContextMenuBuilder(
    context: BuildContext,
    selectableRegionState: SelectableRegionState,
  ): Widget {
    return NativeTextSelectionToolbar.forDefault(
      context,
      AdaptiveTextSelectionToolbar.selectableRegion({ selectableRegionState }),
      selectableRegionState.contextMenuSelectedText,
    );
  }
  createState(): SelectionAreaState {
    return new SelectionAreaState();
  }
}
export class SelectionAreaState extends State<SelectionArea> {
  private readonly regionKey = new GlobalKey<SelectableRegionState>();
  get selectableRegion(): SelectableRegionState {
    const state = this.regionKey.currentState;
    invariant(state, 'unmounted-selection-area', 'SelectionArea has no mounted SelectableRegion');
    return state;
  }
  build(context: BuildContext): Widget {
    const platform = Theme.of(context).platform;
    const controls =
      this.widget.selectionControls ??
      (platform === 'iOS'
        ? cupertinoTextSelectionHandleControls
        : platform === 'macOS'
          ? cupertinoDesktopTextSelectionHandleControls
          : platform === 'android' || platform === 'fuchsia'
            ? materialTextSelectionHandleControls
            : desktopTextSelectionHandleControls);
    return new SelectableRegion({
      key: this.regionKey,
      preferDomSelection: this.widget.preferDomSelection,
      preferBrowserContextMenu: this.widget.preferBrowserContextMenu,
      child: this.widget.child,
      focusNode: this.widget.focusNode,
      selectionControls: controls,
      contextMenuBuilder: this.widget.contextMenuBuilder,
      magnifierConfiguration:
        this.widget.magnifierConfiguration ?? TextMagnifier.adaptiveMagnifierConfiguration,
      onSelectionChanged: this.widget.onSelectionChanged,
    });
  }
}
