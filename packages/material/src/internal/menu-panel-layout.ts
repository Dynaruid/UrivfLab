// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Adapted from packages/flutter/lib/src/material/menu_anchor.dart at
// 71e4717a61786faab4c7aa39825989305ed29e8a.
import { AlignmentDirectional } from '@urivf/core/framework/painting/alignment';
import type { AlignmentGeometry } from '@urivf/core/framework/painting/alignment';
import type { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { afterLayout, type LayoutResult } from '@urivf/core/framework/rendering/layout-result';
import {
  BoxConstraints,
  taffyBounds,
  boxConstraintsFromTaffy,
} from '@urivf/core/framework/rendering/constraints';
import { SingleChildLayoutDelegate } from '@urivf/core/framework/rendering/custom-layout';
import type { RawMenuOverlayInfo } from '@urivf/core/framework/widgets/raw-menu-anchor';
import type { Size } from '@urivf/core/ui/geometry';
import type { Offset } from '@urivf/core/ui/offset';
import { Rect } from '@urivf/core/ui/rect';
import type { TextDirection } from '@urivf/core/ui/typography';

export class MenuPanelLayout extends SingleChildLayoutDelegate {
  constructor(
    readonly info: RawMenuOverlayInfo,
    readonly alignment: AlignmentGeometry,
    readonly adjustment: Offset,
    readonly direction: TextDirection,
    readonly insets: EdgeInsets,
    readonly avoided: readonly Rect[],
    readonly limits: BoxConstraints,
    readonly anchoredWidth: boolean,
    readonly nested: boolean,
    readonly heightFactor: number,
  ) {
    super();
  }

  private allowedRegion(size: Size) {
    const area = this.insets.deflateRect(Rect.fromLTWH(0, 0, size.width, size.height));
    return this.layoutEngine.menuRegion({
      area,
      obstacles: [...this.avoided],
      anchor: this.info.anchorRect.center,
      distance: 'Edge',
      normalize: true,
    });
  }
  override getConstraintsForChild(parent: BoxConstraints): LayoutResult<BoxConstraints> {
    return afterLayout(this.allowedRegion(parent.biggest), (region) => {
      if (this.limits.enforce !== BoxConstraints.prototype.enforce) {
        const bounds = this.limits.enforce(
          BoxConstraints.loose(
            Rect.fromLTRB(region.left, region.top, region.right, region.bottom).size,
          ),
        );
        return this.anchoredWidth
          ? bounds.copyWith({ minWidth: bounds.constrainWidth(this.info.anchorRect.width) })
          : bounds;
      }
      return afterLayout(
        this.layoutEngine.menuPanelBounds({
          region,
          limits: taffyBounds(this.limits),
          width: this.anchoredWidth ? this.info.anchorRect.width : null,
        }),
        boxConstraintsFromTaffy,
      );
    });
  }
  override getPositionForChild(size: Size, child: Size) {
    return afterLayout(this.allowedRegion(size), (region) => {
      const { anchorRect: anchor, position } = this.info;
      const preferred = this.alignment.resolve(this.direction).withinRect(anchor);
      return this.layoutEngine.menuPanelPosition({
        region,
        anchor,
        position: position ?? null,
        preferred,
        adjustment: this.adjustment,
        child,
        factor: this.heightFactor,
        rtl: this.direction === 'rtl',
        directional: this.alignment instanceof AlignmentDirectional,
        nested: this.nested,
      });
    });
  }
  override shouldRelayout(old: MenuPanelLayout): boolean {
    return (
      this.info !== old.info ||
      this.alignment !== old.alignment ||
      this.adjustment !== old.adjustment ||
      this.direction !== old.direction ||
      !this.insets.equals(old.insets) ||
      this.avoided !== old.avoided ||
      !this.limits.equals(old.limits) ||
      this.anchoredWidth !== old.anchoredWidth ||
      this.nested !== old.nested ||
      this.heightFactor !== old.heightFactor
    );
  }
}
