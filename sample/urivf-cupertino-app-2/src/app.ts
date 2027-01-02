// SPDX-License-Identifier: BSD-3-Clause
import { ValueNotifier } from '@urivf/core/foundation/notifier';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import {
  AnnotatedRegion,
  systemUiOverlayStyleAnnotation,
} from '@urivf/core/framework/widgets/annotated-region';
import { Column, Padding, SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { FocusNode } from '@urivf/core/framework/widgets/focus';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { ListenableBuilder } from '@urivf/core/framework/widgets/listenable-builder';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import { PrimaryScrollController } from '@urivf/core/framework/widgets/primary-scroll-controller';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import { SystemUiOverlayStyle } from '@urivf/core/services/system-ui-overlay-style';
import { Color } from '@urivf/core/ui/color';
import { FontWeight } from '@urivf/core/ui/typography';
import {
  BottomNavigationBarItem,
  CupertinoActivityIndicator,
  CupertinoAlertDialog,
  CupertinoApp,
  CupertinoButton,
  CupertinoColors,
  CupertinoDialogAction,
  CupertinoIcons,
  CupertinoListTile,
  CupertinoSlider,
  CupertinoSwitch,
  CupertinoTabController,
  CupertinoTabScaffold,
  CupertinoTextField,
  CupertinoTheme,
  CupertinoThemeData,
  Icon,
  showCupertinoDialog,
} from '@urivf/cupertino/widgets';
import { ExpandableViewPage } from './expandable-view-page.ts';
import { FileUploadPage } from './file-upload-page.ts';
import { FontComparisonPage } from './font-comparison-page.ts';
import { VariableBlurPage } from './variable-blur-page.ts';
import { color, matchPageBackground, scrollPage, section } from './layout.ts';
import { runtimeInfo, type RuntimeApplication } from './runtime-info.ts';
import { scrollLab } from './scroll-lab.ts';
import { ScrollableTabBar } from './scrollable-tab-bar.ts';

const appName = 'Urivf Cupertino App 2';
const tabs = [
  [CupertinoIcons.square_grid_2x2, 'Components'],
  [CupertinoIcons.person, 'Profile'],
  [CupertinoIcons.list_bullet, 'Variable Blur'],
  [CupertinoIcons.textformat, 'Fonts'],
  [CupertinoIcons.tray_arrow_up, 'Upload'],
  [CupertinoIcons.settings, 'Settings'],
  ...(scrollLab ? ([[CupertinoIcons.list_bullet, 'Scroll Lab']] as const) : []),
] as const;
const tabItems = tabs.map(
  ([icon, label]) => new BottomNavigationBarItem({ icon: new Icon(icon), label }),
);
type Brightness = 'light' | 'dark';

function inset(child: Widget): Widget {
  return new Padding(EdgeInsets.all(16), child);
}

export class CupertinoSample extends StatefulWidget {
  constructor(readonly application: RuntimeApplication) {
    super();
  }

  override createState(): State<CupertinoSample> {
    return new CupertinoSampleState();
  }
}

class CupertinoSampleState extends State<CupertinoSample> {
  private readonly tabs = new CupertinoTabController({
    initialIndex: scrollLab ? tabs.length - 1 : 0,
  });
  private readonly scrolls = tabs.map(() => new ScrollController());
  private brightness: Brightness | null = null;
  private notifications = true;
  private readonly volume = new ValueNotifier(0.5);
  private count = 0;
  private name = '';
  private readonly nameController = new TextEditingController();
  private readonly nameFocus = new FocusNode();

  override build(): Widget {
    return new CupertinoApp({
      title: appName,
      debugShowCheckedModeBanner: false,
      theme: new CupertinoThemeData({
        brightness: this.brightness,
        primaryColor: CupertinoColors.systemBlue,
      }),
      builder: (context, child) => {
        const brightness = CupertinoTheme.brightnessOf(context);
        const barColor = new Color(CupertinoTheme.of(context).barBackgroundColor);
        const icons = brightness === 'dark' ? 'light' : 'dark';
        matchPageBackground(color(context, CupertinoColors.systemGroupedBackground));
        return new AnnotatedRegion(child, {
          annotationType: systemUiOverlayStyleAnnotation,
          value: new SystemUiOverlayStyle({
            statusBarColor: barColor,
            statusBarBrightness: brightness,
            statusBarIconBrightness: icons,
            systemNavigationBarColor: barColor,
            systemNavigationBarIconBrightness: icons,
            systemStatusBarContrastEnforced: false,
            systemNavigationBarContrastEnforced: false,
          }),
        });
      },
      home: new CupertinoTabScaffold({
        controller: this.tabs,
        tabBar: new ScrollableTabBar({ items: tabItems }),
        // A tap on the status bar scrolls the list of this tab, and not the ones of the others.
        tabBuilder: (context, index) =>
          new PrimaryScrollController({
            controller: this.scrolls[index]!,
            child: this.tab(context, index),
          }),
      }),
    });
  }

  private tab(context: BuildContext, index: number): Widget {
    switch (index) {
      case 1:
        return this.profile(context);
      case 2:
        return new VariableBlurPage();
      case 3:
        return new FontComparisonPage();
      case 4:
        return new FileUploadPage();
      case 5:
        return this.settings(context);
      case 6:
        return new ExpandableViewPage();
      default:
        return this.components(context);
    }
  }

  private components(context: BuildContext): Widget {
    return scrollPage(context, 'Components', [
      inset(
        new Text('Cupertino playground', {
          style: new TextStyle({ fontSize: 28, fontWeight: FontWeight.bold }),
        }),
      ),
      section(
        'BUTTONS',
        inset(
          new Column(
            [
              new Text('Button taps: ' + this.count, { textAlign: 'center' }),
              CupertinoButton.filled({
                child: new Text('Tap me'),
                onPressed: () =>
                  this.setState(() => {
                    this.count++;
                  }),
              }),
              new CupertinoButton({
                child: new Text('Reset counter'),
                onPressed: () =>
                  this.setState(() => {
                    this.count = 0;
                  }),
              }),
            ],
            { crossAlign: 'stretch', spacing: 12 },
          ),
        ),
      ),
      section(
        'CONTROLS',
        new CupertinoListTile({
          title: new Text('Notifications'),
          trailing: new RepaintBoundary(
            new CupertinoSwitch({
              value: this.notifications,
              onChanged: (value) =>
                this.setState(() => {
                  this.notifications = value;
                }),
            }),
          ),
        }),
        inset(
          new RepaintBoundary(
            new ListenableBuilder(
              this.volume,
              () =>
                new Column(
                  [
                    new Text('Volume: ' + Math.round(this.volume.value * 100) + '%'),
                    new CupertinoSlider({
                      value: this.volume.value,
                      onChanged: (value) => {
                        this.volume.value = value;
                      },
                    }),
                  ],
                  { crossAlign: 'stretch' },
                ),
            ),
          ),
        ),
      ),
      section(
        'FEEDBACK',
        new CupertinoListTile({
          title: new Text('Activity indicator'),
          trailing: new RepaintBoundary(new CupertinoActivityIndicator()),
        }),
        inset(
          CupertinoButton.tinted({
            child: new Text('Show dialog'),
            onPressed: () => this.showDialog(context),
          }),
        ),
      ),
      new SizedBox(undefined, 24),
    ]);
  }

  private profile(context: BuildContext): Widget {
    const name = this.name.trim();
    return scrollPage(context, 'Profile', [
      inset(
        new Icon(CupertinoIcons.person_crop_circle, {
          size: 72,
          color: new Color(color(context, CupertinoColors.systemBlue)),
        }),
      ),
      inset(
        new Text(name ? 'Hello, ' + name + '!' : 'Welcome to Urivf', {
          textAlign: 'center',
          style: new TextStyle({ fontSize: 26, fontWeight: FontWeight.bold }),
        }),
      ),
      section(
        'YOUR PROFILE',
        inset(
          new CupertinoTextField({
            id: 'profile-name',
            controller: this.nameController,
            focusNode: this.nameFocus,
            placeholder: 'Your name',
            padding: EdgeInsets.all(12),
            onChanged: (value) =>
              this.setState(() => {
                this.name = value;
              }),
          }),
        ),
        inset(
          CupertinoButton.tinted({
            child: new Text('Done'),
            onPressed: () => this.nameFocus.unfocus(),
          }),
        ),
      ),
    ]);
  }

  private settings(context: BuildContext): Widget {
    const choices = [
      ['System', null],
      ['Light', 'light'],
      ['Dark', 'dark'],
    ] as const;
    return scrollPage(context, 'Settings', [
      section(
        'APPEARANCE',
        ...choices.map(
          ([label, brightness]) =>
            new CupertinoListTile({
              title: new Text(label),
              trailing:
                this.brightness === brightness
                  ? new Icon(CupertinoIcons.check_mark, {
                      color: new Color(color(context, CupertinoColors.systemBlue)),
                    })
                  : null,
              onTap: () =>
                this.setState(() => {
                  this.brightness = brightness;
                }),
            }),
        ),
      ),
      runtimeInfo(this.widget.application),
      section(
        'ABOUT',
        new CupertinoListTile({
          title: new Text('Application'),
          additionalInfo: new Text(appName),
        }),
        new CupertinoListTile({ title: new Text('Design'), additionalInfo: new Text('Cupertino') }),
      ),
      new SizedBox(undefined, 24),
    ]);
  }

  private showDialog(context: BuildContext): void {
    void showCupertinoDialog(context, {
      builder: (dialog) =>
        new CupertinoAlertDialog({
          title: new Text('Hello, Cupertino'),
          content: new Text('A Cupertino dialog in Urivf.'),
          actions: [
            new CupertinoDialogAction({
              child: new Text('Close'),
              onPressed: () => {
                Navigator.of(dialog).pop();
              },
            }),
          ],
        }),
    });
  }

  override dispose(): void {
    this.tabs.dispose();
    for (const scroll of this.scrolls) scroll.dispose();
    this.volume.dispose();
    this.nameFocus.dispose();
    this.nameController.dispose();
    super.dispose();
  }
}
