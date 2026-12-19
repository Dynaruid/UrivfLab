// SPDX-License-Identifier: BSD-3-Clause
// Children of a translucent backdrop blur. A blur without bounds is a Skia backdrop layer on
// Ganesh: the children draw inside it and take the layer's alpha with the blur. A blur with
// bounds runs as a scene effect: only the blur mixes in by that alpha, and the children draw
// after it as in a plain save. The panels separate the two so each renderer can be compared.
//
// No public widget makes a translucent blur backdrop: only RawMagnifier folds an opacity into
// its backdrop layer, and it uses a matrix filter. `TranslucentBackdrop` sets the layer's
// opacity the way the magnifier does.
import { RenderProxyBox } from '@urivf/core/framework/rendering/boxes';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { BackdropFilterLayer, LayerHandle } from '@urivf/core/framework/rendering/layer';
import type { RenderObject } from '@urivf/core/framework/rendering/object';
import type { PaintingContext } from '@urivf/core/framework/painting/context';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import {
  ClipRect,
  Column,
  Padding,
  Positioned,
  SizedBox,
  Stack,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import {
  SingleChildRenderObjectWidget,
  State,
  StatefulWidget,
} from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import type { Canvas } from '@urivf/core/ui/canvas';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import * as M from '@urivf/material/widgets';

const size = { width: 200, height: 120 };
/** The area the backdrop filter covers, which the clip limits. */
const area = { x: 20, y: 20, width: 160, height: 80 };
const stripes = [0xffc53e47, 0xff2ca589, 0xff1b58ac, 0xffdfa226];
const alphas = [1, 0.75, 0.5, 0.25];

interface Case {
  readonly title: string;
  readonly identifier: string;
  readonly translucent: boolean;
  readonly bounded: boolean;
  readonly child: boolean;
}
const cases: readonly Case[] = [
  {
    title: 'Opaque blur, child',
    identifier: 'backdrop-opacity-opaque',
    translucent: false,
    bounded: false,
    child: true,
  },
  {
    title: 'Translucent blur, no child',
    identifier: 'backdrop-opacity-empty',
    translucent: true,
    bounded: false,
    child: false,
  },
  {
    title: 'Translucent blur, child',
    identifier: 'backdrop-opacity-plain',
    translucent: true,
    bounded: false,
    child: true,
  },
  {
    title: 'Translucent bounded blur, child',
    identifier: 'backdrop-opacity-bounded',
    translucent: true,
    bounded: true,
    child: true,
  },
];

/** A backdrop filter whose layer composites at `opacity`, as RawMagnifier's does. */
class TranslucentBackdrop extends SingleChildRenderObjectWidget {
  constructor(
    readonly filter: ImageFilter,
    readonly opacity: number,
    child: Widget,
  ) {
    super(child);
  }
  createRenderObject(): RenderTranslucentBackdrop {
    return new RenderTranslucentBackdrop(this.filter, this.opacity);
  }
  updateRenderObject(_context: BuildContext, render: RenderObject): void {
    (render as RenderTranslucentBackdrop).configure(this.filter, this.opacity);
  }
}
class RenderTranslucentBackdrop extends RenderProxyBox {
  private readonly retained = new LayerHandle<BackdropFilterLayer>();
  constructor(
    private filter: ImageFilter,
    private opacity: number,
  ) {
    super();
  }
  configure(filter: ImageFilter, opacity: number): void {
    this.filter = filter;
    this.opacity = opacity;
    this.markNeedsPaint();
  }
  override paint(context: PaintingContext): void {
    const layer = this.retained.layer ?? new BackdropFilterLayer();
    this.retained.layer = layer;
    layer.filter = this.filter;
    layer._setOpacity(this.opacity);
    context.pushLayer(layer, (child) => super.paint(child));
  }
  override detach(): void {
    try {
      super.detach();
    } finally {
      if (!this.attached) this.retained.dispose();
    }
  }
}

class Background extends CustomPainter {
  override paint(canvas: Canvas): void {
    for (let stripe = 0; stripe * 12 < size.width; stripe++)
      canvas.drawRect(
        { x: stripe * 12, y: 0, width: 7, height: size.height },
        new Paint({ color: stripes[stripe % stripes.length]! }),
      );
    canvas.drawRect(
      { x: 0, y: 52, width: size.width, height: 16 },
      new Paint({ color: 0xff101820 }),
    );
  }
  override shouldRepaint(): boolean {
    return false;
  }
}
/** An opaque card, so any alpha it shows came from the layer around it. */
class Card extends CustomPainter {
  override paint(canvas: Canvas): void {
    canvas.drawRRect({ x: 40, y: 16, width: 80, height: 48 }, 8, new Paint({ color: 0xffffffff }));
    canvas.drawRect({ x: 52, y: 36, width: 56, height: 8 }, new Paint({ color: 0xff101010 }));
  }
  override shouldRepaint(): boolean {
    return false;
  }
}
const background = new Background();
const card = new Card();

function panel(sample: Case, alpha: number): Widget {
  const filter = ImageFilter.blur({
    sigmaX: 6,
    sigmaY: 6,
    bounds: sample.bounded ? { x: 0, y: 0, width: area.width, height: area.height } : null,
  });
  return new SizedBox(
    size.width,
    size.height,
    new Stack([
      Positioned.fill(new CustomPaint(undefined, { painter: background })),
      new Positioned(
        new ClipRect(
          new TranslucentBackdrop(
            filter,
            sample.translucent ? alpha : 1,
            sample.child
              ? new SizedBox(area.width, area.height, new CustomPaint(undefined, { painter: card }))
              : new SizedBox(),
          ),
        ),
        { left: area.x, top: area.y, width: area.width, height: area.height },
      ),
    ]),
  );
}

/** Four panels that tell the alpha a translucent backdrop blur gives its children. */
export class BackdropOpacityScreen extends StatefulWidget {
  override createState(): State<BackdropOpacityScreen> {
    return new BackdropOpacityState();
  }
}
class BackdropOpacityState extends State<BackdropOpacityScreen> {
  private alpha = 0.5;
  override build(): Widget {
    const content = new Column(
      [
        new Text(
          'A blur without bounds is a Skia backdrop layer on Ganesh, so its child takes the ' +
            'alpha too. A bounded blur mixes only the blur in, and its child stays opaque.',
        ),
        new M.TextButton({
          child: new Text('Backdrop alpha: ' + Math.round(this.alpha * 100) + '%'),
          onPressed: () =>
            this.setState(() => {
              this.alpha = alphas[(alphas.indexOf(this.alpha) + 1) % alphas.length]!;
            }),
        }),
        new Wrap(
          cases.map(
            (sample) =>
              new Column(
                [
                  new Text(sample.title),
                  new Semantics({
                    identifier: sample.identifier,
                    container: true,
                    label: sample.title + ' preview',
                    child: panel(sample, this.alpha),
                  }),
                ],
                { crossAlign: 'start', mainSize: 'min', spacing: 8 },
              ),
          ),
          { spacing: 16, runSpacing: 12 },
        ),
      ],
      { crossAlign: 'start', mainSize: 'min', spacing: 8 },
    );
    return new M.Scaffold({
      appBar: new M.AppBar({ title: new Text('Translucent backdrop blur children') }),
      body: new SingleBoxScrollView({ child: new Padding(EdgeInsets.all(24), content) }),
    });
  }
}
