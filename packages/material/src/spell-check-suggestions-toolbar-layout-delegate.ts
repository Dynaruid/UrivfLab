// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/spell_check_suggestions_toolbar_layout_delegate.dart @ 71e4717a61786faab4c7aa39825989305ed29e8a
import type { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { SingleChildLayoutDelegate } from '@urivf/core/framework/rendering/custom-layout';
import type { LayoutResult } from '@urivf/core/framework/rendering/layout-result';
import type { Offset, Size } from '@urivf/core/ui/geometry';

export class SpellCheckSuggestionsToolbarLayoutDelegate extends SingleChildLayoutDelegate {
  readonly anchor: Offset;
  constructor({ anchor }: { readonly anchor: Offset }) {
    super();
    this.anchor = anchor;
  }
  override getConstraintsForChild(constraints: BoxConstraints): BoxConstraints {
    return constraints.loosen();
  }
  override getPositionForChild(size: Size, child: Size): LayoutResult<Offset> {
    return this.layoutEngine.toolbarPosition({
      kind: 'Spelling',
      size,
      child,
      above: this.anchor,
      below: this.anchor,
      fits_above: null,
    });
  }
  override shouldRelayout(old: SpellCheckSuggestionsToolbarLayoutDelegate): boolean {
    return this.anchor.x !== old.anchor.x || this.anchor.y !== old.anchor.y;
  }
}
