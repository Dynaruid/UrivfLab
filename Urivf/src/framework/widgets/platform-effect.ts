// SPDX-License-Identifier: BSD-3-Clause
import type { PaintingContext } from '../painting/context.ts';
import { RenderProxyBox } from '../rendering/boxes.ts';
import { PlatformViewLayer } from '../rendering/layer.ts';
import { SingleChildRenderObjectWidget } from './framework.ts';
import type { BuildContext, Widget, WidgetOptions } from './framework.ts';

export interface PlatformEffectStyle {
  /** Blur strength from 0 to 1, corresponding to a logical sigma from 0 to 16. */
  readonly strength?: number;
  /** Saturation multiplier from 0 to 2. */
  readonly saturation?: number;
  /** ARGB color painted over the backdrop, including on hosts that cannot sample it. */
  readonly tint?: number;
}

export interface PlatformEffectOptions extends WidgetOptions {
  readonly style?: PlatformEffectStyle;
  readonly child?: Widget;
}

/** Applies an effect to the scene behind this box and then paints its child. */
export class PlatformEffect extends SingleChildRenderObjectWidget {
  readonly style: Readonly<Required<PlatformEffectStyle>>;

  constructor({ style, child, key = null }: PlatformEffectOptions = {}) {
    super(child, { key });
    const { strength = 0.375, saturation = 1, tint = 0 } = style ?? {};
    if (!(Number.isFinite(strength) && strength >= 0 && strength <= 1))
      throw new RangeError('PlatformEffect strength must be between 0 and 1');
    if (!(Number.isFinite(saturation) && saturation >= 0 && saturation <= 2))
      throw new RangeError('PlatformEffect saturation must be between 0 and 2');
    if (!(Number.isInteger(tint) && tint >= 0 && tint <= 0xffffffff))
      throw new RangeError('PlatformEffect tint must be a 32-bit ARGB color');
    this.style = Object.freeze({ strength, saturation, tint });
  }

  override createRenderObject(): RenderPlatformEffect {
    return new RenderPlatformEffect(this.style);
  }

  override updateRenderObject(_context: BuildContext, render: RenderPlatformEffect): void {
    render.configure(this.style);
  }
}

class RenderPlatformEffect extends RenderProxyBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderPlatformEffect';
  constructor(private style: PlatformEffect['style']) {
    super();
  }

  configure(style: PlatformEffect['style']): void {
    this.assertCanMutateLayoutProperty();
    const previous = this.style;
    if (
      style.strength === previous.strength &&
      style.saturation === previous.saturation &&
      style.tint === previous.tint
    )
      return;
    this.style = style;
    this.markNeedsPaint();
  }

  override paint(context: PaintingContext): void {
    const bounds = this.paintBounds;
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const { strength, saturation, tint } = this.style;
    context.pushClipRect(this.needsCompositing, { x: 0, y: 0 }, bounds, (clipped) => {
      if (strength !== 0 || saturation !== 1)
        clipped.addLayer(
          new PlatformViewLayer({ effect: { bounds, sigma: strength * 16, saturation } }),
        );
      if (tint >>> 24) clipped.addCommands([{ op: 'rect', rect: bounds, color: tint }]);
      super.paint(clipped);
    });
  }
}
