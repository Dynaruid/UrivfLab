// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Flutter: packages/flutter/lib/src/cupertino/text_field.dart
// Revision: 71e4717a61786faab4c7aa39825989305ed29e8a
import {
  layoutSteps,
  readLayout,
  type LayoutResult,
} from '@urivf/core/framework/rendering/layout-result';
import { MultiChildRenderObjectWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget, BuildContext } from '@urivf/core/framework/widgets/framework';
import { KeyedSubtree } from '@urivf/core/framework/widgets/basic';
import { ValueKey } from '@urivf/core/foundation/key';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import type { RenderObject, TextBaseline } from '@urivf/core/framework/rendering/object';
import { type BoxConstraints, taffyBounds } from '@urivf/core/framework/rendering/constraints';
import type { Size } from '@urivf/core/ui/geometry';
import type { TextAlignVertical } from '@urivf/core/framework/painting/text-align-vertical';
import { invariant } from '@urivf/core/foundation/errors';
export interface BaselineStackConfiguration {
  readonly vertical: TextAlignVertical;
  readonly editorBaseline: TextBaseline;
  readonly placeholderBaseline: TextBaseline;
}
export class BaselineAlignedStack extends MultiChildRenderObjectWidget {
  readonly hasPlaceholder: boolean;
  constructor(
    editor: Widget,
    placeholder: Widget | null,
    readonly configuration: BaselineStackConfiguration,
  ) {
    super([
      ...(placeholder
        ? [new KeyedSubtree({ key: new ValueKey('placeholder'), child: placeholder })]
        : []),
      new KeyedSubtree({ key: new ValueKey('editor'), child: editor }),
    ]);
    this.hasPlaceholder = placeholder !== null;
  }
  createRenderObject(): RenderObject {
    return new RenderBaselineAlignedStack(this.hasPlaceholder, this.configuration);
  }
  override updateRenderObject(_context: BuildContext, render: RenderObject): void {
    invariant(
      render instanceof RenderBaselineAlignedStack,
      'invalid-cupertino-editor-stack',
      'Expected Cupertino baseline stack',
    );
    render.configure(this.hasPlaceholder, this.configuration);
  }
}
class RenderBaselineAlignedStack extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderBaselineAlignedStack';
  constructor(
    private hasPlaceholder: boolean,
    private configuration: BaselineStackConfiguration,
  ) {
    super();
  }
  protected override get childCountLimit(): number {
    return 2;
  }
  configure(hasPlaceholder: boolean, configuration: BaselineStackConfiguration): void {
    if (
      this.hasPlaceholder === hasPlaceholder &&
      this.configuration.vertical.y === configuration.vertical.y &&
      this.configuration.editorBaseline === configuration.editorBaseline &&
      this.configuration.placeholderBaseline === configuration.placeholderBaseline
    )
      return;
    this.hasPlaceholder = hasPlaceholder;
    this.configuration = configuration;
    this.markNeedsLayout();
  }
  private get editor(): RenderBox<RenderObject> {
    return this.children[this.hasPlaceholder ? 1 : 0]!;
  }
  private get placeholder(): RenderBox<RenderObject> | undefined {
    return this.hasPlaceholder ? this.children[0] : undefined;
  }
  private measure(
    constraints: BoxConstraints,
    dry: boolean,
  ): LayoutResult<{
    size: Size;
    editor_y: number;
    hint_y: number;
  }> {
    return layoutSteps(this, function* () {
      const editor = this.editor,
        placeholder = this.placeholder,
        c = this.configuration;
      const layout = (child: RenderBox<RenderObject>): LayoutResult<Size> =>
        layoutSteps(this, function* () {
          return dry
            ? yield* readLayout(child.getDryLayout(constraints))
            : (yield* readLayout(child.layout(constraints, { parentUsesSize: true })), child.size);
        });
      const baseline = (
        child: RenderBox<RenderObject>,
        size: Size,
        kind: TextBaseline,
      ): LayoutResult<number> =>
        layoutSteps(this, function* () {
          return (
            (dry
              ? yield* readLayout(child.getDryBaseline(constraints, kind))
              : yield* readLayout(child.getDistanceToBaseline(kind))) ?? size.height
          );
        });
      const editorSize = yield* readLayout(layout(editor)),
        editorBaseline = yield* readLayout(baseline(editor, editorSize, c.editorBaseline));
      let hint = null;
      if (placeholder) {
        const size = yield* readLayout(layout(placeholder));
        hint = {
          size,
          baseline: yield* readLayout(baseline(placeholder, size, c.placeholderBaseline)),
        };
      }
      return this.requiredLayoutSession.editorStack({
        bounds: taffyBounds(constraints),
        editor: { size: editorSize, baseline: editorBaseline },
        hint,
        vertical: c.vertical.y,
      });
    });
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      invariant(
        constraints.hasTightWidth,
        'loose-cupertino-editor-stack',
        'Cupertino baseline stack requires tight width',
      );
      const value = yield* readLayout(this.measure(constraints, false));
      this.editor.layoutOffset = { x: 0, y: value.editor_y };
      if (this.placeholder) this.placeholder.layoutOffset = { x: 0, y: value.hint_y };
      return value.size;
    });
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      return (yield* readLayout(this.measure(constraints, true))).size;
    });
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.stackIntrinsic([
        yield* readLayout(this.editor.getMinIntrinsicWidth(height)),
        (yield* readLayout(this.placeholder?.getMinIntrinsicWidth(height))) ?? 0,
      ]);
    });
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.stackIntrinsic([
        yield* readLayout(this.editor.getMaxIntrinsicWidth(height)),
        (yield* readLayout(this.placeholder?.getMaxIntrinsicWidth(height))) ?? 0,
      ]);
    });
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.stackIntrinsic([
        yield* readLayout(this.editor.getMinIntrinsicHeight(width)),
        (yield* readLayout(this.placeholder?.getMinIntrinsicHeight(width))) ?? 0,
      ]);
    });
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return layoutSteps(this, function* () {
      return this.requiredLayoutSession.stackIntrinsic([
        yield* readLayout(this.editor.getMaxIntrinsicHeight(width)),
        (yield* readLayout(this.placeholder?.getMaxIntrinsicHeight(width))) ?? 0,
      ]);
    });
  }
}
