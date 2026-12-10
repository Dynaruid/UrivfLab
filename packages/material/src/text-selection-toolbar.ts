// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/material/text_selection_toolbar.dart @ 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  PublishedLayoutValue,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import {
  StatelessWidget,
  StatefulWidget,
  State,
  MultiChildRenderObjectWidget,
  SingleChildRenderObjectWidget,
} from '@urivf/core/framework/widgets/framework';
import { AnimatedSize } from '@urivf/core/framework/widgets/animated-size';
import { UniqueKey } from '@urivf/core/foundation/key';
import { RenderProxyBox } from '@urivf/core/framework/rendering/boxes';
import type { BuildContext, Widget, WidgetOptions } from '@urivf/core/framework/widgets/framework';
import { Padding } from '@urivf/core/framework/widgets/basic';
import { CustomSingleChildLayout } from '@urivf/core/framework/widgets/custom-layout';
import { ContextMenuButtonFocus } from '@urivf/core/framework/widgets/context-menu-controller';
import { Icon } from '@urivf/core/framework/widgets/icon';
import {
  RenderTextSelectionToolbarItem,
  TextSelectionToolbarItem,
  TextSelectionToolbarLayoutDelegate,
} from '@urivf/core/framework/widgets/text-selection-toolbar-layout-delegate';
import { Directionality, MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { BorderRadius } from '@urivf/core/framework/painting/border-radius';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import type { RenderObject, HitTestEntry } from '@urivf/core/framework/rendering/object';
import {
  BoxConstraints,
  boxConstraintsFromTaffy,
  taffyBounds,
} from '@urivf/core/framework/rendering/constraints';
import type { PaintingContext } from '@urivf/core/framework/painting/context';
import { Offset } from '@urivf/core/ui/offset';
import type { Offset as Point, Size, TransformMatrix } from '@urivf/core/ui/geometry';
import {
  contains,
  inversePaintTransform,
  transform,
  multiply,
  identity,
} from '@urivf/core/ui/geometry';
import type { SemanticsNode, Rect } from '@urivf/core/ui/types';
import { Color } from '@urivf/core/ui/color';
import { CupertinoTextSelectionToolbar } from '@urivf/cupertino/text-selection-toolbar';
import { IconButton } from './icon-button.ts';
import { Icons } from './icons.ts';
import { defaultMaterialColorScheme } from './internal/theme/default-color-schemes.ts';
import { Material, MaterialType } from './material.ts';
import { Theme } from './theme.ts';
import { MaterialLocalizations } from './material-localizations.ts';

const toolbarHeight = 44;
const toolbarContentDistance = 8;

export type ToolbarBuilder = (context: BuildContext, child: Widget) => Widget;
export interface TextSelectionToolbarOptions extends WidgetOptions {
  readonly anchorAbove: Offset;
  readonly anchorBelow: Offset;
  readonly children: readonly Widget[];
  readonly toolbarBuilder?: ToolbarBuilder;
}
export class TextSelectionToolbar extends StatelessWidget {
  static readonly kHandleSize = 22;
  static readonly kToolbarContentDistanceBelow = TextSelectionToolbar.kHandleSize - 2;
  readonly anchorAbove: Offset;
  readonly anchorBelow: Offset;
  readonly children: readonly Widget[];
  readonly toolbarBuilder: ToolbarBuilder;
  constructor({
    anchorAbove,
    anchorBelow,
    children,
    toolbarBuilder = TextSelectionToolbar.defaultToolbarBuilder,
    key = null,
  }: TextSelectionToolbarOptions) {
    super(key);
    if (!children.length) throw new Error('TextSelectionToolbar requires children');
    this.anchorAbove = anchorAbove;
    this.anchorBelow = anchorBelow;
    this.children = Object.freeze([...children]);
    this.toolbarBuilder = toolbarBuilder;
  }
  static defaultToolbarBuilder(context: BuildContext, child: Widget): Widget {
    const colors = Theme.of(context).colorScheme,
      defaultSurface = colors.surface === defaultMaterialColorScheme(colors.brightness).surface,
      color = defaultSurface
        ? colors.brightness === 'dark'
          ? 0xff424242
          : 0xffffffff
        : colors.surface;
    return new Material({
      type: MaterialType.card,
      color: new Color(color),
      elevation: 1,
      borderRadius: BorderRadius.circular(toolbarHeight / 2),
      clipBehavior: 'antiAlias',
      child,
    });
  }
  build(context: BuildContext): Widget {
    const screenPadding = CupertinoTextSelectionToolbar.kToolbarScreenPadding;
    const above = this.anchorAbove.subtract(new Offset(0, toolbarContentDistance)),
      below = this.anchorBelow.add(
        new Offset(0, TextSelectionToolbar.kToolbarContentDistanceBelow),
      ),
      top = MediaQuery.paddingOf(context).top + screenPadding,
      adjustment = new Offset(screenPadding, top),
      fitsAbove = toolbarHeight <= above.dy - toolbarContentDistance - top;
    return new Padding(
      {
        left: screenPadding,
        top,
        right: screenPadding,
        bottom:
          Math.max(MediaQuery.paddingOf(context).bottom, MediaQuery.viewInsetsOf(context).bottom) +
          screenPadding,
      },
      new CustomSingleChildLayout(
        new ToolbarOverflow({
          children: this.children,
          isAbove: fitsAbove,
          toolbarBuilder: this.toolbarBuilder,
        }),
        new TextSelectionToolbarLayoutDelegate({
          anchorAbove: above.subtract(adjustment),
          anchorBelow: below.subtract(adjustment),
          fitsAbove,
        }),
      ),
    );
  }
}
class ToolbarOverflow extends StatefulWidget {
  readonly children: readonly Widget[];
  readonly isAbove: boolean;
  readonly toolbarBuilder: ToolbarBuilder;
  constructor(options: {
    readonly children: readonly Widget[];
    readonly isAbove: boolean;
    readonly toolbarBuilder: ToolbarBuilder;
  }) {
    super();
    this.children = options.children;
    this.isAbove = options.isAbove;
    this.toolbarBuilder = options.toolbarBuilder;
  }
  createState(): State<ToolbarOverflow> {
    return new ToolbarOverflowState();
  }
}
class ToolbarOverflowState extends State<ToolbarOverflow> {
  private open = false;
  private containerKey = new UniqueKey();
  override didUpdateWidget(old: ToolbarOverflow): void {
    super.didUpdateWidget(old);
    if (
      old.children.length !== this.widget.children.length ||
      old.children.some((child, i) => child !== this.widget.children[i])
    ) {
      this.open = false;
      this.containerKey = new UniqueKey();
    }
  }
  build(context: BuildContext): Widget {
    const toggle = () =>
      this.setState(() => {
        this.open = !this.open;
      });
    const localizations = MaterialLocalizations.of(context),
      label = this.open ? localizations.backButtonTooltip : localizations.moreButtonTooltip,
      direction = Directionality.of(context),
      nav = new Material({
        type: MaterialType.card,
        color: new Color(0),
        child: new ContextMenuButtonFocus(
          new IconButton({
            icon: new Icon(this.open ? Icons.arrow_back : Icons.more_vert),
            onPressed: toggle,
            tooltip: label,
          }),
          toggle,
        ),
      });
    return new TrailingEdgeAlign(
      new AnimatedSize({
        duration: 140,
        child: this.widget.toolbarBuilder(
          context,
          new ToolbarItems(
            [nav, ...this.widget.children],
            this.open,
            this.widget.isAbove,
            direction,
          ),
        ),
      }),
      this.open,
      direction,
      this.containerKey,
    );
  }
}
class TrailingEdgeAlign extends SingleChildRenderObjectWidget {
  constructor(
    child: Widget,
    readonly open: boolean,
    readonly direction: 'ltr' | 'rtl',
    key: UniqueKey,
  ) {
    super(child, { key });
  }
  createRenderObject(): RenderTrailingEdgeAlign {
    return new RenderTrailingEdgeAlign(this.open, this.direction);
  }
  updateRenderObject(_context: BuildContext, render: RenderObject): void {
    if (!(render instanceof RenderTrailingEdgeAlign))
      throw new Error('Wrong trailing edge renderer');
    render.configure(this.open, this.direction);
  }
}
class RenderTrailingEdgeAlign extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderTrailingEdgeAlign';
  private readonly closedWidth = new PublishedLayoutValue<number | null>(null);
  constructor(
    private open: boolean,
    private direction: 'ltr' | 'rtl',
  ) {
    super();
  }
  configure(open: boolean, direction: 'ltr' | 'rtl'): void {
    this.assertCanMutateLayoutProperty();
    if (this.open !== open || this.direction !== direction) {
      this.open = open;
      this.direction = direction;
      this.markNeedsLayout();
    }
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      if (!this.child) return constraints.smallest;
      yield* readLayout(this.child.layout(constraints.loosen(), { parentUsesSize: true }));
      if (!this.open && this.closedWidth.value === null)
        this.closedWidth.value = this.child.size.width;
      const plan = yield* readLayout(
        this.requiredLayoutSession.trailingToolbar({
          bounds: taffyBounds(constraints),
          child: this.child.size,
          closed_width: this.closedWidth.value ?? 0,
          rtl: this.direction === 'rtl',
        }),
      );
      this.child.layoutOffset = plan.offset;
      return plan.size;
    });
  }
}
class ToolbarItems extends MultiChildRenderObjectWidget {
  constructor(
    children: readonly Widget[],
    readonly open: boolean,
    readonly above: boolean,
    readonly direction: 'ltr' | 'rtl',
  ) {
    super(children.map((child) => new TextSelectionToolbarItem(child)));
  }
  createRenderObject(): RenderToolbarItems {
    return new RenderToolbarItems(this.open, this.above, this.direction);
  }
  updateRenderObject(_context: BuildContext, render: RenderObject): void {
    if (!(render instanceof RenderToolbarItems)) throw new Error('Wrong toolbar renderer');
    render.configure(this.open, this.above, this.direction);
  }
}
/** Source Material overflow layout; hidden children cannot paint, hit, or expose semantics. */
class RenderToolbarItems extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderToolbarItems';
  private readonly visible = new PublishedLayoutValue(new Set<RenderObject>());
  constructor(
    private open: boolean,
    private above: boolean,
    private direction: 'ltr' | 'rtl',
  ) {
    super();
  }
  configure(open: boolean, above: boolean, direction: 'ltr' | 'rtl'): void {
    this.assertCanMutateLayoutProperty();
    if (open !== this.open || above !== this.above || direction !== this.direction) {
      this.open = open;
      this.above = above;
      this.direction = direction;
      this.markNeedsLayout();
    }
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const children = this.children,
        nav = children[0];
      const session = this.requiredLayoutSession;
      const bounds = taffyBounds(constraints);
      const visible = new Set<RenderObject>();
      const sizes: Size[] = [];
      if (nav) {
        const slot = boxConstraintsFromTaffy(
          yield* readLayout(
            session.toolbarItemBounds({ bounds, height: this.open ? null : toolbarHeight }),
          ),
        );
        let width = 0;
        for (const child of children) {
          yield* readLayout(child.layout(slot, { parentUsesSize: true }));
          sizes.push(child.size);
          if (!this.open && sizes.length < children.length) {
            const fit = yield* readLayout(
              session.toolbarFit({
                previous: width,
                child: child.size.width,
                maximum: slot.maxWidth,
              }),
            );
            width = fit.width;
            if (!fit.fits && child !== nav) break;
          }
        }
      }
      const plan = yield* readLayout(
        session.materialToolbar({
          bounds,
          count: children.length,
          children: sizes,
          open: this.open,
          above: this.above,
          rtl: this.direction === 'rtl',
        }),
      );
      for (const index of plan.visible) visible.add(children[index]!);
      for (const { index, offset } of plan.positions) children[index]!.layoutOffset = offset;
      if (plan.stretch) {
        const tight = boxConstraintsFromTaffy(plan.stretch);
        for (const index of plan.visible)
          if (index !== 0)
            yield* readLayout(children[index]!.layout(tight, { parentUsesSize: true }));
      }
      const before = this.visible.value;
      this.visible.value = visible;
      for (const child of this.children) {
        if (child instanceof RenderTextSelectionToolbarItem) child.setVisible(visible.has(child));
      }
      if (before.size !== visible.size || [...before].some((child) => !visible.has(child)))
        this.markNeedsSemanticsUpdate();
      return plan.size;
    });
  }
  override paintsChild(child: RenderObject): boolean {
    return this.visible.value.has(child);
  }
  override paint(context: PaintingContext): void {
    for (const child of this.children)
      if (this.visible.value.has(child)) context.paintChild(child, this.childTransform(child));
  }
  override hitTest(
    position: Point,
    result: HitTestEntry[],
    toLocal: TransformMatrix = identity,
  ): boolean {
    if (
      !contains(
        {
          x: 0,
          y: 0,
          ...this.size,
        },
        position,
      )
    )
      return false;
    for (const child of [...this.children].reverse())
      if (this.visible.value.has(child)) {
        const matrix = inversePaintTransform(this.childTransform(child));
        if (matrix && child.hitTest(transform(matrix, position), result, multiply(matrix, toLocal)))
          return true;
      }
    return false;
  }
  override visitChildrenForSemantics(visitor: (child: RenderObject) => void): void {
    for (const child of this.children) if (this.visible.value.has(child)) visitor(child);
  }
  override collectSemantics(
    output: SemanticsNode[],
    matrix: TransformMatrix = identity,
    clip?: Rect,
  ): void {
    for (const child of this.children)
      if (this.visible.value.has(child))
        child.collectSemantics(output, multiply(matrix, this.childTransform(child)), clip);
  }
}
