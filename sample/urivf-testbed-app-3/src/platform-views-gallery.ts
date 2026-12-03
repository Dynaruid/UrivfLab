// SPDX-License-Identifier: BSD-3-Clause
// Scene layout adapted from DorotiTestbedApp. See LICENSE.flutter.
import { ValueKey } from '@urivf/core/foundation/key';
import { Axis } from '@urivf/core/framework/painting/basic-types';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { RenderBox } from '@urivf/core/framework/rendering/object';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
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
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import {
  State,
  StatefulWidget,
  type BuildContext,
  type Widget,
} from '@urivf/core/framework/widgets/framework';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { Scrollable } from '@urivf/core/framework/widgets/scrollable';
import { GestureDetector } from '@urivf/core/framework/widgets/gesture-detector';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import { PlatformEffect } from '@urivf/core/framework/widgets/platform-effect';
import { PlatformView } from '@urivf/core/framework/widgets/platform-view';
import { IgnorePointer } from '@urivf/core/framework/widgets/pointer-blocking';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { ScrollConfiguration } from '@urivf/core/framework/widgets/scroll-configuration';
import { ClampingScrollPhysics } from '@urivf/core/framework/widgets/scroll-physics';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import { Color } from '@urivf/core/ui/color';
import type { Canvas } from '@urivf/core/ui/canvas';
import type { Size } from '@urivf/core/ui/geometry';
import { Paint } from '@urivf/core/ui/paint';
import * as M from '@urivf/material/widgets';
import { blurStrengthSlider, buttonType, editorType, nativeEditorDemos } from './platform-views.ts';

const scenarios = [
  'Host controls',
  'Partial cover',
  'Full cover',
  'Restore controls',
  'Foreground behind controls',
  'Interleaved layers',
  'Translucent cover',
  'Pointer pass-through',
  'Reverse order',
  'Move editor',
] as const;
type Scenario = (typeof scenarios)[number];

const stageWidth = 440;
const stageHeight = 240;
const editorText =
  'Edit text in the host control.\nTry selecting text under the overlay.\n한글을 입력하거나 선택할 수 있습니다.';

class CheckerboardPainter extends CustomPainter {
  constructor(
    private readonly base: number,
    private readonly alternate: number,
  ) {
    super();
  }

  override paint(canvas: Canvas, size: Size): void {
    const tile = 20;
    const alternate = new Paint({ color: this.alternate });
    canvas.drawRect(
      { x: 0, y: 0, width: size.width, height: size.height },
      new Paint({ color: this.base }),
    );
    for (let y = 0; y < size.height; y += tile)
      for (let x = ((y / tile) % 2) * tile; x < size.width; x += tile * 2)
        canvas.drawRect({ x, y, width: tile, height: tile }, alternate);
  }

  override shouldRepaint(old: CheckerboardPainter): boolean {
    return this.base !== old.base || this.alternate !== old.alternate;
  }
}

export class PlatformViewsGallery extends StatefulWidget {
  constructor(
    readonly nativeHost: keyof typeof nativeEditorDemos | undefined,
    readonly galleryActions: readonly Widget[],
  ) {
    super();
  }

  override createState(): State<PlatformViewsGallery> {
    return new PlatformViewsGalleryState();
  }
}

class PlatformViewsGalleryState extends State<PlatformViewsGallery> {
  private stage = scenarios.indexOf('Interleaved layers');
  private blur = true;
  private blurStrength = 0.625;
  private readonly stageKey = new GlobalKey();
  private controlsMounted = true;
  private foregroundTaps = 0;
  private hostTaps = 0;
  private keyboardInset = 0;
  private readonly fallbackEditor = new TextEditingController(editorText);

  private readonly countHostTap = () =>
    this.setState(() => {
      this.hostTaps++;
    });
  private readonly onHostEvent = (event: unknown) => {
    if (!event || typeof event !== 'object' || !('kind' in event)) return;
    if (event.kind === 'click') this.countHostTap();
    if (
      event.kind === 'keyboard' &&
      'bottom' in event &&
      typeof event.bottom === 'number' &&
      Number.isFinite(event.bottom)
    ) {
      const bottom = Math.max(0, event.bottom);
      if (this.widget.nativeHost === 'iOS' && bottom > 0 && this.keyboardInset === 0) {
        const stage = this.stageKey.currentContext;
        const box = stage?.findRenderObject();
        const gallery = this.context.findRenderObject();
        const position = stage && Scrollable.maybeOf(stage, { axis: Axis.vertical })?.position;
        if (
          box instanceof RenderBox &&
          gallery instanceof RenderBox &&
          position?.hasContentDimensions
        ) {
          // Scroll only the hidden part of the stage into the remaining gallery.
          // The editor is nested in a separate horizontal scroll view.
          const top = box.localToGlobal({ x: 0, y: 0 }, { ancestor: gallery }).y;
          const shift = Math.min(
            top,
            top + box.size.height - Math.max(0, gallery.size.height - bottom),
          );
          if (shift > 0)
            position.jumpTo(Math.min(position.maxScrollExtent, position.pixels + shift));
        }
      }
      if (this.keyboardInset !== bottom)
        this.setState(() => {
          this.keyboardInset = bottom;
        });
    }
  };

  private readonly toggleControls = () =>
    this.setState(() => {
      this.controlsMounted = !this.controlsMounted;
      this.hostTaps = 0;
      this.keyboardInset = 0;
      this.fallbackEditor.text = editorText;
    });

  private openModal(context: BuildContext): void {
    void M.showDialog(context, {
      barrierDismissible: false,
      builder: (dialogContext) =>
        new M.AlertDialog({
          title: new Text('Platform view modal'),
          content: new M.TextField({
            id: 'platform-gallery-modal-input',
            decoration: new M.InputDecoration({ labelText: 'Modal input' }),
          }),
          actions: [
            new M.TextButton({
              child: new Text('Close modal'),
              onPressed: () => Navigator.of(dialogContext).pop(),
            }),
          ],
        }),
    });
  }

  private scene(context: BuildContext, scenario: Scenario): Widget {
    const scheme = M.Theme.of(context).colorScheme;
    const native = this.widget.nativeHost;
    const hostButton = new M.FilledButton({
      onPressed: this.countHostTap,
      child: new Text('Host button'),
    });
    const button = new Positioned(
      native && native !== 'windows'
        ? hostButton
        : new PlatformView({
            viewType: native === 'windows' ? 'urivf.win32.button' : buttonType,
            creationParams: 'Host button',
            onEvent: this.onHostEvent,
            fallbackBuilder: () => hostButton,
          }),
      { key: new ValueKey('gallery-host-button'), left: 20, top: 20, width: 220, height: 100 },
    );
    const editor = new Positioned(
      new PlatformView({
        viewType: native ? nativeEditorDemos[native].type : editorType,
        creationParams: native === 'windows' ? editorText.replaceAll('\n', '\r\n') : editorText,
        onEvent: this.onHostEvent,
        fallbackBuilder: (_context, reason) =>
          new M.TextField({
            id: 'platform-gallery-editor-fallback',
            controller: this.fallbackEditor,
            maxLines: 3,
            decoration: new M.InputDecoration({ labelText: reason ?? 'Preparing host editor' }),
          }),
      }),
      {
        key: new ValueKey('gallery-host-editor'),
        left: scenario === 'Move editor' ? 210 : 180,
        top: 80,
        width: 220,
        height: 100,
      },
    );
    const full = scenario === 'Full cover';
    const opaque = full || scenario === 'Partial cover';
    const effect = new Semantics({
      identifier: 'platform-gallery-effect',
      label: 'Platform effect overlay',
      container: true,
      child: new PlatformEffect({
        style: {
          strength: !opaque && this.blur ? this.blurStrength : 0,
          tint: opaque ? 0xffff5500 : 0x38ff5500,
        },
      }),
    });
    const foreground = new Positioned(
      scenario === 'Pointer pass-through'
        ? new IgnorePointer(effect)
        : new GestureDetector(effect, {
            behavior: HitTestBehavior.opaque,
            onTap: () =>
              this.setState(() => {
                this.foregroundTaps++;
              }),
          }),
      {
        key: new ValueKey('gallery-foreground'),
        left: full ? 0 : 230,
        top: full ? 0 : 100,
        width: full ? stageWidth : 100,
        height: full ? stageHeight : 120,
      },
    );
    const middle = new Positioned(new ColoredBox({ color: 0xff00aa55 }), {
      key: new ValueKey('gallery-middle-layer'),
      left: 120,
      top: 60,
      width: 240,
      height: 80,
    });
    const behind = scenario === 'Foreground behind controls' || scenario === 'Reverse order';
    const covered = scenario !== 'Host controls' && scenario !== 'Restore controls';
    const reverseControls = scenario === 'Reverse order' && (!native || native === 'windows');
    const layers = [
      ...(behind ? [foreground] : []),
      ...(this.controlsMounted && !reverseControls ? [button] : []),
      ...(scenario === 'Interleaved layers' ? [middle] : []),
      ...(this.controlsMounted ? [editor] : []),
      ...(this.controlsMounted && reverseControls ? [button] : []),
      ...(covered && !behind ? [foreground] : []),
    ];
    return new SingleBoxScrollView({
      key: this.stageKey,
      scrollDirection: Axis.horizontal,
      scrollBehavior: ScrollConfiguration.of(context).copyWith({ overscroll: false }),
      physics: new ClampingScrollPhysics(),
      child: new SizedBox(
        stageWidth,
        stageHeight,
        new ClipRect(
          new Stack([
            Positioned.fill(
              new RepaintBoundary(
                new CustomPaint(undefined, {
                  painter: new CheckerboardPainter(scheme.surface, scheme.primary),
                }),
              ),
              { key: new ValueKey('gallery-checkerboard') },
            ),
            ...layers,
            ...(this.controlsMounted && !native
              ? [
                  new Positioned(
                    new IgnorePointer(
                      new M.CircularProgressIndicator({
                        strokeWidth: 3,
                        color: new Color(0xff0099ff),
                      }),
                    ),
                    {
                      key: new ValueKey('gallery-spinner'),
                      left: 50,
                      top: 50,
                      width: 32,
                      height: 32,
                    },
                  ),
                ]
              : []),
          ]),
        ),
      ),
    });
  }

  override build(context: BuildContext): Widget {
    const scenario = scenarios[this.stage]!;
    const keyboard = Math.max(0, this.keyboardInset - MediaQuery.viewInsetsOf(context).bottom);
    const ios = this.widget.nativeHost === 'iOS';
    return new Padding(
      EdgeInsets.only({ bottom: ios ? 0 : keyboard }),
      new SingleBoxScrollView({
        scrollBehavior: ScrollConfiguration.of(context).copyWith({ overscroll: false }),
        physics: new ClampingScrollPhysics(),
        // UIKit already covers the app with its keyboard. Reserve scrolling room
        // below the content without clipping the first responder out of the scene.
        padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + (ios ? keyboard : 0)),
        child: new Column(
          [
            new Text('Platform views', { style: M.Theme.of(context).textTheme.titleLarge! }),
            new Text(
              this.widget.nativeHost &&
                this.widget.nativeHost !== 'windows' &&
                this.widget.nativeHost !== 'iOS'
                ? 'Compare the checkerboard with blur on and off. Native controls use tint.'
                : 'Compare the checkerboard and controls with blur on and off.',
            ),
            new Semantics({
              liveRegion: true,
              child: new Text(
                `${scenario} · Foreground taps: ${this.foregroundTaps} · Host clicks: ${this.hostTaps}`,
              ),
            }),
            new Wrap(
              [
                new M.TextButton({
                  child: new Text('Next overlap case'),
                  onPressed: () =>
                    this.setState(() => {
                      this.stage = (this.stage + 1) % scenarios.length;
                    }),
                }),
                new M.TextButton({
                  child: new Text(this.blur ? 'Disable backdrop blur' : 'Enable backdrop blur'),
                  onPressed: () =>
                    this.setState(() => {
                      this.blur = !this.blur;
                    }),
                }),
                new M.TextButton({
                  child: new Text(this.controlsMounted ? 'Dispose controls' : 'Create controls'),
                  onPressed: this.toggleControls,
                }),
                new M.TextButton({
                  child: new Text('Open modal'),
                  onPressed: () => this.openModal(context),
                }),
              ],
              { spacing: 8 },
            ),
            this.scene(context, scenario),
            blurStrengthSlider(this.blur ? this.blurStrength : 0, (value) =>
              this.setState(() => {
                this.blur = value > 0;
                if (this.blur) this.blurStrength = value;
              }),
            ),

            new ClipRect(
              new RepaintBoundary(
                new M.TextField({
                  id: 'platform-gallery-focus',
                  decoration: new M.InputDecoration({
                    labelText: 'Urivf IME / native focus return',
                    border: new M.OutlineInputBorder(),
                  }),
                }),
              ),
            ),
            new ClipRect(new Wrap(this.widget.galleryActions, { spacing: 8 })),
            new SizedBox(
              undefined,
              400,
              new ColoredBox({ color: M.Theme.of(context).colorScheme.surfaceContainerHighest }),
            ),
          ],
          { crossAlign: 'stretch', mainSize: 'min', spacing: 12 },
        ),
      }),
    );
  }

  override dispose(): void {
    this.fallbackEditor.dispose();
    super.dispose();
  }
}
