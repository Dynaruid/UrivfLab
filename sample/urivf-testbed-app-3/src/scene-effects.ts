// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { BackdropFilter } from '@urivf/core/framework/widgets/backdrop-filter';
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
import { ImageFiltered } from '@urivf/core/framework/widgets/image-filtered';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import type { Canvas } from '@urivf/core/ui/canvas';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import * as M from '@urivf/material/widgets';
import tintSource from './tint.sksl?raw';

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
      { source: tintSource, uniforms: [this.strength] },
      { bounds: region },
    );
    const blur = ImageFilter.variableBlur({
      bounds: region,
      startSigma: 0,
      endSigma: this.strength * 10,
      axis: 'horizontal',
    });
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
              new Text('SkSL child filter'),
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
                child: new SizedBox(
                  region.width,
                  region.height,
                  new Stack([
                    picture(),
                    new Positioned(
                      new ClipRect(new BackdropFilter({ filter: blur, child: new SizedBox() })),
                      { left: 0, right: 0, top: 0, bottom: 0 },
                    ),
                  ]),
                ),
              }),
            ],
            { crossAlign: 'start', spacing: 8, mainSize: 'min' },
          ),
        ),
      }),
    });
  }
}
