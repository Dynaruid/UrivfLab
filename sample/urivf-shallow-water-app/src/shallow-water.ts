// SPDX-License-Identifier: BSD-3-Clause
import type { Ticker } from '@urivf/core/framework/animation/ticker';
import { DragStartBehavior } from '@urivf/core/framework/gestures/recognizer';
import { BorderSide } from '@urivf/core/framework/painting/borders';
import { CircleBorder } from '@urivf/core/framework/painting/circle-border';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { BackdropFilter } from '@urivf/core/framework/widgets/backdrop-filter';
import {
  Center,
  Column,
  DecoratedBox,
  Expanded,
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
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { ScrollConfiguration } from '@urivf/core/framework/widgets/scroll-configuration';
import { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { MergeSemantics, Semantics } from '@urivf/core/framework/widgets/semantics';
import { SingleTickerProviderStateMixin } from '@urivf/core/framework/widgets/ticker-provider';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import type { Canvas } from '@urivf/core/ui/canvas';
import { Color } from '@urivf/core/ui/color';
import type { Size } from '@urivf/core/ui/geometry';
import { ImageFilter, type EffectAsset } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import type { Rect } from '@urivf/core/ui/types';
import { FontWeight } from '@urivf/core/ui/typography';
import * as M from '@urivf/material/widgets';
import pointerAsset from '../assets/shaders/pointer-water-webgl2/effect.json';
import sandLightAsset from '../assets/shaders/sand-light-webgl2/effect.json';
import waterAsset from '../assets/shaders/shallow-water-webgl2/effect.json';
import { Beach, type FloatBody } from './beach.ts';
import { FloatPainter, FloatShadowPainter, GroovesPainter, SandPainter } from './beach-paint.ts';
import {
  glQualities,
  qualityPresets,
  shaderResolutions,
  initialGLSettings,
  saveGLSettings,
  wakeLimits,
  type GLSettings,
} from './gl-quality.ts';
import { renderProfileAvailable, renderProfileURL } from './render-profile.ts';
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
// WebGPU runs the WGSL; WebGL2 renderers the compacted translation.
function compact(asset: unknown): EffectAsset {
  const effect = asset as EffectAsset;
  return Object.freeze({
    ...effect,
    webgl2: { ...effect.webgl2, fragment: compactFragment(effect.webgl2.fragment) },
  });
}
const waterEffect = compact(waterAsset);
const sandLightEffect = compact(sandLightAsset);
const pointerEffect = compact(pointerAsset);
// Includes the shader's 2.5 px maximum refraction and the texture filter footprint.
const pointerSamplingRadius = 3;
const ink = new Color(0xff243c35);
const titleStyle = new TextStyle({ color: ink, fontSize: 32, fontWeight: FontWeight.bold });
const hintStyle = new TextStyle({ color: ink, fontSize: 15 });
const noteStyle = new TextStyle({ color: ink, fontSize: 13 });
const refusedStyle = new TextStyle({ color: new Color(0x80243c35), fontSize: 15 });
const countStyle = new TextStyle({ color: ink, fontSize: 28, fontWeight: FontWeight.bold });
const sectionStyle = new TextStyle({ color: ink, fontSize: 15, fontWeight: FontWeight.bold });
const subsectionStyle = new TextStyle({ color: ink, fontSize: 13, fontWeight: FontWeight.bold });
const controlSurface = 0xfffbf4df;
const controlTrack = new Color(0xffb9c7b7);
const controlStyle = M.OutlinedButton.styleFrom({
  foregroundColor: ink,
  padding: EdgeInsets.symmetric({ horizontal: 13, vertical: 8 }),
  backgroundColor: new Color(controlSurface),
  side: new BorderSide({ color: 0xff65786a, width: 1 }),
});
// The app ships no icon font, so the dropdown draws its own arrow.
class ChevronPainter extends CustomPainter {
  override paint(canvas: Canvas, { width, height }: Size): void {
    const path = new Path();
    path.moveTo(width * 0.3, height * 0.42);
    path.lineTo(width * 0.5, height * 0.62);
    path.lineTo(width * 0.7, height * 0.42);
    canvas.drawPath(
      path,
      new Paint({
        color: ink.toARGB32(),
        style: 'stroke',
        strokeWidth: 2,
        strokeCap: 'round',
        strokeJoin: 'round',
      }),
    );
  }
  override shouldRepaint(): boolean {
    return false;
  }
}
const chevron = new SizedBox(24, 24, new CustomPaint(undefined, { painter: new ChevronPainter() }));
const formatPercent = (value: number) => Math.round(value * 100) + '%';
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
    readonly playArea: Size,
    readonly scale: number,
    readonly waterLevel: number,
    readonly waveSpacing: number,
    readonly sandLight: number,
    readonly gl: GLSettings,
    readonly playing: boolean,
    readonly submergedControls: Widget,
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
    this.beach = new Beach(this.widget.size, this.widget.playArea);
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
            this.beach.endStroke(e.pointer, this.widget.playing);
          }),
        onPointerCancel: (e) => this.beach.endStroke(e.pointer, false),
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
      this.beach.disturbSeabed(seabedPosition('oyster', this.widget.playArea));
    });

  private readonly toggleValve = () =>
    this.setState(() => {
      this.valveOpen = !this.valveOpen;
      this.valve = seabedControl('valve', this.valveOpen, this.toggleValve);
      this.beach.disturbSeabed(seabedPosition('valve', this.widget.playArea));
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
    const playArea = this.widget.playArea;
    const outlet = seabedPosition('valve', playArea);
    const settings = this.widget.gl;
    const parameters = beach.parameters(this.widget.sandLight, settings, this.widget.playing);
    const tiledPass = (effect: typeof waterEffect, resolutionScale: number) =>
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
    const water = beach.waterOn ? tiledPass(waterEffect, settings.surfaceResolution) : [];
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
                  resolutionScale: settings.touchRippleResolution,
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
      beach.waterOn && settings.refractedSandLight && this.widget.sandLight > 0
        ? Positioned.fill(
            new IgnorePointer(new Stack(tiledPass(sandLightEffect, settings.sandLightResolution))),
          )
        : new SizedBox(),
      this.shoreInput,
      placeSeabedControl('oyster', playArea, this.oyster),
      placeSeabedControl('valve', playArea, this.valve),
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
      this.widget.submergedControls,
    ]);
    return new Stack([
      Positioned.fill(new SubmergedContent(content, this.bedOverlay)),
      Positioned.fill(new IgnorePointer(new Stack(water))),
      this.floating(beach.ring, this.ringControl),
      this.floating(beach.lamp, this.lampControl),
    ]);
  }

  override dispose(): void {
    this.ticker.dispose();
    this.bedEntry.dispose();
    super.dispose();
  }
}

export class ShallowWaterScreen extends StatefulWidget {
  constructor(
    /** Render profiles the build supplies, the app default first. */
    readonly renderProfiles: readonly string[] = [],
    /** The profile the page URL named. Absent when the app default applied. */
    readonly renderProfile?: string,
  ) {
    super();
  }
  override createState(): State<ShallowWaterScreen> {
    return new ShallowWaterState();
  }
}

class ShallowWaterState extends State<ShallowWaterScreen> {
  private readonly sceneKey = new GlobalKey<BeachSceneState>('Beach');
  private readonly settingsScroll = new ScrollController({ keepScrollOffset: false });
  private shells = 0;
  private waterLevel = 0.65;
  private spacingPosition = 0.5;
  private sandLight = 0.55;
  private gl = initialGLSettings();
  private restoreLevel = this.waterLevel;
  private playing: boolean | undefined;

  private sliderControl(
    label: string,
    format: (n: number) => string,
    options: M.SliderOptions,
  ): Widget {
    const slider = new MergeSemantics({
      child: new Semantics({
        label,
        child: new M.Slider({
          ...options,
          semanticFormatterCallback: format,
          activeColor: ink,
          inactiveColor: controlTrack,
        }),
      }),
    });
    const name = new Text(label, { style: hintStyle });
    const value = new Text(format(options.value), { style: hintStyle });
    return new Column([new Row([new Expanded(name), value]), slider], {
      mainSize: 'min',
      crossAlign: 'stretch',
    });
  }

  private waterControls(): Widget[] {
    return [
      this.sliderControl('Water level', formatPercent, {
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
      this.sliderControl('Wave spacing', (value) => waveSpacingAt(value) + ' px', {
        id: 'beach-wave-spacing',
        value: this.spacingPosition,
        onChanged: (value) =>
          this.setState(() => {
            this.spacingPosition = value;
          }),
      }),
    ];
  }

  private updateGL(changes: Partial<GLSettings>): void {
    const keys = Object.keys(changes) as (keyof GLSettings)[];
    if (keys.every((key) => changes[key] === this.gl[key])) return;
    this.setState(() => {
      this.gl = { ...this.gl, ...changes };
    });
    saveGLSettings(this.gl);
  }

  private effectToggle(
    label: string,
    key: 'detailedFoam' | 'detailedReflections' | 'refractedSandLight',
  ): Widget {
    return new M.CheckboxListTile({
      id: `beach-${key}`,
      title: new Text(label, { style: hintStyle }),
      value: this.gl[key],
      onChanged: (value) => this.updateGL({ [key]: value === true }),
      activeColor: ink,
      checkColor: new Color(controlSurface),
      side: new BorderSide({ color: ink.toARGB32(), width: 1.5 }),
      contentPadding: EdgeInsets.zero,
      minTileHeight: 48,
    });
  }

  private resolutionControl(
    label: string,
    key: 'surfaceResolution' | 'sandLightResolution' | 'touchRippleResolution',
    enabled = true,
  ): Widget {
    const resolutionAt = (value: number) => shaderResolutions[Math.round(value)]!;
    return this.sliderControl(label, (value) => formatPercent(resolutionAt(value)), {
      id: `beach-${key}`,
      value: shaderResolutions.indexOf(this.gl[key]),
      max: shaderResolutions.length - 1,
      divisions: shaderResolutions.length - 1,
      onChanged: enabled ? (value) => this.updateGL({ [key]: resolutionAt(value) }) : null,
    });
  }

  private renderingControls(): Widget[] {
    const presets = new Wrap(
      glQualities.map(
        (level) =>
          new M.OutlinedButton({
            id: `beach-preset-${level.toLowerCase()}`,
            child: new Text(level),
            semanticsLabel: `${level} quality preset`,
            style: controlStyle,
            onPressed: () => this.updateGL(qualityPresets[level]),
          }),
      ),
      { spacing: 6, runSpacing: 4 },
    );
    const wakeLimitAt = (value: number) => wakeLimits[Math.round(value)]!;
    return [
      this.settingsSection('Presets', [presets], subsectionStyle),
      this.settingsSection(
        'Effects',
        [
          this.effectToggle('Detailed foam', 'detailedFoam'),
          this.effectToggle('Ripple reflections', 'detailedReflections'),
          this.sliderControl('Rendered wakes', (value) => String(wakeLimitAt(value)), {
            id: 'beach-wake-limit',
            value: wakeLimits.indexOf(this.gl.wakeLimit),
            max: wakeLimits.length - 1,
            divisions: wakeLimits.length - 1,
            onChanged: (value) => this.updateGL({ wakeLimit: wakeLimitAt(value) }),
          }),
          this.effectToggle('Refracted sand light', 'refractedSandLight'),
          this.sliderControl('Sand light intensity', formatPercent, {
            id: 'beach-sand-light',
            value: this.sandLight,
            onChanged: (value) =>
              this.setState(() => {
                this.sandLight = Math.round(value * 100) / 100;
              }),
          }),
        ],
        subsectionStyle,
      ),
      this.settingsSection(
        'Resolution',
        [
          this.resolutionControl('Water surface resolution', 'surfaceResolution'),
          this.resolutionControl(
            'Sand light resolution',
            'sandLightResolution',
            this.gl.refractedSandLight,
          ),
          this.resolutionControl('Touch ripple resolution', 'touchRippleResolution'),
        ],
        subsectionStyle,
      ),
    ];
  }

  // The page opens again with the chosen profile. Saved rendering settings survive that, and
  // the water, sand and floats start over.
  private rendererControls(): Widget[] {
    const profiles = this.widget.renderProfiles;
    const active = this.widget.renderProfile ?? profiles[0]!;
    const items = profiles.map((profile, index) => {
      const available = renderProfileAvailable(profile);
      const note = available ? (index === 0 ? ' (default)' : '') : ' (no WebGPU)';
      return new M.DropdownMenuItem<string>({
        value: profile,
        enabled: available,
        child: new Text(profile + note, { style: available ? hintStyle : refusedStyle }),
      });
    });
    return [
      new Semantics({
        label: 'Renderer',
        child: new M.DropdownButton<string>({
          items,
          value: active,
          isExpanded: true,
          style: hintStyle,
          dropdownColor: new Color(controlSurface),
          icon: chevron,
          underline: new DecoratedBox(new SizedBox(undefined, 1), ink.toARGB32()),
          onChanged: (profile) => {
            if (profile !== null && profile !== active)
              location.assign(renderProfileURL(profile === profiles[0] ? null : profile));
          },
        }),
      }),
      new Text('Choosing another reloads the app.', { style: noteStyle }),
    ];
  }

  private settingsSection(label: string, controls: Widget[], style = sectionStyle): Widget {
    return new Column(
      [new Semantics({ header: true, child: new Text(label, { style }) }), ...controls],
      { mainSize: 'min', crossAlign: 'stretch', spacing: 6 },
    );
  }

  private settingsContent(context: BuildContext, width: number, buttons: Widget): Widget {
    const padding = EdgeInsets.all(8);
    const stack = (sections: Widget[]) =>
      new Column(sections, { mainSize: 'min', crossAlign: 'stretch', spacing: 20 });
    const water = this.settingsSection('Water', this.waterControls());
    const rendering = this.settingsSection('Rendering', this.renderingControls());
    // A build with one render profile has nothing to choose.
    const last = [
      this.settingsSection('Actions', [buttons]),
      ...(this.widget.renderProfiles.length > 1
        ? [this.settingsSection('Renderer', this.rendererControls())]
        : []),
    ];
    const content =
      width - padding.horizontal >= 744
        ? new Row(
            [water, rendering, stack(last)].map((column) => new Expanded(column)),
            { crossAlign: 'start', spacing: 24 },
          )
        : stack([water, rendering, ...last]);
    return new M.Scrollbar({
      controller: this.settingsScroll,
      thumbVisibility: true,
      child: new SingleBoxScrollView({
        controller: this.settingsScroll,
        scrollBehavior: ScrollConfiguration.of(context).copyWith({ scrollbars: false }),
        padding,
        child: content,
      }),
    });
  }

  override build(context: BuildContext): Widget {
    const media = MediaQuery.of(context);
    const safe = MediaQuery.viewPaddingOf(context);
    const playing = this.playing ?? !(media.disableAnimations || media.reduceMotion);
    const collection = new Center(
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
      { spacing: 8, runSpacing: 4 },
    );
    return new M.Scaffold({
      body: new LayoutBuilder((layoutContext, { maxWidth: width, maxHeight: height }) => {
        const availableWidth = Math.max(0, width - safe.horizontal);
        const sideMargin = Math.min(40, availableWidth * 0.075);
        const settingsWidth = Math.min(1120, availableWidth - sideMargin * 2);
        const settingsBottom = safe.bottom + 16;
        const settingsHeight = Math.min(300, Math.max(0, height - safe.vertical - 16) * 0.4);
        const playArea = { width, height: Math.max(0, height - settingsBottom - settingsHeight) };
        return new BeachScene(
          { width, height },
          playArea,
          media.scale,
          this.waterLevel,
          waveSpacingAt(this.spacingPosition),
          this.sandLight,
          this.gl,
          playing,
          Positioned.fill(
            new Stack([
              Positioned.fill(collection, { bottom: height - playArea.height }),
              new Positioned(
                new IgnorePointer(
                  new Column(
                    [
                      new Text('Shallow water', { style: titleStyle }),
                      new Text('Drag a float to make a wake, or tap the oyster and bubble valve.', {
                        style: hintStyle,
                      }),
                    ],
                    { mainSize: 'min', crossAlign: 'start', spacing: 3 },
                  ),
                ),
                {
                  left: Math.max(safe.left + 16, width >= 650 ? width * 0.55 : 0),
                  top: safe.top + 12,
                  right: safe.right + 16,
                },
              ),
              new Positioned(this.settingsContent(layoutContext, settingsWidth, buttons), {
                left: safe.left + (availableWidth - settingsWidth) / 2,
                bottom: settingsBottom,
                width: settingsWidth,
                height: settingsHeight,
              }),
            ]),
          ),
          this.sceneKey,
        );
      }),
    });
  }

  override dispose(): void {
    this.settingsScroll.dispose();
    super.dispose();
  }
}
