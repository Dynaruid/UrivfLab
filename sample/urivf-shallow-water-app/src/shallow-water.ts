// SPDX-License-Identifier: BSD-3-Clause
import type { Ticker } from '@urivf/core/framework/animation/ticker';
import { DragStartBehavior } from '@urivf/core/framework/gestures/recognizer';
import { BorderSide } from '@urivf/core/framework/painting/borders';
import { CircleBorder } from '@urivf/core/framework/painting/circle-border';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { BackdropFilter } from '@urivf/core/framework/widgets/backdrop-filter';
import {
  Center,
  Column,
  DecoratedBox,
  Expanded,
  Padding,
  Positioned,
  Row,
  SizedBox,
  Stack,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import {
  InheritedWidget,
  State,
  StatefulWidget,
  type BuildContext,
  type Widget,
} from '@urivf/core/framework/widgets/framework';
import { GestureDetector } from '@urivf/core/framework/widgets/gesture-detector';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { Overlay, OverlayEntry } from '@urivf/core/framework/widgets/overlay';
import { Listener } from '@urivf/core/framework/widgets/listener';
import { IgnorePointer } from '@urivf/core/framework/widgets/pointer-blocking';
import { MergeSemantics, Semantics } from '@urivf/core/framework/widgets/semantics';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { SingleTickerProviderStateMixin } from '@urivf/core/framework/widgets/ticker-provider';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import { Color } from '@urivf/core/ui/color';
import type { Size } from '@urivf/core/ui/geometry';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import type { Rect } from '@urivf/core/ui/types';
import { FontWeight } from '@urivf/core/ui/typography';
import * as M from '@urivf/material/widgets';
import fragment from '../assets/shaders/shallow-water-webgl2/fragment.glsl?raw';
import vertex from '../assets/shaders/shallow-water-webgl2/vertex.glsl?raw';
import bindings from '../assets/shaders/shallow-water-webgl2/webgl2-bindings.json';
import sandLightFragment from '../assets/shaders/sand-light-webgl2/fragment.glsl?raw';
import pointerFragment from '../assets/shaders/pointer-water-webgl2/fragment.glsl?raw';
import pointerVertex from '../assets/shaders/pointer-water-webgl2/vertex.glsl?raw';
import pointerBindings from '../assets/shaders/pointer-water-webgl2/webgl2-bindings.json';
import { Beach, type FloatBody } from './beach.ts';
import { FloatPainter, FloatShadowPainter, GroovesPainter, SandPainter } from './beach-paint.ts';
import {
  glQualities,
  shaderResolutions,
  initialGLSettings,
  saveGLSettings,
  type GLSettings,
} from './gl-quality.ts';
import { waveSpacingAt } from './swell.ts';
import { bubblePlume, placeSeabedControl, seabedControl, seabedPosition } from './seabed.ts';

// Each capture carries its fragment source in the display list. Naga emits
// named helpers in dependency order, including helpers for the other entry
// point. Keep only the functions reachable from this stage's main.
function compactFragment(source: string): string {
  const functions = /^(\w+) (\w+)\([^\n]*\) \{\r?\n[\s\S]*?^\}/gm;
  const reachable = new Set(['main']);
  for (const [body, , name] of [...source.matchAll(functions)].reverse()) {
    if (!reachable.has(name!)) continue;
    for (const call of body.matchAll(/\b(\w+)\(/g)) reachable.add(call[1]!);
  }
  return source
    .replace(functions, (body, _type, name: string) => (reachable.has(name) ? body : ''))
    .replace(/\b_group_1_binding_0_fs\b/g, 'userParams')
    .replace(/\b_group_0_binding_2_fs\b/g, 'frameParams')
    .replace(/\r/g, '')
    .replace(/^[ \t]+/gm, '')
    .replace(/ *([(),;{}=*<>+/]) */g, '$1')
    .replace(/\n{2,}/g, '\n');
}
function waterPass(source: string) {
  return { vertex, fragment: compactFragment(source), bindings };
}
const waterEffect = waterPass(fragment);
const sandLightEffect = waterPass(sandLightFragment);
const pointerEffect = {
  vertex: pointerVertex,
  fragment: compactFragment(pointerFragment),
  bindings: pointerBindings,
};
// Includes the shader's 2.5 px maximum refraction and the texture filter footprint.
const pointerSamplingRadius = 3;
const ink = new Color(0xff243c35);
const titleStyle = new TextStyle({ color: ink, fontSize: 32, fontWeight: FontWeight.bold });
const hintStyle = new TextStyle({ color: ink, fontSize: 15 });
const countStyle = new TextStyle({ color: ink, fontSize: 28, fontWeight: FontWeight.bold });
const controlStyle = M.OutlinedButton.styleFrom({
  foregroundColor: ink,
  padding: EdgeInsets.symmetric({ horizontal: 13, vertical: 8 }),
  backgroundColor: new Color(0xfffbf4df),
  side: new BorderSide({ color: 0xff65786a, width: 1 }),
});
const sand = Positioned.fill(
  new RepaintBoundary(new CustomPaint(undefined, { painter: new SandPainter() })),
);

// Split only oversized captures, on device pixel edges. Frame.origin keeps waves
// and lighting in one beach coordinate system across all capture rectangles.
function waterTiles(size: Size, scale: number, padding = 0): Rect[] {
  const tiles: Rect[] = [];
  const extra = 2 + 2 * Math.ceil(padding * scale);
  function split(x: number, y: number, width: number, height: number): void {
    if (
      (width + extra) * (height + extra) <= 4_194_304 &&
      Math.max(width, height) + extra <= 4096
    ) {
      tiles.push({ x: x / scale, y: y / scale, width: width / scale, height: height / scale });
    } else if (width >= height) {
      const half = Math.floor(width / 2);
      split(x, y, half, height);
      split(x + half, y, width - half, height);
    } else {
      const half = Math.floor(height / 2);
      split(x, y, width, half);
      split(x, y + half, width, height - half);
    }
  }
  if (size.width > 0 && size.height > 0)
    split(0, 0, Math.ceil(size.width * scale), Math.ceil(size.height * scale));
  return tiles;
}

// Seabed controls use a local Overlay so their tooltips also pass through the water.
class SubmergedContent extends InheritedWidget {
  constructor(
    readonly content: Widget,
    overlay: Widget,
  ) {
    super(overlay);
  }
  override updateShouldNotify(old: this): boolean {
    return this.content !== old.content;
  }
}

class BeachScene extends StatefulWidget {
  constructor(
    readonly size: Size,
    readonly scale: number,
    readonly waterLevel: number,
    readonly waveSpacing: number,
    readonly sandLight: number,
    readonly gl: GLSettings,
    readonly playing: boolean,
    readonly controls: Widget,
    readonly qualityControl: Widget,
    key: GlobalKey<BeachSceneState>,
  ) {
    super(key);
  }
  override createState(): State<BeachScene> {
    return new BeachSceneState();
  }
}

class BeachSceneState extends SingleTickerProviderStateMixin<BeachScene> {
  private readonly bedEntry = new OverlayEntry({
    builder: (ctx) => ctx.dependOn(SubmergedContent).content,
  });
  private readonly bedOverlay = new Overlay({ initialEntries: [this.bedEntry] });
  private beach!: Beach;
  private ticker!: Ticker;
  private elapsed = 0;
  private tiles: Rect[] = [];
  private shoreInput!: Widget;
  private ringControl!: Widget;
  private lampControl!: Widget;
  private oysterOpen = false;
  private valveOpen = true;
  private oyster!: Widget;
  private valve!: Widget;

  override initState(): void {
    super.initState();
    this.beach = new Beach(this.widget.size);
    this.beach.waterLevel = this.widget.waterLevel;
    this.beach.swell.setSpacing(this.widget.waveSpacing);
    this.tiles = waterTiles(this.widget.size, this.widget.scale);
    this.shoreInput = Positioned.fill(
      new Listener(null, {
        behavior: HitTestBehavior.opaque,
        onPointerDown: (e) => {
          if (e.buttons === 1)
            this.setState(() =>
              this.beach.beginStroke(e.pointer, e.localPosition, e.timeStamp, this.widget.playing),
            );
        },
        onPointerMove: (e) =>
          this.setState(() =>
            this.beach.moveStroke(e.pointer, e.localPosition, e.timeStamp, this.widget.playing),
          ),
        onPointerUp: (e) =>
          this.setState(() => {
            this.beach.moveStroke(e.pointer, e.localPosition, e.timeStamp, this.widget.playing);
            this.beach.endStroke(e.pointer);
          }),
        onPointerCancel: (e) => this.beach.endStroke(e.pointer),
      }),
    );
    this.ringControl = this.floatControl(this.beach.ring);
    this.lampControl = this.floatControl(this.beach.lamp);
    this.oyster = seabedControl('oyster', this.oysterOpen, this.toggleOyster);
    this.valve = seabedControl('valve', this.valveOpen, this.toggleValve);
    this.ticker = this.createTicker((ms) => {
      const dt = (ms - this.elapsed) / 1000;
      this.elapsed = ms;
      this.setState(() => this.beach.advance(dt));
      this.syncTicker();
    });
    this.syncTicker();
  }

  override didUpdateWidget(old: BeachScene): void {
    super.didUpdateWidget(old);
    this.beach.resize(this.widget.size);
    if (
      old.scale !== this.widget.scale ||
      old.size.width !== this.widget.size.width ||
      old.size.height !== this.widget.size.height
    )
      this.tiles = waterTiles(this.widget.size, this.widget.scale);
    this.beach.waterLevel = this.widget.waterLevel;
    if (old.waveSpacing !== this.widget.waveSpacing)
      this.beach.swell.setSpacing(this.widget.waveSpacing);
    this.syncTicker();
  }

  private readonly toggleOyster = () =>
    this.setState(() => {
      this.oysterOpen = !this.oysterOpen;
      this.oyster = seabedControl('oyster', this.oysterOpen, this.toggleOyster);
      this.beach.disturbSeabed(seabedPosition('oyster', this.beach.size));
    });

  private readonly toggleValve = () =>
    this.setState(() => {
      this.valveOpen = !this.valveOpen;
      this.valve = seabedControl('valve', this.valveOpen, this.toggleValve);
      this.beach.disturbSeabed(seabedPosition('valve', this.beach.size));
    });

  resetSand(): void {
    this.setState(() => this.beach.resetSand());
  }

  private syncTicker(): void {
    if (this.widget.playing && (this.beach.waterOn || this.beach.moving)) {
      if (!this.ticker.isActive) {
        this.elapsed = 0;
        this.ticker.start();
      }
    } else if (this.ticker.isActive) this.ticker.stop();
  }

  private floatControl(body: FloatBody): Widget {
    const lamp = body === this.beach.lamp,
      diameter = 2 * body.radius;
    const label = lamp
      ? this.beach.lampOn
        ? 'Turn lantern off'
        : 'Turn lantern on'
      : 'Splash the life ring';
    const button = new M.TextButton({
      id: lamp ? 'beach-lantern' : 'beach-ring',
      tooltip: label,
      semanticsLabel: label,
      style: M.TextButton.styleFrom({
        padding: EdgeInsets.zero,
        shape: new CircleBorder(),
        foregroundColor: ink,
      }),
      child: new SizedBox(
        diameter,
        diameter,
        new CustomPaint(undefined, {
          painter: new FloatPainter(lamp, lamp ? 0.48 : -0.28, lamp && this.beach.lampOn),
        }),
      ),
      onPressed: () =>
        this.setState(() => {
          if (lamp) {
            this.beach.lampOn = !this.beach.lampOn;
            this.lampControl = this.floatControl(body);
          } else this.beach.splashRing();
        }),
    });
    return new GestureDetector(button, {
      excludeFromSemantics: true,
      dragStartBehavior: DragStartBehavior.down,
      onPanStart: (e) => {
        this.beach.grab(body, e.sourceTimeStamp);
        this.syncTicker();
      },
      onPanUpdate: (e) =>
        this.setState(() => this.beach.drag(body, e.delta, this.widget.playing, e.sourceTimeStamp)),
      onPanEnd: (e) => {
        this.beach.release(body, this.widget.playing ? e.velocity.pixelsPerSecond : undefined);
        this.syncTicker();
      },
      onPanCancel: () => this.beach.release(body),
    });
  }

  private floating(body: FloatBody, child: Widget): Widget {
    return new Positioned(child, {
      left: body.x - body.radius,
      top: body.y - body.radius,
      width: 2 * body.radius,
      height: 2 * body.radius,
    });
  }

  override build(): Widget {
    const beach = this.beach;
    const outlet = seabedPosition('valve', beach.size);
    const { quality, resolutionScale } = this.widget.gl;
    const parameters = beach.parameters(this.widget.sandLight, quality);
    const tiledPass = (effect: typeof waterEffect) =>
      this.tiles.map((bounds) =>
        Positioned.fill(
          new BackdropFilter({
            filter: ImageFilter.webGL2Backdrop(effect, {
              bounds,
              parameters,
              resolutionScale,
              time: beach.time,
            }),
            child: new SizedBox(),
          }),
        ),
      );
    const water = beach.waterOn ? tiledPass(waterEffect) : [];
    if (beach.waterOn) {
      for (const patch of beach.pointerWater.patches(beach.shoreOffset)) {
        // Samples on each side share a gradient node. A small input gutter lets
        // the displaced image continue through tile boundaries as well.
        for (const tile of waterTiles(patch.bounds, this.widget.scale, pointerSamplingRadius)) {
          const bounds = {
            x: patch.bounds.x + tile.x,
            y: patch.bounds.y + tile.y,
            width: Math.min(tile.width, patch.bounds.width - tile.x),
            height: Math.min(tile.height, patch.bounds.height - tile.y),
          };
          water.push(
            Positioned.fill(
              new BackdropFilter({
                filter: ImageFilter.webGL2Backdrop(pointerEffect, {
                  bounds,
                  samplingRadius: pointerSamplingRadius,
                  resolutionScale,
                  parameters: patch.parameters,
                  time: beach.time,
                }),
                child: new SizedBox(),
              }),
            ),
          );
        }
      }
    }
    const content = new Stack([
      sand,
      Positioned.fill(
        new RepaintBoundary(new CustomPaint(undefined, { painter: new GroovesPainter(beach) })),
      ),
      beach.waterOn && quality === 'High' && this.widget.sandLight > 0
        ? Positioned.fill(new IgnorePointer(new Stack(tiledPass(sandLightEffect))))
        : new SizedBox(),
      this.shoreInput,
      placeSeabedControl('oyster', beach.size, this.oyster),
      placeSeabedControl('valve', beach.size, this.valve),
      Positioned.fill(
        new IgnorePointer(
          new CustomPaint(undefined, {
            painter: new FloatShadowPainter(
              beach.lamp.x,
              beach.lamp.y,
              beach.ring.x,
              beach.ring.y,
              beach.lampOn,
            ),
          }),
        ),
      ),
      this.valveOpen && beach.wet(outlet.x, outlet.y) ? bubblePlume(outlet, beach) : new SizedBox(),
      this.widget.controls,
    ]);
    return new Stack([
      Positioned.fill(new SubmergedContent(content, this.bedOverlay)),
      Positioned.fill(new IgnorePointer(new Stack(water))),
      this.floating(beach.ring, this.ringControl),
      this.floating(beach.lamp, this.lampControl),
      this.widget.qualityControl,
    ]);
  }

  override dispose(): void {
    this.ticker.dispose();
    this.bedEntry.dispose();
    super.dispose();
  }
}

export class ShallowWaterScreen extends StatefulWidget {
  override createState(): State<ShallowWaterScreen> {
    return new ShallowWaterState();
  }
}

class ShallowWaterState extends State<ShallowWaterScreen> {
  private readonly sceneKey = new GlobalKey<BeachSceneState>('Beach');
  private shells = 0;
  private waterLevel = 0.65;
  private spacingPosition = 0.5;
  private sandLight = 0.55;
  private gl = initialGLSettings();
  private restoreLevel = this.waterLevel;
  private playing: boolean | undefined;

  private sliderControl(
    width: number,
    label: string,
    format: (n: number) => string,
    options: M.SliderOptions,
  ): Widget {
    const slider = new M.Slider({
      ...options,
      semanticFormatterCallback: format,
      activeColor: ink,
      inactiveColor: new Color(0xffb9c7b7),
    });
    return new SizedBox(
      width,
      44,
      new DecoratedBox(
        new Padding(
          EdgeInsets.symmetric({ horizontal: 12 }),
          new Row([
            new Text(label, { style: hintStyle }),
            new Expanded(new MergeSemantics({ child: new Semantics({ label, child: slider }) })),
            new SizedBox(50, undefined, new Text(format(options.value), { style: hintStyle })),
          ]),
        ),
        0xfffbf4df,
        22,
      ),
    );
  }

  private controlBar(availableWidth: number, buttons: Widget): Widget {
    const columns = availableWidth >= 730 ? 3 : availableWidth >= 510 ? 2 : 1;
    const width = Math.min(304, (availableWidth - 8 * (columns - 1)) / columns);
    const percent = (value: number) => Math.round(value * 100) + '%';
    return new Wrap(
      [
        this.sliderControl(width, 'Water level', percent, {
          id: 'beach-water-level',
          value: this.waterLevel,
          onChangeStart: (value) => {
            if (value > 0) this.restoreLevel = value;
          },
          onChanged: (value) =>
            this.setState(() => {
              this.waterLevel = Math.round(value * 100) / 100;
            }),
        }),
        this.sliderControl(width, 'Wave spacing', (value) => waveSpacingAt(value) + ' px', {
          id: 'beach-wave-spacing',
          value: this.spacingPosition,
          onChanged: (value) =>
            this.setState(() => {
              this.spacingPosition = value;
            }),
        }),
        this.sliderControl(width, 'Sand light', percent, {
          id: 'beach-sand-light',
          value: this.sandLight,
          onChanged: (value) =>
            this.setState(() => {
              this.sandLight = Math.round(value * 100) / 100;
            }),
        }),
        buttons,
      ],
      { alignment: 'center', crossAxisAlignment: 'center', spacing: 8, runSpacing: 4 },
    );
  }

  private updateGL(settings: GLSettings): void {
    if (
      settings.quality === this.gl.quality &&
      settings.resolutionScale === this.gl.resolutionScale
    )
      return;
    this.setState(() => {
      this.gl = settings;
    });
    saveGLSettings(settings);
  }

  private glControls(width: number): Widget {
    const qualityAt = (value: number) => glQualities[Math.round(value)]!;
    const quality = this.sliderControl(width, 'GL quality', qualityAt, {
      id: 'beach-gl-quality',
      value: glQualities.indexOf(this.gl.quality),
      max: glQualities.length - 1,
      divisions: glQualities.length - 1,
      onChanged: (value) => this.updateGL({ ...this.gl, quality: qualityAt(value) }),
    });
    const resolution = this.sliderControl(
      width,
      'Shader resolution',
      (value) => Math.round(value * 100) + '%',
      {
        id: 'beach-shader-resolution',
        value: this.gl.resolutionScale,
        min: shaderResolutions[0],
        max: 1,
        divisions: shaderResolutions.length - 1,
        onChanged: (resolutionScale) => this.updateGL({ ...this.gl, resolutionScale }),
      },
    );
    return new Column([quality, resolution], { mainSize: 'min', spacing: 4 });
  }

  override build(context: BuildContext): Widget {
    const media = MediaQuery.of(context);
    const safe = MediaQuery.viewPaddingOf(context);
    const playing = this.playing ?? !(media.disableAnimations || media.reduceMotion);
    const collection = Positioned.fill(
      new Center(
        new Column(
          [
            new IgnorePointer(new Text(`Shells ${this.shells}`, { style: countStyle })),
            new M.OutlinedButton({
              child: new Text('Collect shell'),
              style: controlStyle,
              onPressed: () =>
                this.setState(() => {
                  this.shells++;
                }),
            }),
          ],
          { mainSize: 'min', spacing: 4 },
        ),
      ),
    );
    const buttons = new Wrap(
      [
        new M.OutlinedButton({
          child: new Text(this.waterLevel > 0 ? 'Turn water off' : 'Turn water on'),
          style: controlStyle,
          onPressed: () =>
            this.setState(() => {
              if (this.waterLevel > 0) {
                this.restoreLevel = this.waterLevel;
                this.waterLevel = 0;
              } else this.waterLevel = this.restoreLevel;
            }),
        }),
        new M.OutlinedButton({
          child: new Text(playing ? 'Pause waves' : 'Play waves'),
          style: controlStyle,
          onPressed: () =>
            this.setState(() => {
              this.playing = !playing;
            }),
        }),
        new M.OutlinedButton({
          child: new Text('Reset sand'),
          style: controlStyle,
          onPressed: () => this.sceneKey.currentState?.resetSand(),
        }),
      ],
      { alignment: 'center', spacing: 8, runSpacing: 2 },
    );
    return new M.Scaffold({
      body: new LayoutBuilder(
        (_, { maxWidth: width, maxHeight: height }) =>
          new BeachScene(
            { width, height },
            media.scale,
            this.waterLevel,
            waveSpacingAt(this.spacingPosition),
            this.sandLight,
            this.gl,
            playing,
            Positioned.fill(
              new Stack([
                collection,
                new Positioned(
                  new IgnorePointer(
                    new Column(
                      [
                        new Text('Shallow water', { style: titleStyle }),
                        new Text(
                          'Drag a float to make a wake, or tap the oyster and bubble valve.',
                          {
                            style: hintStyle,
                          },
                        ),
                      ],
                      { mainSize: 'min', crossAlign: 'start', spacing: 3 },
                    ),
                  ),
                  {
                    left: Math.max(safe.left + 12, width * (width >= 650 ? 0.55 : 0.28)),
                    top: Math.max(safe.top + 8, height * (width >= 650 ? 0.16 : 0.32)),
                    right: safe.right + 20,
                  },
                ),
                new Positioned(
                  this.controlBar(Math.max(0, width - safe.left - safe.right - 16), buttons),
                  {
                    bottom: safe.bottom + 12,
                    left: safe.left + 8,
                    right: safe.right + 8,
                  },
                ),
              ]),
            ),
            new Positioned(
              this.glControls(Math.min(288, Math.max(0, width - safe.left - safe.right - 16))),
              { top: safe.top + 8, left: safe.left + 8 },
            ),
            this.sceneKey,
          ),
      ),
    });
  }
}
