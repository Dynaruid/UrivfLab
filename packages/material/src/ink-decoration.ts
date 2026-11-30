// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Pinned ink_decoration.dart on the existing image, decoration and Material ink owners.
import { Element, StatefulWidget, State } from '@urivf/core/framework/widgets/framework';
import { FoundationBuildMode } from '@urivf/core/foundation/constants';
import type { Widget, WidgetOptions, BuildContext } from '@urivf/core/framework/widgets/framework';
import { createFrameworkAnchorKey } from '@urivf/core/framework/widgets/global-key';
import { Padding, Builder, SizedBox, ConstrainedBox } from '@urivf/core/framework/widgets/basic';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import { Visibility } from '@urivf/core/framework/widgets/visibility';
import { createLocalImageConfiguration } from '@urivf/core/framework/widgets/image';
import { EdgeInsets, EdgeInsetsGeometry } from '@urivf/core/framework/painting/edge-insets';
import { Decoration } from '@urivf/core/framework/painting/decoration';
import type { BoxPainter } from '@urivf/core/framework/painting/decoration';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import { isEmptyColorShapePainter } from '@urivf/core/framework/painting/color-shape-decoration';
import { DecorationImage } from '@urivf/core/framework/painting/decoration-image';
import type { ImageProvider } from '@urivf/core/framework/painting/image-provider';
import type { ImageErrorListener } from '@urivf/core/framework/painting/image-stream';
import type { ImageRepeat } from '@urivf/core/framework/painting/decoration-image';
import type { BoxFit } from '@urivf/core/framework/painting/box-fit';
import type { AlignmentGeometry } from '@urivf/core/framework/painting/alignment';
import type { ColorFilter } from '@urivf/core/ui/color-filter';
import type { Rect } from '@urivf/core/ui/rect';
import { ImageConfiguration } from '@urivf/core/framework/painting/image-configuration';
import { MatrixUtils } from '@urivf/core/framework/painting/matrix-utils';
import { valueEquals } from '@urivf/core/framework/painting/value-equality';
import type { Matrix4 } from '@urivf/core/math/matrix4';
import { Offset } from '@urivf/core/ui/offset';
import type { Canvas } from '@urivf/core/ui/canvas';
import type { Color } from '@urivf/core/ui/color';
import { DiagnosticsProperty } from '@urivf/core/foundation/diagnostics';
import type { DiagnosticPropertiesBuilder } from '@urivf/core/foundation/diagnostics';
import { invariant } from '@urivf/core/foundation/errors';
import { Material, InkFeature } from './material.ts';
import type { InkFeatureOptions } from './material.ts';
import { emptyInkDecoration } from './internal/material/empty-ink-decoration.ts';
export interface InkOptions extends WidgetOptions {
  readonly child?: Widget | null;
  readonly padding?: EdgeInsetsGeometry | null;
  readonly decoration?: Decoration | null;
  readonly color?: Color | null /** @dartType double? */;
  readonly width?: number | null /** @dartType double? */;
  readonly height?: number | null;
}
export interface InkImageOptions extends Omit<InkOptions, 'color' | 'decoration'> {
  readonly image: ImageProvider;
  readonly onImageError?: ImageErrorListener | null;
  readonly colorFilter?: ColorFilter | null;
  readonly fit?: BoxFit | null;
  readonly alignment?: AlignmentGeometry;
  readonly centerSlice?: Rect | null;
  readonly repeat?: ImageRepeat;
  readonly matchTextDirection?: boolean;
}
export class Ink extends StatefulWidget {
  readonly child: Widget | null;
  readonly padding: EdgeInsetsGeometry | null;
  readonly decoration: Decoration | null; /** @dartType double? */
  readonly width: number | null; /** @dartType double? */
  readonly height: number | null;
  constructor({
    key = null,
    child = null,
    padding = null,
    decoration = null,
    color = null,
    width = null,
    height = null,
  }: InkOptions = {}) {
    super(key);
    invariant(
      padding === null || padding.isNonNegative,
      'invalid-ink-padding',
      'Ink padding must be nonnegative',
    );
    invariant(
      decoration === null || decoration.debugAssertIsValid(),
      'invalid-ink-decoration',
      'Ink requires a valid decoration',
    );
    invariant(
      color === null || decoration === null,
      'conflicting-ink-decoration',
      'Ink color and decoration are exclusive',
    );
    this.child = child;
    this.padding = padding;
    this.decoration =
      decoration ?? (color !== null ? new BoxDecoration({ color: color.toARGB32() }) : null);
    this.width = width;
    this.height = height;
  }
  static image({
    image,
    onImageError = null,
    colorFilter = null,
    fit = null,
    alignment,
    centerSlice = null,
    repeat = 'noRepeat',
    matchTextDirection = false,
    ...options
  }: InkImageOptions): Ink {
    return new Ink({
      ...options,
      decoration: new BoxDecoration({
        image: new DecorationImage({
          image,
          onError: onImageError,
          colorFilter,
          fit,
          ...(alignment ? { alignment } : {}),
          centerSlice,
          repeat,
          matchTextDirection,
        }),
      }),
    });
  }
  get paddingIncludingDecoration(): EdgeInsetsGeometry {
    return (this.padding ?? EdgeInsets.zero).add(this.decoration?.padding ?? EdgeInsets.zero);
  }
  createState(): State {
    return new InkState();
  }
  override debugFillProperties(properties: DiagnosticPropertiesBuilder): void {
    super.debugFillProperties(properties);
    properties.add(new DiagnosticsProperty('padding', this.padding, { defaultValue: null }));
    properties.add(new DiagnosticsProperty('bg', this.decoration, { defaultValue: null }));
  }
}
class InkState extends State<Ink> {
  private readonly boxKey = createFrameworkAnchorKey();
  private ink: InkDecoration | null = null;
  private pendingInk = false;
  private readonly removed = () => {
    this.ink = null;
  };
  private buildContents(context: BuildContext): Widget {
    if (this.context instanceof Element && this.context._unpublishedScope) {
      if (!this.pendingInk) {
        this.pendingInk = true;
        this.context.owner._whenPreparationPaints(this.context, () => {
          this.pendingInk = false;
          if (this.mounted) this.updateInk(this.context);
        });
      }
    } else this.updateInk(context);
    return this.widget.child ?? new ConstrainedBox(undefined, BoxConstraints.expand());
  }
  private updateInk(context: BuildContext): void {
    if (this.ink === null) {
      const reference = (
        context instanceof Element && context._unpublishedScope
          ? context.owner._frameworkKeyContext(this.boxKey, context)
          : this.boxKey.currentContext
      )?.findRenderObject();
      invariant(
        reference instanceof RenderBox,
        'missing-ink-reference',
        'Ink requires its actual Padding render box',
      );
      this.ink = new InkDecoration({
        decoration: this.widget.decoration,
        isVisible: Visibility.of(context),
        configuration: createLocalImageConfiguration(context),
        controller: Material.of(context),
        referenceBox: reference,
        onRemoved: this.removed,
      });
    } else {
      this.ink.decoration = this.widget.decoration;
      this.ink.isVisible = Visibility.of(context);
      this.ink.configuration = createLocalImageConfiguration(context);
    }
  }
  build(context: BuildContext): Widget {
    if (FoundationBuildMode.debug) Material.of(context);
    let result: Widget = new Padding(
      this.widget.paddingIncludingDecoration,
      new Builder((c) => this.buildContents(c)),
      this.boxKey,
    );
    if (this.widget.width !== null || this.widget.height !== null)
      result = new SizedBox(
        this.widget.width ?? undefined,
        this.widget.height ?? undefined,
        result,
      );
    return result;
  }
  override deactivate(): void {
    try {
      this.ink?.dispose();
    } finally {
      super.deactivate();
    }
  }
  override dispose(): void {
    try {
      this.ink?.dispose();
    } finally {
      super.dispose();
    }
  }
}
export interface InkDecorationOptions extends InkFeatureOptions {
  readonly decoration: Decoration | null;
  readonly configuration: ImageConfiguration;
  readonly isVisible?: boolean;
}
const ordinaryInkDecorations = new WeakSet<InkDecoration>();
export class InkDecoration extends InkFeature {
  private emptyPaint = false;
  private painter: BoxPainter | null = null;
  private currentDecoration: Decoration | null = null;
  private visible = true;
  private currentConfiguration: ImageConfiguration;
  constructor({ decoration, configuration, isVisible = true, ...options }: InkDecorationOptions) {
    super(options);
    if (new.target === InkDecoration) ordinaryInkDecorations.add(this);
    this.currentConfiguration = configuration;
    try {
      this.decoration = decoration;
      this.isVisible = isVisible;
      this.controller.addInkFeature(this);
    } catch (error) {
      try {
        this.dispose();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Ink creation and retirement failed');
      }
      throw error;
    }
  }
  private assertLive(): void {
    invariant(!this.debugDisposed, 'disposed-ink-decoration', 'InkDecoration is disposed');
  }
  get decoration(): Decoration | null {
    return this.currentDecoration;
  }
  set decoration(value: Decoration | null) {
    this.assertLive();
    if (valueEquals(value, this.currentDecoration)) {
      // Keep the original value/painter equality contract, including a
      // caller's equal decoration. Only our still-owned default can cull.
      this.emptyPaint =
        ordinaryInkDecorations.has(this) &&
        value === emptyInkDecoration &&
        this.currentDecoration === emptyInkDecoration;
      return;
    }
    this.emptyPaint = false;
    this.currentDecoration = value;
    this.painter?.dispose();
    this.painter =
      value?.createBoxPainter(() => {
        if (!this.debugDisposed) this.controller.markNeedsPaint();
      }) ?? null;
    this.emptyPaint = ordinaryInkDecorations.has(this) && value === emptyInkDecoration;
    this.controller.markNeedsPaint();
  }
  get isVisible(): boolean {
    return this.visible;
  }
  set isVisible(value: boolean) {
    this.assertLive();
    if (value === this.visible) return;
    this.visible = value;
    this.controller.markNeedsPaint();
  }
  get configuration(): ImageConfiguration {
    return this.currentConfiguration;
  }
  set configuration(value: ImageConfiguration) {
    this.assertLive();
    if (value.equals(this.currentConfiguration)) return;
    this.currentConfiguration = value;
    this.controller.markNeedsPaint();
  }
  override paintOnMaterial(canvas: Canvas): void {
    if (
      ordinaryInkDecorations.has(this) &&
      Object.getPrototypeOf(this) === InkDecoration.prototype &&
      !Object.hasOwn(this, 'paintFeature') &&
      Object.getOwnPropertyDescriptor(InkDecoration.prototype, 'paintFeature')?.value ===
        inkDecorationPaint &&
      (this.emptyPaint || isEmptyColorShapePainter(this.painter))
    )
      return;
    super.paintOnMaterial(canvas);
  }
  protected paintFeature(canvas: Canvas, transform: Matrix4): void {
    if (this.painter === null || !this.visible) return;
    const origin = MatrixUtils.getAsTranslation(transform),
      configuration = this.currentConfiguration.copyWith({ size: this.referenceBox.size });
    if (origin === null) {
      canvas.save();
      try {
        canvas.transform(transform.storage);
        this.painter.paint(canvas, Offset.zero, configuration);
      } finally {
        canvas.restore();
      }
    } else this.painter.paint(canvas, origin, configuration);
  }
  override dispose(): void {
    if (this.debugDisposed) return;
    const painter = this.painter;
    this.painter = null;
    try {
      painter?.dispose();
    } finally {
      super.dispose();
    }
  }
}
const inkDecorationPaint = Object.getOwnPropertyDescriptor(
  InkDecoration.prototype,
  'paintFeature',
)!.value;
