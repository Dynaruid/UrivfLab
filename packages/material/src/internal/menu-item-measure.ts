// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/popup_menu.dart, dropdown.dart
// Revision: 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import { RenderProxyBox } from '@urivf/core/framework/rendering/boxes';
import type { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import type { RenderObject } from '@urivf/core/framework/rendering/object';
import { SingleChildRenderObjectWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import type { Size } from '@urivf/core/ui/geometry';

export class MenuItemMeasure extends SingleChildRenderObjectWidget {
  constructor(
    child: Widget,
    readonly onLayout: (size: Size) => void,
  ) {
    super(child);
  }
  override createRenderObject(): RenderMenuItemMeasure {
    return new RenderMenuItemMeasure(this.onLayout);
  }
  override updateRenderObject(_context: BuildContext, render: RenderObject): void {
    if (render instanceof RenderMenuItemMeasure) render.onLayout = this.onLayout;
  }
}
class RenderMenuItemMeasure extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderMenuItemMeasure';
  constructor(public onLayout: (size: Size) => void) {
    super();
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    const parentPerformLayout = super.performLayout.bind(this);
    return layoutSteps(this, function* () {
      const size = yield* readLayout(parentPerformLayout(constraints));
      this.onLayout(size);
      return size;
    });
  }
}
