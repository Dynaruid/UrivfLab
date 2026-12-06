// SPDX-License-Identifier: BSD-3-Clause
import { ValueNotifier } from '@urivf/core/foundation/notifier';
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BorderRadius } from '@urivf/core/framework/painting/border-radius';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { BackdropFilter } from '@urivf/core/framework/widgets/backdrop-filter';
import {
  Builder,
  ClipRect,
  Column,
  Expanded,
  Padding,
  Positioned,
  Row,
  SizedBox,
  Stack,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { Container } from '@urivf/core/framework/widgets/container';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { GestureDetector } from '@urivf/core/framework/widgets/gesture-detector';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { ListenableBuilder } from '@urivf/core/framework/widgets/listenable-builder';
import { IgnorePointer } from '@urivf/core/framework/widgets/pointer-blocking';
import { RadioGroup } from '@urivf/core/framework/widgets/radio-group';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import { ListView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import type { VariableBlurQuality } from '@urivf/core/ui/image-filter';
import { FontWeight } from '@urivf/core/ui/typography';
import {
  CupertinoColors,
  CupertinoRadio,
  CupertinoSlider,
  CupertinoSwitch,
} from '@urivf/cupertino/widgets';
import { color, page } from './layout.ts';

const modes = {
  full: { label: 'Full quality', description: 'Full-resolution Gaussian blur.' },
  adaptive: {
    label: 'Adaptive',
    description: 'Gaussian blur that preserves detail near the clear edge.',
  },
  fastAdaptive: { label: 'Fast adaptive', description: 'Adaptive blur with fewer texture reads.' },
  quarter: { label: 'Fixed 1/4', description: 'Quarter-resolution Gaussian blur throughout.' },
  dualKawase: {
    label: 'Dual Kawase',
    description: 'A blur pyramid with Gaussian detail near the clear edge.',
  },
} as const;
const modeType = Symbol('VariableBlurQuality');
const rowColors = [
  CupertinoColors.systemBlue,
  CupertinoColors.systemPurple,
  CupertinoColors.systemOrange,
  CupertinoColors.systemGreen,
  CupertinoColors.systemPink,
  CupertinoColors.systemTeal,
] as const;

export class VariableBlurPage extends StatefulWidget {
  override createState(): State<VariableBlurPage> {
    return new VariableBlurState();
  }
}

class VariableBlurState extends State<VariableBlurPage> {
  private enabled = true;
  private mode: VariableBlurQuality = 'fastAdaptive';
  private readonly sigma = new ValueNotifier(20);
  private readonly scroll = new ScrollController();
  private readonly list = new RepaintBoundary(
    ListView.builder({
      controller: this.scroll,
      padding: EdgeInsets.only({ left: 16, right: 16, bottom: 24 }),
      itemCount: 60,
      prototypeItem: new Builder((context) => blurRow(context, 0)),
      addAutomaticKeepAlives: false,
      itemBuilder: blurRow,
    }),
  );

  override build(context: BuildContext): Widget {
    const secondary = color(context, CupertinoColors.secondaryLabel);
    return page(
      context,
      'Variable Blur',
      new Column(
        [
          new Padding(
            EdgeInsets.fromLTRB(16, 14, 16, 12),
            new Column(
              [
                new RepaintBoundary(
                  new ListenableBuilder(
                    this.sigma,
                    () =>
                      new Column(
                        [
                          new Row([
                            new Expanded(
                              new Text('Blur strength: ' + Math.round(this.sigma.value), {
                                style: new TextStyle({ fontWeight: FontWeight.w600 }),
                              }),
                            ),
                            new Semantics({
                              label: 'Variable blur',
                              child: new CupertinoSwitch({
                                value: this.enabled,
                                onChanged: (value) =>
                                  this.setState(() => {
                                    this.enabled = value;
                                  }),
                              }),
                            }),
                          ]),
                          new Semantics({
                            label: 'Blur strength',
                            child: new CupertinoSlider({
                              value: this.sigma.value,
                              min: 0,
                              max: 32,
                              onChanged: (value) => {
                                this.sigma.value = value;
                              },
                            }),
                          }),
                        ],
                        { crossAlign: 'stretch' },
                      ),
                  ),
                ),
                new RadioGroup<VariableBlurQuality>({
                  typeToken: modeType,
                  groupValue: this.mode,
                  onChanged: (value) => {
                    if (value) this.selectMode(value);
                  },
                  child: new Column([
                    new Row([this.choice('full'), this.choice('adaptive')]),
                    new Row([this.choice('fastAdaptive'), this.choice('quarter')]),
                    new Row([this.choice('dualKawase'), new Expanded(SizedBox.shrink())]),
                  ]),
                }),
                new Text(modes[this.mode].description, {
                  style: new TextStyle({ color: secondary, fontSize: 13 }),
                }),
                new Text('Scroll the list through the blur. Strong at the top, clear below.', {
                  style: new TextStyle({ color: secondary, fontSize: 14 }),
                }),
              ],
              { crossAlign: 'stretch', spacing: 5 },
            ),
          ),
          new Expanded(
            new LayoutBuilder((_, { maxWidth, maxHeight }) => {
              const height = Math.min(180, maxHeight);
              const bounds = { x: 0, y: 0, width: maxWidth, height };
              return new ClipRect(
                new Stack(
                  [
                    this.list,
                    new Positioned(
                      new IgnorePointer(
                        new ClipRect(
                          new ListenableBuilder(this.sigma, () => {
                            const sigma = this.sigma.value;
                            return new BackdropFilter({
                              enabled: this.enabled && sigma > 0 && height > 0,
                              filter: ImageFilter.variableBlur({
                                bounds,
                                startSigma: sigma,
                                endSigma: 0,
                                quality: this.mode,
                              }),
                              child: SizedBox.expand(),
                            });
                          }),
                        ),
                      ),
                      { top: 0, left: 0, right: 0, height },
                    ),
                  ],
                  { fit: 'expand' },
                ),
              );
            }),
          ),
        ],
        { crossAlign: 'stretch' },
      ),
    );
  }

  private selectMode(value: VariableBlurQuality): void {
    if (this.mode !== value)
      this.setState(() => {
        this.mode = value;
      });
  }

  private choice(value: VariableBlurQuality): Widget {
    const label = modes[value].label;
    return new Expanded(
      new GestureDetector(
        new SizedBox(
          undefined,
          34,
          new Row([
            new CupertinoRadio({ value, groupToken: modeType, semanticLabel: label }),
            new Expanded(new Text(label, { style: new TextStyle({ fontSize: 14 }) })),
          ]),
        ),
        { behavior: HitTestBehavior.opaque, onTap: () => this.selectMode(value) },
      ),
    );
  }

  override dispose(): void {
    this.sigma.dispose();
    this.scroll.dispose();
    super.dispose();
  }
}

function blurRow(context: BuildContext, index: number): Widget {
  const number = String(index + 1).padStart(2, '0');
  return new Padding(
    EdgeInsets.only({ bottom: 10 }),
    new Container({
      padding: EdgeInsets.all(16),
      decoration: new BoxDecoration({
        color: color(context, CupertinoColors.secondarySystemGroupedBackground),
        borderRadius: BorderRadius.circular(16),
      }),
      child: new Row(
        [
          new Container({
            width: 52,
            height: 52,
            alignment: Alignment.center,
            decoration: new BoxDecoration({
              color: color(context, rowColors[index % rowColors.length]!),
              borderRadius: BorderRadius.circular(12),
            }),
            child: new Text(number, {
              style: new TextStyle({
                color: 0xffffffff,
                fontSize: 20,
                fontWeight: FontWeight.bold,
              }),
            }),
          }),
          new Expanded(
            new Column(
              [
                new Text('List item ' + number, {
                  style: new TextStyle({ fontSize: 17, fontWeight: FontWeight.w600 }),
                }),
                new Text('Color, text and edges blur together.', {
                  style: new TextStyle({
                    fontSize: 13,
                    color: color(context, CupertinoColors.secondaryLabel),
                  }),
                }),
              ],
              { crossAlign: 'start', spacing: 4 },
            ),
          ),
        ],
        { spacing: 16 },
      ),
    }),
  );
}
