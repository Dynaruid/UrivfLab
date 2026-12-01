// SPDX-License-Identifier: BSD-3-Clause
// Toolbar and floating panel adapted from DorotiTestbedApp. See LICENSE.flutter.
import { ValueKey } from '@urivf/core/foundation/key';
import { ValueNotifier } from '@urivf/core/foundation/notifier';
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { Border } from '@urivf/core/framework/painting/box-border';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import {
  Align,
  Center,
  ClipRect,
  Column,
  DecoratedBox,
  Expanded,
  Padding,
  Positioned,
  Row,
  SizedBox,
  Stack,
  Text,
  Transform,
} from '@urivf/core/framework/widgets/basic';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import {
  State,
  StatefulWidget,
  type BuildContext,
  type Widget,
} from '@urivf/core/framework/widgets/framework';
import { GestureDetector } from '@urivf/core/framework/widgets/gesture-detector';
import { Icon } from '@urivf/core/framework/widgets/icon';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { ListenableBuilder } from '@urivf/core/framework/widgets/listenable-builder';
import { Listener } from '@urivf/core/framework/widgets/listener';
import { MouseRegion } from '@urivf/core/framework/widgets/mouse-region';
import { PlatformEffect } from '@urivf/core/framework/widgets/platform-effect';
import { PlatformView } from '@urivf/core/framework/widgets/platform-view';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import type { PlatformViewController } from '@urivf/core/hosting/platform-views';
import { SystemMouseCursors } from '@urivf/core/services/mouse-cursor';
import type { Canvas } from '@urivf/core/ui/canvas';
import { Color } from '@urivf/core/ui/color';
import { Offset } from '@urivf/core/ui/offset';
import { Paint } from '@urivf/core/ui/paint';
import type { Size } from '@urivf/core/ui/geometry';
import * as M from '@urivf/material/widgets';
import { WindowsWebView, type WindowsWebViewController } from '@urivf/sdk/windows-webview';
import { webAddress, webViewType } from './webview-platform.ts';

const homeAsset = 'help/index.html';
const detailsAsset = 'help/details.html';
const tintColors = [
  { label: 'White', rgb: 0xffffff },
  { label: 'Dark', rgb: 0x211f26 },
  { label: 'Blue', rgb: 0x3c82f6 },
] as const;

class NativePanelPainter extends CustomPainter {
  constructor(
    private readonly color: number,
    private readonly outline: number,
  ) {
    super();
  }

  override paint(canvas: Canvas, { width, height }: Size): void {
    const line = new Paint({ color: this.outline, style: 'stroke', strokeWidth: 1 });
    canvas.drawRect({ x: 0.5, y: 0.5, width: width - 1, height: height - 1 }, line);
    canvas.drawLine({ x: 0, y: 48 }, { x: width, y: 48 }, line);
    const paint = new Paint({ color: this.color, strokeWidth: 2 });
    for (const y of [18, 24, 30]) canvas.drawLine({ x: 14, y }, { x: 34, y }, paint);
  }

  override shouldRepaint(old: NativePanelPainter): boolean {
    return old.color !== this.color || old.outline !== this.outline;
  }
}

export class WebViewGallery extends StatefulWidget {
  constructor(
    readonly supportsNative: boolean,
    readonly allowRemote: boolean,
  ) {
    super();
  }

  override createState(): State<WebViewGallery> {
    return new WebViewGalleryState();
  }
}

class WebViewGalleryState extends State<WebViewGallery> {
  private native = false;
  private readonly address = new TextEditingController();
  private history: (string | null)[] = [null];
  private index = 0;
  private revision = 0;
  private frame: PlatformViewController | undefined;
  private nativeView: WindowsWebViewController | undefined;
  private nativeLocation = homeAsset;
  private ready = false;
  private status = 'Loading local page';
  private result = '';
  private panelVisible = true;
  private settingsVisible = false;
  private strength = 0.625;
  private opacity = 0.2;
  private tint = 0;
  private followTheme = true;
  private readonly panelOffset = new ValueNotifier(new Offset(24, 24));
  private dragOrigin: { pointer: Offset; panel: Offset } | null = null;

  private get htmlPage(): string | null {
    return this.history[this.index]!;
  }

  private loadHtml(url: string | null): void {
    this.address.text = url ?? '';
    this.frame = undefined;
    this.ready = false;
    this.status = url === null ? 'Loading local page' : 'Requesting external page';
    this.result = '';
    this.revision++;
  }

  private navigate(url: string | null): void {
    this.setState(() => {
      if (url !== this.htmlPage) {
        this.history = [...this.history.slice(0, this.index + 1), url];
        this.index++;
      }
      this.loadHtml(url);
    });
  }

  private moveHistory(index: number): void {
    this.setState(() => {
      this.index = index;
      this.loadHtml(this.htmlPage);
    });
  }

  private readonly submit = () => {
    const value = this.address.text.trim();
    try {
      this.navigate(value ? webAddress(value) : null);
    } catch {
      this.setState(() => {
        this.status = 'Enter an HTTP or HTTPS address.';
      });
    }
  };

  private readonly switchHost = () =>
    this.setState(() => {
      this.native = !this.native;
      this.nativeView = undefined;
      this.nativeLocation = homeAsset;
      this.loadHtml(this.htmlPage);
      if (this.native) this.status = 'Opening WebView2';
    });

  private readonly togglePanel = () =>
    this.setState(() => {
      this.panelVisible = !this.panelVisible;
      this.dragOrigin = null;
    });

  private toolbar(): Widget {
    const tool = (label: string, icon: typeof M.Icons.arrow_back, onPressed: (() => void) | null) =>
      new M.IconButton({
        tooltip: label,
        icon: new Icon(icon, { semanticLabel: label }),
        onPressed,
      });
    const native = this.nativeView;
    const commands = this.native
      ? [
          tool('Back', M.Icons.arrow_back, native ? () => native.goBack() : null),
          tool('Forward', M.Icons.arrow_forward, native ? () => native.goForward() : null),
          tool('Reload', M.Icons.refresh, native ? () => native.load(this.nativeLocation) : null),
          tool('Local sample', M.Icons.home, native ? () => native.load(homeAsset) : null),
        ]
      : [
          tool(
            'Back',
            M.Icons.arrow_back,
            this.index > 0 ? () => this.moveHistory(this.index - 1) : null,
          ),
          tool(
            'Forward',
            M.Icons.arrow_forward,
            this.index < this.history.length - 1 ? () => this.moveHistory(this.index + 1) : null,
          ),
          tool('Reload', M.Icons.refresh, () => this.navigate(this.htmlPage)),
          tool('Local sample', M.Icons.home, () => this.navigate(null)),
        ];

    const address = [
      new Expanded(
        new M.TextField({
          id: 'gallery-webview-address',
          controller: this.address,
          textInputAction: 'go',
          onSubmitted: this.submit,
          decoration: new M.InputDecoration({
            labelText: 'Address',
            hintText: 'https://example.com',
            prefixIcon: new Icon(M.Icons.language),
            border: new M.OutlineInputBorder(),
          }),
        }),
      ),
      new SizedBox(8),
      new M.FilledButton({ child: new Text('Go'), onPressed: this.submit }),
    ];
    const status = new Semantics({
      identifier: 'gallery-webview-status',
      liveRegion: true,
      child: new Text(this.status, { maxLines: 2, overflow: 'ellipsis' }),
    });
    const actions = [
      ...(!this.native
        ? [
            new M.TextButton({
              child: new Text('Read title with JS'),
              onPressed:
                this.ready && this.htmlPage === null
                  ? () => this.frame?.update('read-title')
                  : null,
            }),
          ]
        : [
            new M.TextButton({
              child: new Text('Open bundled details'),
              onPressed: native ? () => native.load(detailsAsset) : null,
            }),
          ]),
      M.TextButton.icon({
        icon: new Icon(M.Icons.blur_on, { size: 18 }),
        label: new Text(this.panelVisible ? 'Hide panel' : 'Show panel'),
        onPressed: this.togglePanel,
      }),
      ...(this.widget.supportsNative
        ? [
            new M.TextButton({
              child: new Text(this.native ? 'Use HTML WebView' : 'Use WebView2'),
              onPressed: this.switchHost,
            }),
          ]
        : []),
    ];
    return new Padding(
      EdgeInsets.all(12),
      new LayoutBuilder((_context, limits) => {
        const narrow = limits.maxWidth < 520;
        const addressVisible = !this.native && this.widget.allowRemote;
        const navigation = !addressVisible
          ? new Wrap(commands)
          : narrow
            ? new Column([new Wrap(commands), new Row(address)], {
                crossAlign: 'start',
                spacing: 4,
              })
            : new Row([...commands, ...address]);
        return new Column(
          [
            navigation,
            narrow
              ? new Column([status, new Wrap(actions)], { crossAlign: 'start' })
              : new Row([new Expanded(status), ...actions]),
            ...(this.result
              ? [
                  new Semantics({
                    liveRegion: true,
                    child: new Text(`JavaScript result: ${this.result}`),
                  }),
                ]
              : []),
          ],
          { crossAlign: 'stretch', mainSize: 'min', spacing: 4 },
        );
      }),
    );
  }

  private settings(context: BuildContext): Widget {
    const slider = (label: string, value: number, onChanged: (value: number) => void) =>
      new SizedBox(
        220,
        undefined,
        new Row([new Text(label), new Expanded(new M.Slider({ value, onChanged }))]),
      );
    const settingsLabel = this.native ? 'tint settings' : 'blur settings';
    const tint = tintColors[this.tint]!;
    const followTheme = M.TextButton.icon({
      icon: new Icon(this.followTheme ? M.Icons.check : M.Icons.palette_outlined),
      label: new Text(this.followTheme ? 'Follow theme: ON' : 'Follow theme: OFF'),
      onPressed: () =>
        this.setState(() => {
          this.followTheme = !this.followTheme;
        }),
    });
    return new Padding(
      EdgeInsets.symmetric({ horizontal: 12 }),
      new Wrap(
        [
          new M.TextButton({
            child: new Text(
              this.settingsVisible
                ? `Close ${settingsLabel}`
                : this.native
                  ? 'Tint settings'
                  : 'Blur settings',
            ),
            onPressed: () =>
              this.setState(() => {
                this.settingsVisible = !this.settingsVisible;
              }),
          }),
          ...(this.settingsVisible
            ? [
                ...(!this.native
                  ? [
                      slider(`Blur ${(this.strength * 16).toFixed(1)} px`, this.strength, (value) =>
                        this.setState(() => {
                          this.strength = value;
                        }),
                      ),
                    ]
                  : []),
                slider(`Tint ${Math.round(this.opacity * 100)}%`, this.opacity, (value) =>
                  this.setState(() => {
                    this.opacity = value;
                  }),
                ),
                new M.TextButton({
                  child: new Text(
                    'Tint color: ' +
                      (this.followTheme
                        ? M.Theme.of(context).brightness === 'dark'
                          ? 'Dark'
                          : 'White'
                        : tint.label),
                  ),
                  onPressed: () =>
                    this.setState(() => {
                      const current = this.followTheme
                        ? M.Theme.of(context).brightness === 'dark'
                          ? 1
                          : 0
                        : this.tint;
                      this.followTheme = false;
                      this.tint = (current + 1) % tintColors.length;
                    }),
                }),
                followTheme,
              ]
            : []),
        ],
        { spacing: 8, crossAxisAlignment: 'center' },
      ),
    );
  }

  private document(): Widget {
    const fallback = (_context: BuildContext, reason?: string) =>
      new Center(reason ? new Text(reason) : new M.CircularProgressIndicator());
    return this.native
      ? new WindowsWebView({
          initialAsset: homeAsset,
          fallbackBuilder: fallback,
          onCreated: (controller) =>
            this.setState(() => {
              this.nativeView = controller;
            }),
          onEvent: (event) =>
            this.setState(() => {
              if (event.state === 'loaded') this.nativeLocation = event.location;
              this.status =
                event.state === 'error' ? event.detail : `${event.state} ${event.location}`;
            }),
        })
      : new PlatformView({
          key: new ValueKey(this.revision),
          viewType: webViewType,
          creationParams: this.htmlPage,
          fallbackBuilder: fallback,
          onCreated: (controller) => {
            this.frame = controller;
          },
          onEvent: (event) => {
            if (!event || typeof event !== 'object' || !('kind' in event)) return;
            if (event.kind === 'load')
              this.setState(() => {
                this.ready = true;
                this.status =
                  this.htmlPage === null ? 'Local page loaded' : 'External page requested';
              });
            if (event.kind === 'title' && 'title' in event && typeof event.title === 'string')
              this.setState(() => {
                this.result = event.title as string;
              });
          },
        });
  }

  private floatingPanel(context: BuildContext, width: number, height: number): Widget {
    const panelWidth = Math.min(width, 320);
    const panelHeight = Math.min(height, 180);
    const ratio = MediaQuery.devicePixelRatioOf(context);
    const clamp = ({ x, y }: Offset) =>
      new Offset(
        Math.max(0, Math.min(x, width - panelWidth)),
        Math.max(0, Math.min(y, height - panelHeight)),
      );
    const theme = M.Theme.of(context);
    const tint = this.followTheme
      ? tintColors[theme.brightness === 'dark' ? 1 : 0]
      : tintColors[this.tint]!;
    const rgb = tint.rgb;
    const foreground = rgb === 0xffffff ? 0xff172033 : 0xffffffff;
    const grip = this.native
      ? SizedBox.expand()
      : new Padding(
          EdgeInsets.symmetric({ horizontal: 12 }),
          new Row([
            new Icon(M.Icons.drag_indicator, { size: 20, color: new Color(foreground) }),
            new SizedBox(8),
            new Expanded(
              new Text('Floating panel', {
                maxLines: 1,
                overflow: 'ellipsis',
                style: theme.textTheme.titleSmall!.copyWith({ color: foreground }),
              }),
            ),
          ]),
        );
    const header = new Semantics({
      identifier: 'webview-panel-drag-handle',
      container: true,
      ...(this.native ? { label: 'Floating panel' } : {}),
      child: new MouseRegion(
        new GestureDetector(grip, {
          behavior: HitTestBehavior.opaque,
          onPanStart: ({ globalPosition }) => {
            this.dragOrigin = { pointer: globalPosition, panel: clamp(this.panelOffset.value) };
          },
          onPanUpdate: ({ globalPosition }) => {
            const origin = this.dragOrigin;
            if (origin)
              this.panelOffset.value = clamp(
                new Offset(
                  origin.panel.x + globalPosition.x - origin.pointer.x,
                  origin.panel.y + globalPosition.y - origin.pointer.y,
                ),
              );
          },
          onPanEnd: () => {
            this.dragOrigin = null;
          },
          onPanCancel: () => {
            this.dragOrigin = null;
          },
        }),
        { cursor: SystemMouseCursors.grab },
      ),
    });
    const details = new Column(
      [
        new Text('Backdrop blur', {
          style: theme.textTheme.titleMedium!.copyWith({ color: foreground }),
        }),
        new Text('Drag the panel over the document.'),
      ],
      { crossAlign: 'start', spacing: 4 },
    );
    const titleBar = new SizedBox(undefined, 48, header);
    const outline = theme.colorScheme.outlineVariant;
    // The Win32 foreground can draw shapes over the native browser.
    const contents = this.native
      ? new CustomPaint(new Column([titleBar], { crossAlign: 'stretch' }), {
          painter: new NativePanelPainter(foreground, outline),
        })
      : new M.Material({
          type: M.MaterialType.transparency,
          textStyle: theme.textTheme.bodyMedium!.copyWith({ color: foreground }),
          child: new DecoratedBox(
            new Column(
              [
                new Row([
                  new Expanded(titleBar),
                  new M.IconButton({
                    tooltip: 'Close floating panel',
                    icon: new Icon(M.Icons.close, {
                      color: new Color(foreground),
                      semanticLabel: 'Close floating panel',
                    }),
                    onPressed: this.togglePanel,
                  }),
                ]),
                new M.Divider({ height: 1 }),
                new Expanded(new Padding(EdgeInsets.all(16), details)),
              ],
              { crossAlign: 'stretch' },
            ),
            { decoration: new BoxDecoration({ border: Border.all({ color: outline }) }) },
          ),
        });
    const effect = new PlatformEffect({
      style: {
        strength: this.native ? 0 : this.strength,
        tint: Math.round(this.opacity * 255) * 0x1000000 + rgb,
      },
      child: contents,
    });
    const panel = new SizedBox(
      panelWidth,
      panelHeight,
      new Listener(effect, { behavior: HitTestBehavior.opaque }),
    );
    return Positioned.fill(
      new Align(
        new ListenableBuilder({
          listenable: this.panelOffset,
          child: new RepaintBoundary(panel),
          builder: (_context, child) => {
            const position = clamp(this.panelOffset.value);
            return Transform.translate(child ?? undefined, {
              x: Math.round(position.x * ratio) / ratio,
              y: Math.round(position.y * ratio) / ratio,
            });
          },
        }),
        { alignment: Alignment.topLeft },
      ),
    );
  }

  override build(context: BuildContext): Widget {
    const document = this.document();
    return new Column(
      [
        new RepaintBoundary(new ClipRect(this.toolbar())),
        new RepaintBoundary(this.settings(context)),
        new Expanded(
          new Padding(
            EdgeInsets.fromLTRB(12, 0, 12, 12),
            new ClipRect(
              new LayoutBuilder(
                (stageContext, constraints) =>
                  new Stack([
                    Positioned.fill(new RepaintBoundary(document), {
                      key: new ValueKey('webview-document'),
                    }),
                    ...(this.panelVisible &&
                    constraints.maxWidth >= 180 &&
                    constraints.maxHeight >= 112
                      ? [
                          this.floatingPanel(
                            stageContext,
                            constraints.maxWidth,
                            constraints.maxHeight,
                          ),
                        ]
                      : []),
                  ]),
              ),
            ),
          ),
        ),
      ],
      { crossAlign: 'stretch' },
    );
  }

  override dispose(): void {
    this.address.dispose();
    this.panelOffset.dispose();
    super.dispose();
  }
}
