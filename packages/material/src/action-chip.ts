// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Resolved API projection from the assessed full pinned source IR; functional build/State/render owners are explicit.
import { StatelessWidget, Widget } from '@urivf/core/framework/widgets/framework';
import type { WidgetOptions, BuildContext } from '@urivf/core/framework/widgets/framework';
import type { TextStyle } from '@urivf/core/framework/painting/text-style';
import type { EdgeInsetsGeometry } from '@urivf/core/framework/painting/edge-insets';
import type { BorderSide, OutlinedBorder } from '@urivf/core/framework/painting/borders';
import '@urivf/core/framework/painting/circle-border';
import type { Clip } from '@urivf/core/ui/clip';
import type { FocusNode } from '@urivf/core/framework/widgets/focus';
import type { Color } from '@urivf/core/ui/color';
import type { WidgetStateProperty } from '@urivf/core/framework/widgets/widget-state';
import type { VisualDensity, MaterialTapTargetSize } from './theme-data.ts';
import type { IconThemeData } from '@urivf/core/framework/widgets/icon-theme-data';
import type { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import type { ChipAnimationStyle } from './chip-animation-style.ts';
import type { MouseCursor } from '@urivf/core/services/mouse-cursor';
import './chip-theme.ts';
import '@urivf/core/framework/widgets/icon';
import './icons.ts';
import { chipDefaultsM3 } from './internal/chip/chip-defaults.ts';
import { invariant } from '@urivf/core/foundation/errors';
import { RawChip } from './raw-chip.ts';
export interface ActionChipOptions extends WidgetOptions {
  readonly avatar?: Widget | null;
  readonly label: Widget;
  readonly labelStyle?: TextStyle | null;
  readonly labelPadding?: EdgeInsetsGeometry | null;
  readonly onPressed?: (() => void) | null;
  /** @dartType double? */ readonly pressElevation?: number | null;
  readonly tooltip?: string | null;
  readonly side?: BorderSide | null;
  readonly shape?: OutlinedBorder | null;
  readonly clipBehavior?: Clip;
  readonly focusNode?: FocusNode | null;
  readonly autofocus?: boolean;
  readonly color?: WidgetStateProperty<Color | null> | null;
  readonly backgroundColor?: Color | null;
  readonly disabledColor?: Color | null;
  readonly padding?: EdgeInsetsGeometry | null;
  readonly visualDensity?: VisualDensity | null;
  readonly materialTapTargetSize?: MaterialTapTargetSize | null;
  /** @dartType double? */ readonly elevation?: number | null;
  readonly shadowColor?: Color | null;
  readonly surfaceTintColor?: Color | null;
  readonly iconTheme?: IconThemeData | null;
  readonly avatarBoxConstraints?: BoxConstraints | null;
  readonly chipAnimationStyle?: ChipAnimationStyle | null;
  readonly mouseCursor?: MouseCursor | null;
}
export class ActionChip extends StatelessWidget {
  readonly avatar: Widget | null;
  readonly label: Widget;
  readonly labelStyle: TextStyle | null;
  readonly labelPadding: EdgeInsetsGeometry | null;
  readonly onPressed: (() => void) | null;
  /** @dartType double? */ readonly pressElevation: number | null;
  readonly tooltip: string | null;
  readonly side: BorderSide | null;
  readonly shape: OutlinedBorder | null;
  readonly clipBehavior: Clip;
  readonly focusNode: FocusNode | null;
  readonly autofocus: boolean;
  readonly color: WidgetStateProperty<Color | null> | null;
  readonly backgroundColor: Color | null;
  readonly disabledColor: Color | null;
  readonly padding: EdgeInsetsGeometry | null;
  readonly visualDensity: VisualDensity | null;
  readonly materialTapTargetSize: MaterialTapTargetSize | null;
  /** @dartType double? */ readonly elevation: number | null;
  readonly shadowColor: Color | null;
  readonly surfaceTintColor: Color | null;
  readonly iconTheme: IconThemeData | null;
  readonly avatarBoxConstraints: BoxConstraints | null;
  readonly chipAnimationStyle: ChipAnimationStyle | null;
  readonly mouseCursor: MouseCursor | null;
  private elevatedVariant = false;
  get isEnabled(): boolean {
    return this.onPressed !== null;
  }
  /**
   * @dartParam pressElevation double?
   * @dartParam elevation double?
   */
  constructor(o: ActionChipOptions) {
    super(o.key ?? null);
    invariant(
      o.label instanceof Widget,
      'invalid-chip-label',
      'Chip requires an owning Widget label',
    );
    this.avatar = o.avatar ?? null;
    this.label = o.label;
    this.labelStyle = o.labelStyle ?? null;
    this.labelPadding = o.labelPadding ?? null;
    this.onPressed = o.onPressed ?? null;
    this.pressElevation = o.pressElevation ?? null;
    this.tooltip = o.tooltip ?? null;
    this.side = o.side ?? null;
    this.shape = o.shape ?? null;
    this.clipBehavior = o.clipBehavior ?? 'none';
    this.focusNode = o.focusNode ?? null;
    this.autofocus = o.autofocus ?? false;
    this.color = o.color ?? null;
    this.backgroundColor = o.backgroundColor ?? null;
    this.disabledColor = o.disabledColor ?? null;
    this.padding = o.padding ?? null;
    this.visualDensity = o.visualDensity ?? null;
    this.materialTapTargetSize = o.materialTapTargetSize ?? null;
    this.elevation = o.elevation ?? null;
    this.shadowColor = o.shadowColor ?? null;
    this.surfaceTintColor = o.surfaceTintColor ?? null;
    this.iconTheme = o.iconTheme ?? null;
    this.avatarBoxConstraints = o.avatarBoxConstraints ?? null;
    this.chipAnimationStyle = o.chipAnimationStyle ?? null;
    this.mouseCursor = o.mouseCursor ?? null;
    invariant(
      this.elevation === null || this.elevation >= 0,
      'invalid-chip-elevation',
      'Chip elevation must be nonnegative',
    );
    invariant(
      this.pressElevation === null || this.pressElevation >= 0,
      'invalid-chip-elevation',
      'Chip elevation must be nonnegative',
    );
  }
  /**
   * @dartParam pressElevation double?
   * @dartParam elevation double?
   */
  static elevated(o: ActionChipOptions): ActionChip {
    const result = new ActionChip(o);
    result.elevatedVariant = true;
    return result;
  }
  build(context: BuildContext): Widget {
    return new RawChip({
      avatar: this.avatar,
      label: this.label,
      labelStyle: this.labelStyle,
      labelPadding: this.labelPadding,
      onPressed: this.onPressed,
      pressElevation: this.pressElevation,
      tooltip: this.tooltip,
      side: this.side,
      shape: this.shape,
      clipBehavior: this.clipBehavior,
      focusNode: this.focusNode,
      autofocus: this.autofocus,
      color: this.color,
      backgroundColor: this.backgroundColor,
      disabledColor: this.disabledColor,
      padding: this.padding,
      visualDensity: this.visualDensity,
      materialTapTargetSize: this.materialTapTargetSize,
      elevation: this.elevation,
      shadowColor: this.shadowColor,
      surfaceTintColor: this.surfaceTintColor,
      iconTheme: this.iconTheme,
      avatarBoxConstraints: this.avatarBoxConstraints,
      chipAnimationStyle: this.chipAnimationStyle,
      mouseCursor: this.mouseCursor,
      defaultProperties: chipDefaultsM3(
        context,
        'ActionChip',
        this.isEnabled,
        false,
        this.elevatedVariant,
      ),
      isEnabled: this.isEnabled,
    });
  }
}
