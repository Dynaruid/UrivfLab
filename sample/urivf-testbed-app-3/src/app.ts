// SPDX-License-Identifier: BSD-3-Clause
// Adapted from DorotiTestbedApp and the Flutter Material 3 sample. See LICENSE.flutter.
import { AssetImage } from '@urivf/core/framework/painting/image-provider';
import { Axis } from '@urivf/core/framework/painting/basic-types';
import { BorderRadius } from '@urivf/core/framework/painting/border-radius';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { RoundedRectangleBorder } from '@urivf/core/framework/painting/rounded-rectangle-border';
import {
  Builder,
  ClipRect,
  Column,
  Expanded,
  Padding,
  Row,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { ClipRRect } from '@urivf/core/framework/widgets/clip';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { ValueKey } from '@urivf/core/foundation/key';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { Icon } from '@urivf/core/framework/widgets/icon';
import { Image } from '@urivf/core/framework/widgets/image';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { PreferredSize } from '@urivf/core/framework/widgets/preferred-size';
import { SafeArea } from '@urivf/core/framework/widgets/safe-area';
import { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import { defaultScrollNotificationPredicate } from '@urivf/core/framework/widgets/scroll-notification';
import { ClampingScrollPhysics } from '@urivf/core/framework/widgets/scroll-physics';
import { GridView, SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { tickerScheduler } from '@urivf/core/internal/framework/widgets/ticker-scheduler';
import { Color } from '@urivf/core/ui/color';
import * as M from '@urivf/material/widgets';
import type { WindowAcrylic } from '@urivf/sdk/frontend/dom/environment';
import { ComponentsScreen, type ComponentsState } from './components.ts';
import { GalleryDrawer } from './gallery-drawer.ts';
import { HostSlot, type HostPlacement } from './host-slot.ts';
import { imageScheme, themeImages, themeImageAsset } from './image-palette.ts';
import { ColorScreen, ElevationScreen, TypographyScreen } from './theme-screens.ts';
import { DocumentViewerScreen } from './document-viewer.ts';
import { PlatformViewsGallery } from './platform-views-gallery.ts';
import { PlatformViewsScreen, type nativeEditorDemos } from './platform-views.ts';
import { HostServicesScreen } from './host-services.ts';
import { RestorableInt, RestorationMixin } from '@urivf/core/framework/widgets/restoration';
import { WebViewGallery } from './webview-gallery.ts';
import { settingsScreen, type SettingsApplication } from './settings-screen.ts';

const seeds = [
  ['M3 Baseline', 0xff6750a4],
  ['Indigo', 0xff3f51b5],
  ['Blue', 0xff2196f3],
  ['Teal', 0xff009688],
  ['Green', 0xff4caf50],
  ['Yellow', 0xffffeb3b],
  ['Orange', 0xffff9800],
  ['Deep Orange', 0xffff5722],
  ['Pink', 0xffe91e63],
] as const;
const themeImageWidths = [500, 396, 372, 500, 500, 500] as const;
const { Icons } = M;
const platformDestination = 4;
// Page IDs also identify stored destinations. IDs 7 and 8 predate the Settings tab.
const editorAndIframeExample = 7;
const hostServicesExample = 8;
const settingsDestination = 9;
const documentDestination = 10;
const destinations = [
  { page: 0, label: 'Components', icon: Icons.widgets_outlined, selected: Icons.widgets },
  { page: 1, label: 'Color', icon: Icons.format_paint_outlined, selected: Icons.format_paint },
  { page: 2, label: 'Typography', icon: Icons.text_snippet_outlined, selected: Icons.text_snippet },
  { page: 3, label: 'Elevation', icon: Icons.invert_colors_on_outlined, selected: Icons.opacity },
  {
    page: platformDestination,
    label: 'Platform views',
    icon: Icons.web_asset_outlined,
    selected: Icons.web_asset,
  },
  { page: 5, label: 'WebView', icon: Icons.language, selected: Icons.language },
  { page: 6, label: 'Texture', icon: Icons.image, selected: Icons.image },
  {
    page: documentDestination,
    label: 'Document',
    icon: Icons.article_outlined,
    selected: Icons.article,
  },
  {
    page: settingsDestination,
    label: 'Settings',
    icon: Icons.settings_outlined,
    selected: Icons.settings,
  },
] as const;
const barDestinations = destinations.map(
  ({ label, icon, selected }) =>
    new M.NavigationDestination({
      label,
      icon: new Icon(icon),
      selectedIcon: new Icon(selected),
      tooltip: '',
    }),
);
const railDestinations = destinations.map(
  ({ label, icon, selected }) =>
    new M.NavigationRailDestination({
      label: new Text(label),
      icon: new Icon(icon),
      selectedIcon: new Icon(selected),
    }),
);
const navigationItemWidth = 96;
type NavigationLayout = 'scrollingBar' | 'bar' | 'rail' | 'extendedRail';
const popupShape = new RoundedRectangleBorder({ borderRadius: BorderRadius.circular(10) });

function themes(seed: number, light = M.ColorScheme.fromSeed({ seedColor: seed })) {
  const dark = M.ColorScheme.fromSeed({ seedColor: seed, brightness: 'dark' });
  return {
    light: new M.ThemeData({ colorScheme: light, fontFamily: 'Roboto' }),
    dark: new M.ThemeData({ colorScheme: dark, fontFamily: 'Roboto' }),
  };
}

export class Testbed extends StatefulWidget {
  constructor(
    readonly showHost: (placement: HostPlacement | null) => void,
    readonly acrylic: WindowAcrylic | undefined,
    readonly setTransparent: (enabled: boolean) => void,
    readonly nativeHost: keyof typeof nativeEditorDemos | undefined,
    readonly webTarget: boolean,
    readonly application: SettingsApplication,
  ) {
    super();
  }
  override createState() {
    return new TestbedState();
  }
}

class TestbedState extends State<Testbed> {
  private mode: M.ThemeMode = M.ThemeMode.system;
  private seed = 0;
  private image: number | null = null;
  private pendingImage: number | null = null;
  private failedImage: number | null = null;
  private palette = themes(seeds[0][1]);
  private revision = 0;
  private acrylicPending = false;

  private async toggleAcrylic(context: BuildContext) {
    const acrylic = this.widget.acrylic;
    if (!acrylic || this.acrylicPending) return;
    this.setState(() => {
      this.acrylicPending = true;
    });
    try {
      await acrylic.setEnabled(!acrylic.enabled);
      if (this.mounted) this.widget.setTransparent(acrylic.enabled);
    } catch {
      if (context.mounted)
        M.ScaffoldMessenger.of(context).showSnackBar(
          new M.SnackBar({
            content: new Text('Could not change the window backdrop'),
          }),
        );
    } finally {
      if (this.mounted)
        this.setState(() => {
          this.acrylicPending = false;
        });
    }
  }

  private selectSeed(index: number) {
    this.revision++;
    this.setState(() => {
      this.seed = index;
      this.image = this.pendingImage = this.failedImage = null;
      this.palette = themes(seeds[index]![1]);
    });
  }

  private async selectImage(context: BuildContext, index: number) {
    const revision = ++this.revision;
    this.setState(() => {
      this.pendingImage = index;
      this.failedImage = null;
    });
    const provider = new AssetImage(themeImageAsset(index));
    try {
      const light = await imageScheme(context, provider);
      if (!this.mounted || this.revision !== revision) return;
      this.setState(() => {
        this.image = index;
        this.pendingImage = null;
        this.palette = themes(light.primary, light);
      });
    } catch {
      if (!this.mounted || this.revision !== revision) return;
      this.setState(() => {
        this.pendingImage = null;
        this.failedImage = index;
      });
    }
  }

  override build(): Widget {
    return new M.MaterialApp({
      title: 'Urivf Testbed 3',
      debugShowCheckedModeBanner: false,
      restorationScopeId: 'testbed',
      locale: 'en-US',
      supportedLocales: ['en-US'],
      theme: this.palette.light,
      darkTheme: this.palette.dark,
      themeMode: this.mode,
      home: new Home({
        showHost: this.widget.showHost,
        nativeHost: this.widget.nativeHost,
        webTarget: this.widget.webTarget,
        application: this.widget.application,
        seed: this.seed,
        image: this.image,
        pendingImage: this.pendingImage,
        failedImage: this.failedImage,
        acrylic: this.widget.acrylic?.enabled ?? false,
        showAcrylic: this.widget.acrylic !== undefined,
        toggleAcrylic:
          !this.widget.acrylic || this.acrylicPending
            ? null
            : (context) => {
                void this.toggleAcrylic(context);
              },
        toggleBrightness: (dark) =>
          this.setState(() => {
            this.mode = dark ? M.ThemeMode.light : M.ThemeMode.dark;
          }),
        selectSeed: (index) => this.selectSeed(index),
        selectImage: (context, index) => {
          void this.selectImage(context, index);
        },
      }),
    });
  }
}

interface HomeOptions {
  readonly application: SettingsApplication;
  readonly showHost: Testbed['showHost'];
  readonly nativeHost: Testbed['nativeHost'];
  readonly webTarget: boolean;
  readonly seed: number;
  readonly image: number | null;
  readonly pendingImage: number | null;
  readonly failedImage: number | null;
  readonly acrylic: boolean;
  readonly showAcrylic: boolean;
  readonly toggleAcrylic: ((context: BuildContext) => void) | null;
  readonly toggleBrightness: (dark: boolean) => void;
  readonly selectSeed: (index: number) => void;
  readonly selectImage: (context: BuildContext, index: number) => void;
}

class Home extends StatefulWidget {
  constructor(readonly options: HomeOptions) {
    super();
  }
  override createState() {
    return new HomeState();
  }
}

class HomeState extends RestorationMixin<Home> {
  private selected = 0;
  private readonly selection = new RestorableInt(0);
  private readonly components = new GlobalKey<ComponentsState>();
  private popupOpen = false;
  private readonly bottomScroll = new ScrollController({ debugLabel: 'Testbed 3 destinations' });
  private narrow: boolean | undefined;

  override get restorationId(): string {
    return 'home';
  }
  override restoreState(): void {
    this.registerForRestoration(this.selection, 'destination');
    const value = this.selection.value;
    if (destinations.some(({ page }) => page === value) || value === hostServicesExample)
      this.selected = value;
    else if (value === editorAndIframeExample) this.selected = platformDestination;
  }
  override dispose(): void {
    this.bottomScroll.dispose();
    super.dispose();
    this.selection.dispose();
  }

  private readonly select = (selected: number) => {
    if (this.selected === selected) return;
    this.setState(() => {
      this.selected = selected;
      this.selection.value = selected === editorAndIframeExample ? platformDestination : selected;
    });
    if (this.narrow) this.revealDestination();
  };

  private get activeDestination(): number {
    const page =
      this.selected === editorAndIframeExample || this.selected === hostServicesExample
        ? platformDestination
        : this.selected;
    return destinations.findIndex((destination) => destination.page === page);
  }

  private readonly selectDestination = (index: number) => this.select(destinations[index]!.page);

  private revealDestination() {
    tickerScheduler(this.context).addPostFrameCallback(() => {
      if (!this.mounted || !this.bottomScroll.hasClients) return;
      const position = this.bottomScroll.position;
      if (!position.hasContentDimensions) return;
      const { minScrollExtent, maxScrollExtent, viewportDimension } = position;
      const offset = (this.activeDestination + 0.5) * navigationItemWidth - viewportDimension / 2;
      const target = Math.max(minScrollExtent, Math.min(maxScrollExtent, offset));
      if (target !== this.bottomScroll.offset) this.bottomScroll.jumpTo(target);
    });
  }

  private themeImage(index: number, width: number): Widget {
    const asset = themeImageAsset(index);
    return new Builder((context) => {
      const dpr = MediaQuery.devicePixelRatioOf(context);
      const cacheWidth = 64 * Math.ceil((width * dpr) / 64);
      return Image.asset(asset, {
        key: new ValueKey(asset),
        width,
        cacheWidth: cacheWidth < themeImageWidths[index]! ? cacheWidth : null,
        useLogicalCacheSize: false,
        gaplessPlayback: true,
        fit: 'cover',
        excludeFromSemantics: true,
        errorBuilder: () => new Icon(Icons.broken_image),
      });
    });
  }

  private setPopup(open: boolean) {
    if (this.mounted && this.popupOpen !== open)
      this.setState(() => {
        this.popupOpen = open;
      });
  }

  private actions(context: BuildContext): Widget[] {
    const {
      seed,
      image,
      acrylic,
      showAcrylic,
      toggleAcrylic,
      toggleBrightness,
      selectSeed,
      selectImage,
    } = this.widget.options;
    const isDark = M.Theme.of(context).brightness === 'dark';
    const acrylicLabel = showAcrylic
      ? `${acrylic ? 'Turn off' : 'Turn on'} Acrylic window`
      : 'Window effects are unavailable on this platform';
    return [
      new M.IconButton({
        tooltip: 'Toggle brightness',
        icon: new Icon(isDark ? Icons.light_mode_outlined : Icons.dark_mode_outlined, {
          semanticLabel: 'Toggle brightness',
        }),
        onPressed: () => toggleBrightness(isDark),
      }),
      new M.IconButton({
        tooltip: acrylicLabel,
        icon: new Icon(Icons.blur_off, { semanticLabel: acrylicLabel }),
        selectedIcon: new Icon(Icons.blur_on, { semanticLabel: acrylicLabel }),
        isSelected: acrylic,
        onPressed: toggleAcrylic ? () => toggleAcrylic(context) : null,
      }),
      new M.PopupMenuButton<number>({
        tooltip: 'Select a seed color',
        icon: new Icon(Icons.palette_outlined, { semanticLabel: 'Select a seed color' }),
        shape: popupShape,
        onOpened: () => this.setPopup(true),
        onCanceled: () => this.setPopup(false),
        onSelected: (index) => {
          this.setPopup(false);
          selectSeed(index);
        },
        itemBuilder: () =>
          seeds.map(
            ([label, color], index) =>
              new M.PopupMenuItem({
                value: index,
                enabled: image !== null || seed !== index,
                child: new Row(
                  [
                    new Icon(
                      image === null && seed === index
                        ? Icons.color_lens
                        : Icons.color_lens_outlined,
                      { color: new Color(color) },
                    ),
                    new Text(label),
                  ],
                  { mainSize: 'min', spacing: 20 },
                ),
              }),
          ),
      }),
      new M.PopupMenuButton<number>({
        tooltip: 'Select a color extraction image',
        icon: new Icon(Icons.image_outlined, { semanticLabel: 'Select a color extraction image' }),
        shape: popupShape,
        onOpened: () => this.setPopup(true),
        onCanceled: () => this.setPopup(false),
        onSelected: (index) => {
          this.setPopup(false);
          selectImage(context, index);
        },
        itemBuilder: () =>
          themeImages.map(
            (label, index) =>
              new M.PopupMenuItem({
                value: index,
                enabled: image !== index,
                child: new Row(
                  [new ClipRRect(this.themeImage(index, 40), { borderRadius: 8 }), new Text(label)],
                  { mainSize: 'min', spacing: 20 },
                ),
              }),
          ),
      }),
    ];
  }

  private settings(context: BuildContext): Widget {
    const { seed, image, acrylic, toggleAcrylic, toggleBrightness, selectSeed, selectImage } =
      this.widget.options;
    const isDark = M.Theme.of(context).brightness === 'dark';
    return new SizedBox(
      250,
      undefined,
      new Padding(
        EdgeInsets.symmetric({ horizontal: 30 }),
        new Column(
          [
            new Row([
              new Expanded(new Text('Brightness')),
              new M.Switch({ value: !isDark, onChanged: () => toggleBrightness(isDark) }),
            ]),
            new Row([
              new Expanded(new Text('Acrylic window')),
              new M.Switch({
                value: acrylic,
                onChanged: toggleAcrylic ? () => toggleAcrylic(context) : null,
              }),
            ]),
            new M.Divider(),
            new SizedBox(
              undefined,
              190,
              GridView.count({
                crossAxisCount: 3,
                primary: false,
                children: seeds.map(
                  ([label, color], index) =>
                    new M.IconButton({
                      tooltip: label,
                      color: new Color(color),
                      icon: new Icon(Icons.radio_button_unchecked, { semanticLabel: label }),
                      selectedIcon: new Icon(Icons.circle, { semanticLabel: label }),
                      isSelected: image === null && seed === index,
                      onPressed: () => selectSeed(index),
                    }),
                ),
              }),
            ),
            new M.Divider(),
            new SizedBox(
              undefined,
              143,
              GridView.count({
                padding: EdgeInsets.symmetric({ vertical: 8 }),
                crossAxisCount: 3,
                primary: false,
                children: themeImages.map(
                  (label, index) =>
                    new Semantics({
                      label,
                      selected: image === index,
                      child: new M.Tooltip({
                        message: label,
                        excludeFromSemantics: true,
                        child: new Padding(
                          EdgeInsets.all(8),
                          new M.Material({
                            borderRadius: BorderRadius.circular(4),
                            elevation: image === index ? 0 : 3,
                            child: new M.InkWell({
                              borderRadius: BorderRadius.circular(4),
                              onTap: image === index ? null : () => selectImage(context, index),
                              child: new Padding(
                                EdgeInsets.all(4),
                                new ClipRRect(this.themeImage(index, 40), {
                                  borderRadius: 4,
                                }),
                              ),
                            }),
                          }),
                        ),
                      }),
                    }),
                ),
              }),
            ),
          ],
          { mainSize: 'min', crossAlign: 'stretch' },
        ),
      ),
    );
  }

  private body(wide: boolean): Widget {
    switch (this.selected) {
      case 0:
        return new ComponentsScreen(wide, this.components);
      case 1:
        return new ColorScreen();
      case 2:
        return new TypographyScreen();
      case 3:
        return new ElevationScreen();
      case 5:
        return new WebViewGallery(
          this.widget.options.nativeHost === 'windows',
          this.widget.options.webTarget,
        );
      case 6:
        return new HostSlot(this.widget.options.showHost, !this.popupOpen);
      case documentDestination:
        return new DocumentViewerScreen();
      case settingsDestination:
        return settingsScreen(this.widget.options.application);
      case editorAndIframeExample:
        return this.platformSubpage(new PlatformViewsScreen());
      case hostServicesExample:
        return this.platformSubpage(new HostServicesScreen());
      default:
        return new PlatformViewsGallery(this.widget.options.nativeHost, [
          new M.TextButton({
            child: new Text('Open editor and iframe demo'),
            onPressed: () => this.select(editorAndIframeExample),
          }),
          new M.TextButton({
            child: new Text('Open Host services'),
            onPressed: () => this.select(hostServicesExample),
          }),
        ]);
    }
  }

  private platformSubpage(child: Widget): Widget {
    return new Column(
      [
        new Row([
          M.TextButton.icon({
            icon: new Icon(Icons.arrow_back),
            label: new Text('Back to Platform views'),
            onPressed: () => this.select(platformDestination),
          }),
        ]),
        new Expanded(child),
      ],
      { crossAlign: 'stretch' },
    );
  }

  private imageStatus(context: BuildContext): Widget {
    const { pendingImage, failedImage, selectImage } = this.widget.options;
    if (pendingImage !== null)
      return new Column(
        [
          new M.LinearProgressIndicator({ semanticsLabel: 'Loading image colors' }),
          new Text(`Loading ${themeImages[pendingImage]}…`),
        ],
        { mainSize: 'min' },
      );
    if (failedImage !== null)
      return new M.ListTile({
        title: new Text(`Could not load ${themeImages[failedImage]}.`),
        trailing: new M.TextButton({
          child: new Text('Retry image'),
          onPressed: () => selectImage(context, failedImage),
        }),
      });
    return SizedBox.shrink();
  }

  private bottomNavigation(context: BuildContext, scrollable: boolean): Widget {
    const bar = new M.NavigationBar({
      destinations: barDestinations,
      selectedIndex: this.activeDestination,
      onDestinationSelected: this.selectDestination,
      ...(this.widget.options.acrylic
        ? { backgroundColor: new Color(0), surfaceTintColor: new Color(0) }
        : {}),
    });
    if (!scrollable) return new ClipRect(bar);
    // The bar pads its destinations above the system gesture area itself.
    const height = 80 + MediaQuery.paddingOf(context).bottom;
    return new SizedBox(
      undefined,
      height,
      new ClipRect(
        new M.Scrollbar({
          controller: this.bottomScroll,
          thumbVisibility: true,
          thickness: 4,
          child: new SingleBoxScrollView({
            scrollDirection: Axis.horizontal,
            controller: this.bottomScroll,
            primary: false,
            physics: new ClampingScrollPhysics(),
            child: MediaQuery.removePadding({
              context,
              removeLeft: true,
              removeTop: true,
              removeRight: true,
              child: new SizedBox(destinations.length * navigationItemWidth, height, bar),
            }),
          }),
        }),
      ),
    );
  }

  override build(): Widget {
    let previous:
      | { layout: NavigationLayout; trailingAtBottom: boolean; child: Widget }
      | undefined;
    return new LayoutBuilder((_, { maxWidth, maxHeight }) => {
      const narrow = maxWidth < destinations.length * navigationItemWidth;
      if (this.narrow !== narrow) {
        this.narrow = narrow;
        if (narrow) this.revealDestination();
      }
      const layout =
        maxWidth > 1500
          ? 'extendedRail'
          : maxWidth > 1000
            ? 'rail'
            : narrow
              ? 'scrollingBar'
              : 'bar';
      const trailingAtBottom =
        (layout === 'rail' && maxHeight > 675) || (layout === 'extendedRail' && maxHeight > 955);
      if (
        !previous ||
        previous.layout !== layout ||
        previous.trailingAtBottom !== trailingAtBottom
      ) {
        // The render objects still receive every new extent. The Builder owns theme dependencies.
        const child = new Builder((context) => this.scaffold(context, layout, trailingAtBottom));
        previous = { layout, trailingAtBottom, child };
      }
      return previous.child;
    });
  }

  private scaffold(
    context: BuildContext,
    layout: NavigationLayout,
    trailingAtBottom: boolean,
  ): Widget {
    const extended = layout === 'extendedRail';
    const wide = layout === 'rail' || extended;
    const { acrylic } = this.widget.options;
    const background = acrylic
      ? new Color(M.Theme.of(context).colorScheme.surface).withAlpha(96)
      : null;
    const appBar = new M.AppBar({
      title: new Text('Urivf Material 3', { maxLines: 1, overflow: 'ellipsis' }),
      actions: wide ? [] : this.actions(context),
      automaticallyImplyActions: false,
      notificationPredicate: (notification) =>
        defaultScrollNotificationPredicate(notification) &&
        (this.selected !== 0 ||
          this.components.currentState?.ownsScrollNotification(notification) === true),
      ...(acrylic
        ? {
            backgroundColor: new Color(0),
            surfaceTintColor: new Color(0),
            scrolledUnderElevation: 0,
          }
        : {}),
    });
    const nativeGallery =
      this.widget.options.nativeHost !== undefined &&
      (this.selected === platformDestination || this.selected === 5);
    return new M.Scaffold({
      backgroundColor: background,
      appBar: nativeGallery
        ? new PreferredSize({
            preferredSize: appBar.preferredSize,
            child: new ClipRect(appBar),
          })
        : appBar,
      endDrawer: this.selected === 0 ? new GalleryDrawer() : null,
      body: new Column(
        [
          this.imageStatus(context),
          new Expanded(
            new Row(
              [
                wide
                  ? new M.NavigationRail({
                      destinations: railDestinations,
                      selectedIndex: this.activeDestination,
                      onDestinationSelected: this.selectDestination,
                      extended,
                      scrollable: true,
                      backgroundColor: acrylic ? new Color(0) : null,
                      trailingAtBottom,
                      trailing: new Padding(
                        EdgeInsets.only({ bottom: 20 }),
                        extended
                          ? this.settings(context)
                          : new Column(this.actions(context), { mainSize: 'min' }),
                      ),
                    })
                  : SizedBox.shrink(),
                new Expanded(new SafeArea({ left: !wide, top: false, child: this.body(wide) })),
              ],
              { crossAlign: 'stretch' },
            ),
          ),
        ],
        { crossAlign: 'stretch' },
      ),
      bottomNavigationBar: wide ? null : this.bottomNavigation(context, layout === 'scrollingBar'),
    });
  }
}
