// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { BackdropFilter } from '@urivf/core/framework/widgets/backdrop-filter';
import {
  ClipRect,
  ColoredBox,
  Column,
  Padding,
  Positioned,
  SizedBox,
  Stack,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import { ImageFiltered } from '@urivf/core/framework/widgets/image-filtered';
import { Opacity } from '@urivf/core/framework/widgets/opacity';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import type { Canvas } from '@urivf/core/ui/canvas';
import { Color } from '@urivf/core/ui/color';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import * as M from '@urivf/material/widgets';
import backdropTint from './effects/backdrop-tint.effect.ts';
import tintEffect from './effects/tint.effect.ts';

const region = { x: 0, y: 0, width: 280, height: 112 };
class Stripes extends CustomPainter {
  override paint(canvas: Canvas): void {
    const colors = [0xffc53e47, 0xff2ca589, 0xff1b58ac, 0xffdfa226];
    for (let stripe = 0; stripe < 20; stripe++)
      canvas.drawRect(
        { x: stripe * 14, y: 0, width: 9, height: region.height },
        new Paint({ color: colors[stripe % colors.length]! }),
      );
  }
  override shouldRepaint(): boolean {
    return false;
  }
}
const painter = new Stripes();
const picture = () =>
  new SizedBox(region.width, region.height, new CustomPaint(undefined, { painter }));
export class SceneEffectsScreen extends StatefulWidget {
  override createState(): State<SceneEffectsScreen> {
    return new SceneEffectsState();
  }
}
class SceneEffectsState extends State<SceneEffectsScreen> {
  private strength = 1;
  override build(): Widget {
    const tint = ImageFilter.shader(
      { effect: tintEffect, uniforms: [this.strength] },
      { bounds: region },
    );
    const blur = ImageFilter.variableBlur({
      bounds: region,
      startSigma: 0,
      endSigma: this.strength * 10,
      axis: 'horizontal',
    });
    const backdrop = () =>
      new Stack([
        picture(),
        Positioned.fill(new ClipRect(new BackdropFilter({ filter: blur, child: new SizedBox() }))),
      ]);
    const parameters = new Uint8Array(48);
    const values = new DataView(parameters.buffer);
    values.setFloat32(0, 1 - this.strength, true);
    values.setFloat32(4, this.strength, true);
    values.setFloat32(16, this.strength, true);
    values.setFloat32(20, 1 - this.strength, true);
    values.setFloat32(32, 1, true);
    const glsl = ImageFilter.webGL2Backdrop(backdropTint, { bounds: region, parameters });
    const preview = (title: string, identifier: string, child: Widget) =>
      new Column(
        [
          new Text(title),
          new Semantics({
            identifier,
            container: true,
            label: title + ' preview',
            child: new SizedBox(region.width, region.height, child),
          }),
        ],
        { crossAlign: 'start', mainSize: 'min', spacing: 8 },
      );
    return new M.Scaffold({
      appBar: new M.AppBar({ title: new Text('Scene effects') }),
      body: new SingleBoxScrollView({
        child: new Padding(
          EdgeInsets.all(24),
          new Column(
            [
              new M.TextButton({
                child: new Text(this.strength ? 'Disable effects' : 'Enable effects'),
                onPressed: () =>
                  this.setState(() => {
                    this.strength = this.strength ? 0 : 1;
                  }),
              }),
              new Text('Source'),
              picture(),
              new Text('Child filter'),
              new Semantics({
                identifier: 'testbed-child-filter',
                container: true,
                label: 'Color filter preview',
                child: new ClipRect(new ImageFiltered(picture(), { imageFilter: tint })),
              }),
              new Text('Variable backdrop blur'),
              new Semantics({
                identifier: 'testbed-backdrop-filter',
                container: true,
                label: 'Backdrop blur preview',
                child: new SizedBox(region.width, region.height, backdrop()),
              }),
              new Wrap(
                [
                  preview(
                    'Backdrop inside an opacity layer',
                    'testbed-nested-backdrop-filter',
                    new Stack([
                      Positioned.fill(new ColoredBox({ color: 0xff203040 })),
                      Positioned.fill(new ClipRect(new Opacity(backdrop(), { opacity: 0.75 }))),
                    ]),
                  ),
                  preview(
                    'WGSL backdrop',
                    'testbed-webgl2-backdrop',
                    new Stack([
                      Positioned.fill(new ColoredBox({ color: 0xff20a000 })),
                      new Positioned(new ColoredBox({ color: 0xffaf3000 }), {
                        top: 0,
                        left: 0,
                        right: 0,
                        height: region.height / 2,
                      }),
                      Positioned.fill(
                        new ClipRect(new BackdropFilter({ filter: glsl, child: new SizedBox() })),
                      ),
                    ]),
                  ),
                  // Material's splash with the seed that tests fix, pressed to see it spread.
                  preview(
                    'Ink sparkle',
                    'testbed-ink-sparkle',
                    new M.Material({
                      color: new Color(0xff203040),
                      child: new M.InkWell({
                        splashFactory: M.InkSparkle.constantTurbulenceSeedSplashFactory,
                        splashColor: new Color(0xcc1e88e5),
                        onTap() {},
                      }),
                    }),
                  ),
                ],
                { spacing: 16, runSpacing: 12 },
              ),
            ],
            { crossAlign: 'start', spacing: 8, mainSize: 'min' },
          ),
        ),
      }),
    });
  }
}
