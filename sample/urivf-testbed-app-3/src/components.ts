// SPDX-License-Identifier: BSD-3-Clause
// Adapted from DorotiTestbedApp and the Flutter Material 3 sample. See LICENSE.flutter.
import { ValueKey } from '@urivf/core/foundation/key';
import {
  applyDartType,
  captureDartType,
  nullableDartType,
} from '@urivf/core/foundation/dart-type-witness';
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { Axis } from '@urivf/core/framework/painting/basic-types';
import { BorderRadius } from '@urivf/core/framework/painting/border-radius';
import { BorderSide } from '@urivf/core/framework/painting/borders';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { RoundedRectangleBorder } from '@urivf/core/framework/painting/rounded-rectangle-border';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { AutomaticKeepAliveClientMixin } from '@urivf/core/framework/widgets/automatic-keep-alive';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import {
  Align,
  Center,
  Column,
  Expanded,
  Flexible,
  IntrinsicWidth,
  Padding,
  Row,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { FocusNode } from '@urivf/core/framework/widgets/focus';
import { Focus } from '@urivf/core/framework/widgets/focus-scope';
import {
  State,
  StatefulWidget,
  type BuildContext,
  type Widget,
} from '@urivf/core/framework/widgets/framework';
import { GestureDetector } from '@urivf/core/framework/widgets/gesture-detector';
import type { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import { Icon } from '@urivf/core/framework/widgets/icon';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import {
  PageStorage,
  PageStorageBucket,
  PageStorageKey,
} from '@urivf/core/framework/widgets/page-storage';
import { RadioGroup } from '@urivf/core/framework/widgets/radio-group';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import type { ScrollNotification } from '@urivf/core/framework/widgets/scroll-notification';
import { Scrollable } from '@urivf/core/framework/widgets/scrollable';
import {
  CustomScrollView,
  ListView,
  SingleBoxScrollView,
} from '@urivf/core/framework/widgets/scroll-view';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import { Color } from '@urivf/core/ui/color';
import { Radius } from '@urivf/core/ui/radius';
import { FontWeight } from '@urivf/core/ui/typography';
import { WidgetState, WidgetStateProperty } from '@urivf/core/framework/widgets/widget-state';
import * as M from '@urivf/material/widgets';
import { ComponentImage } from './component-image.ts';
import { GalleryDrawer, mailDestinations } from './gallery-drawer.ts';

type Update = (change: () => void) => void;
type Example = (context: BuildContext, update: Update) => Widget;
type Demo = readonly [label: string, build: Example, keepAlive?: boolean];
type InputState = 'normal' | 'error' | 'disabled';
const { Icons } = M;
const sectionRadius = Radius.circular(12);
const groupShape = (first: boolean, last: boolean) =>
  new RoundedRectangleBorder({
    borderRadius: BorderRadius.only({
      topLeft: first ? sectionRadius : undefined,
      topRight: first ? sectionRadius : undefined,
      bottomLeft: last ? sectionRadius : undefined,
      bottomRight: last ? sectionRadius : undefined,
    }),
  });
const flow = (...children: Widget[]) =>
  new Wrap(children, { spacing: 10, runSpacing: 10, alignment: 'center' });
const column = (...children: Widget[]) =>
  new Column(children, { crossAlign: 'stretch', mainSize: 'min', spacing: 10 });
const boldStyle = new TextStyle({ fontWeight: FontWeight.bold });
const bold = (text: string) => new Text(text, { style: boldStyle });
const action = (text: string, onPressed: () => void) =>
  new M.TextButton({ child: bold(text), onPressed });
const navigationItems = [
  ['Explore', Icons.explore_outlined, Icons.explore],
  ['Pets', Icons.pets_outlined, Icons.pets],
  ['Account', Icons.account_box_outlined, Icons.account_box],
] as const;
const barDestinations = navigationItems.map(
  ([label, icon, selected]) =>
    new M.NavigationDestination({ label, icon: new Icon(icon), selectedIcon: new Icon(selected) }),
);
const railDestinations = mailDestinations.map(
  ([label, icon, selected]) =>
    new M.NavigationRailDestination({
      label: new Text(label),
      icon: new Icon(icon),
      selectedIcon: new Icon(selected),
    }),
);
const menuIcons = {
  Smile: Icons.sentiment_satisfied_outlined,
  Cloud: Icons.cloud_outlined,
  Brush: Icons.brush_outlined,
  Heart: Icons.favorite,
};
const menuColors = {
  Blue: M.Colors.blue,
  Pink: M.Colors.pink,
  Green: M.Colors.green,
  Yellow: M.Colors.yellow,
};
const iconType = applyDartType<Icon>(Icon, 'Icon', [], []);
const switchThumb = WidgetStateProperty.resolveWith(nullableDartType(iconType), (states) => {
  const icon = new Icon(states.contains(WidgetState.selected) ? Icons.check : Icons.close);
  captureDartType(icon, iconType);
  return icon;
});

const sectionHelp: Readonly<Record<string, string>> = {
  'Common buttons': 'Use ElevatedButton, FilledButton, OutlinedButton, or TextButton',
  'Floating action buttons': 'Use FloatingActionButton or FloatingActionButton.extended',
  'Icon buttons': 'Use the standard, filled, tonal, and outlined IconButton variants',
  'Segmented buttons': 'Use SegmentedButton',
  Badges: 'Use Badge or Badge.count',
  'Progress indicators': 'Use CircularProgressIndicator or LinearProgressIndicator',
  Snackbar: 'Use ScaffoldMessenger.showSnackBar with SnackBar',
  'Bottom sheet': 'Use showModalBottomSheet or Scaffold.showBottomSheet',
  Cards: 'Use Card',
  Carousel: 'Use CarouselView',
  Dialog: 'Use showDialog with Dialog or AlertDialog',
  Dividers: 'Use Divider or VerticalDivider',
  'Bottom app bar': 'Use BottomAppBar',
  'Navigation bar': 'Use NavigationBar',
  'Navigation drawer': 'Use NavigationDrawer and Scaffold.endDrawer',
  'Navigation rail': 'Use NavigationRail',
  Tabs: 'Use TabBar',
  Search: 'Use SearchAnchor or SearchAnchor.bar',
  'Top app bars': 'Use AppBar or SliverAppBar',
  Checkboxes: 'Use CheckboxListTile or Checkbox',
  Chips: 'Use ActionChip, FilterChip, or InputChip',
  'Date picker': 'Use showDatePicker',
  'Time picker': 'Use showTimePicker',
  Menus: 'Use MenuAnchor or DropdownMenu',
  'Radio buttons': 'Use RadioListTile or Radio',
  Sliders: 'Use Slider',
  Switches: 'Use SwitchListTile or Switch',
  'Text fields': 'Use TextField with different InputDecoration values',
};

function notify(context: BuildContext, message: string) {
  if (!context.mounted) return;
  const messenger = M.ScaffoldMessenger.of(context);
  messenger.hideCurrentSnackBar();
  messenger.showSnackBar(
    new M.SnackBar({
      content: new Text(message),
      behavior: M.SnackBarBehavior.floating,
      action: new M.SnackBarAction({ label: 'Close', onPressed: () => {} }),
    }),
  );
}

class GallerySection extends StatefulWidget {
  constructor(
    readonly group: string,
    readonly demo: Demo,
    readonly first: boolean,
    readonly last: boolean,
  ) {
    super(new ValueKey(`${group}/${demo[0]}`));
  }
  override createState() {
    return new SectionState();
  }
}

class SectionState extends AutomaticKeepAliveClientMixin<GallerySection> {
  private readonly focus = new FocusNode();

  protected get wantKeepAlive(): boolean {
    return this.widget.demo[2] ?? false;
  }

  private readonly updateExample: Update = (change) => {
    if (this.mounted) this.setState(change);
    else change();
  };

  override dispose(): void {
    this.focus.dispose();
    super.dispose();
  }

  override build(context: BuildContext): Widget {
    super.build(context);
    const {
      group,
      demo: [label, build],
      first,
      last,
    } = this.widget;
    const { colorScheme, textTheme } = M.Theme.of(context);
    if (label === group) return build(context, this.updateExample);
    const example = new RepaintBoundary(
      new Padding(
        EdgeInsets.symmetric({ vertical: 10 }),
        new Column(
          [
            new Row(
              [
                new Text(label, { style: textTheme.titleMedium ?? undefined }),
                new M.Tooltip({
                  message: sectionHelp[label]!,
                  child: new Padding(
                    EdgeInsets.symmetric({ horizontal: 5 }),
                    new Icon(Icons.info_outline, { size: 16 }),
                  ),
                }),
              ],
              { mainAxisAlignment: 'center' },
            ),
            new SizedBox(
              450,
              undefined,
              new Focus(
                new GestureDetector(
                  new M.Card({
                    elevation: 0,
                    shape: new RoundedRectangleBorder({
                      borderRadius: BorderRadius.circular(12),
                      side: new BorderSide({ color: colorScheme.outlineVariant }),
                    }),
                    child: new Padding(
                      EdgeInsets.symmetric({ horizontal: 5, vertical: 20 }),
                      new Center(build(context, this.updateExample)),
                    ),
                  }),
                  {
                    onTap: () => this.focus.requestFocus(),
                    behavior: HitTestBehavior.opaque,
                    excludeFromSemantics: true,
                  },
                ),
                { focusNode: this.focus },
              ),
            ),
          ],
          { mainSize: 'min' },
        ),
      ),
    );
    return new Padding(
      EdgeInsets.only({ bottom: last ? 10 : 0 }),
      new M.Card({
        margin: EdgeInsets.zero,
        elevation: 0,
        shape: groupShape(first, last),
        color: new Color(colorScheme.surfaceContainerHighest).withAlpha(77),
        child: new Padding(
          EdgeInsets.only({ top: first ? 20 : 0, bottom: last ? 20 : 0 }),
          new Column(
            [
              ...(first
                ? [
                    new Text(group, { style: textTheme.titleLarge ?? undefined }),
                    new SizedBox(undefined, 10),
                  ]
                : []),
              example,
            ],
            { mainSize: 'min' },
          ),
        ),
      }),
    );
  }
}

export class ComponentsScreen extends StatefulWidget {
  constructor(
    readonly wide: boolean,
    key?: GlobalKey<ComponentsState>,
  ) {
    super(key);
  }
  override createState() {
    return new ComponentsState();
  }
}

export class ComponentsState extends State<ComponentsScreen> {
  private readonly firstColumn = new ScrollController({ debugLabel: 'Components' });
  private readonly secondColumn = new ScrollController({ debugLabel: 'More components' });
  private readonly demoScrollPositions = new PageStorageBucket();
  private readonly fields = [false, true].map(() => ({
    normal: new TextEditingController(),
    error: new TextEditingController(),
    disabled: new TextEditingController(),
  }));
  private readonly radioToken = {};
  private readonly iconSelected = [false, false, false, false];
  private segment = 'Day';
  private segments = new Set(['L', 'XL']);
  private badgeIndex = 1;
  private animateProgress = false;
  private sheet: M.PersistentBottomSheetController | null = null;
  private navIndex = 0;
  private railIndex = 0;
  private searchColor: string | null = null;
  private searchHistory: string[] = [];
  private menuColor: keyof typeof menuColors | null = null;
  private menuIcon: keyof typeof menuIcons = 'Smile';
  private readonly colorMenu = new TextEditingController();
  private readonly iconMenu = new TextEditingController();
  private readonly checks: (boolean | null)[] = [true, null, false];
  private filter = true;
  private inputChip = true;
  private date: M.DateTime | null = null;
  private time: M.TimeOfDay | null = null;
  private radio = 0;
  private slider = 30;
  private discreteSlider = 20;
  private switched = false;
  private iconSwitch = true;

  // Keep sections attached when nested controls or a persistent sheet need their State.
  private readonly groups: readonly (readonly [string, readonly Demo[]])[] = [
    [
      'Actions',
      [
        ['Common buttons', (context) => this.commonButtons(context)],
        ['Floating action buttons', (context) => this.floatingButtons(context)],
        ['Icon buttons', (_context, update) => this.iconButtons(update)],
        ['Segmented buttons', (_context, update) => this.segmented(update)],
      ],
    ],
    [
      'Communication',
      [
        ['Badges', (_context, update) => this.badges(update)],
        ['Progress indicators', (_context, update) => this.progress(update)],
        [
          'Snackbar',
          (context) => action('Show snackbar', () => notify(context, 'This is a snackbar')),
        ],
      ],
    ],
    [
      'Containment',
      [
        ['Bottom sheet', (context, update) => this.bottomSheet(context, update), true],
        ['Cards', (context) => this.cards(context)],
        ['Carousel', (context) => this.carousel(context)],
        ['Dialog', (context) => this.dialogs(context)],
        ['Dividers', () => new M.Divider()],
      ],
    ],
    [
      'Navigation',
      [
        ['Bottom app bar', (context) => this.bottomAppBar(context)],
        [
          'Navigation bar',
          (_context, update) =>
            new M.NavigationBar({
              destinations: barDestinations,
              selectedIndex: this.navIndex,
              onDestinationSelected: (index) =>
                update(() => {
                  this.navIndex = index;
                }),
            }),
        ],
        [
          'Navigation drawer',
          (context) =>
            column(
              new Center(new SizedBox(304, 520, new GalleryDrawer())),
              new SizedBox(undefined, 10),
              new Center(
                action('Show modal navigation drawer', () =>
                  M.Scaffold.of(context).openEndDrawer(),
                ),
              ),
            ),
          true,
        ],
        [
          'Navigation rail',
          (_context, update) =>
            new SizedBox(
              80,
              420,
              new M.NavigationRail({
                key: new PageStorageKey('navigation-rail'),
                scrollable: true,
                elevation: 4,
                groupAlignment: 0,
                labelType: M.NavigationRailLabelType.selected,
                leading: new M.FloatingActionButton({
                  heroTag: null,
                  tooltip: 'Create',
                  child: new Icon(Icons.create),
                  onPressed: () => {},
                }),
                destinations: railDestinations,
                selectedIndex: this.railIndex,
                onDestinationSelected: (index) =>
                  update(() => {
                    this.railIndex = index;
                  }),
              }),
            ),
        ],
        ['Tabs', () => this.tabs(), true],
        ['Search', (_context, update) => this.search(update), true],
        ['Top app bars', (context) => this.topAppBars(context)],
      ],
    ],
    [
      'Selection',
      [
        ['Checkboxes', (_context, update) => this.checkboxes(update)],
        ['Chips', (context, update) => this.chips(context, update)],
        [
          'Date picker',
          (context, update) =>
            M.TextButton.icon({
              icon: new Icon(Icons.calendar_month),
              label: bold('Show date picker'),
              onPressed: () => {
                void this.pickDate(context, update);
              },
            }),
        ],
        [
          'Time picker',
          (context, update) =>
            M.TextButton.icon({
              icon: new Icon(Icons.schedule),
              label: bold('Show time picker'),
              onPressed: () => {
                void this.pickTime(context, update);
              },
            }),
        ],
        ['Menus', (context, update) => this.menus(context, update), true],
        ['Radio buttons', (_context, update) => this.radios(update)],
        ['Sliders', (_context, update) => this.sliders(update)],
        ['Switches', (_context, update) => this.switches(update)],
      ],
    ],
    ['Text inputs', [['Text fields', () => this.textInputs(), true]]],
    ['Image demo', [['Image demo', () => new ComponentImage(), true]]],
  ];

  private readonly sections = this.groups.map(([name, demos]) =>
    demos.map(
      (demo, index) => new GallerySection(name, demo, index === 0, index === demos.length - 1),
    ),
  );
  private readonly openingSections = this.sections.slice(0, 3).flat();
  private readonly remainingSections = this.sections.slice(3).flat();
  private readonly allSections = this.sections.flat();

  ownsScrollNotification(notification: ScrollNotification): boolean {
    const position = notification.context && Scrollable.maybeOf(notification.context)?.position;
    return (
      position != null &&
      [this.firstColumn, this.secondColumn].some(
        (controller) => controller.hasClients && controller.position === position,
      )
    );
  }

  override dispose(): void {
    this.sheet?.close();
    this.firstColumn.dispose();
    this.secondColumn.dispose();
    this.colorMenu.dispose();
    this.iconMenu.dispose();
    for (const group of this.fields) for (const field of Object.values(group)) field.dispose();
    super.dispose();
  }

  private list(children: readonly Widget[], controller: ScrollController): Widget {
    return new ListView({
      children,
      controller,
      primary: false,
      cacheExtent: 0,
      padding: EdgeInsets.only({ right: this.widget.wide ? 10 : 0 }),
    });
  }

  override build(): Widget {
    const wide = this.widget.wide;
    // Preserve nested scroll positions while letting offscreen demos retire their render trees.
    return new PageStorage({
      bucket: this.demoScrollPositions,
      child: new Row(
        [
          new Expanded(this.list(wide ? this.openingSections : this.allSections, this.firstColumn)),
          ...(wide ? [new Expanded(this.list(this.remainingSections, this.secondColumn))] : []),
        ],
        { crossAlign: 'stretch' },
      ),
    });
  }

  private commonButtons(context: BuildContext): Widget {
    const press = (label: string) => () => notify(context, `${label} button pressed`);
    const buttonColumn = (children: Widget[]) =>
      new Padding(EdgeInsets.symmetric({ horizontal: 5 }), new IntrinsicWidth(column(...children)));
    const standard = (enabled: boolean) =>
      buttonColumn([
        new M.ElevatedButton({
          child: new Text('Elevated'),
          onPressed: enabled ? press('Elevated') : null,
        }),
        new M.FilledButton({
          child: new Text('Filled'),
          onPressed: enabled ? press('Filled') : null,
        }),
        M.FilledButton.tonal({
          child: new Text('Filled tonal'),
          onPressed: enabled ? press('Filled tonal') : null,
        }),
        new M.OutlinedButton({
          child: new Text('Outlined'),
          onPressed: enabled ? press('Outlined') : null,
        }),
        new M.TextButton({ child: new Text('Text'), onPressed: enabled ? press('Text') : null }),
      ]);
    const withIcon = buttonColumn([
      M.ElevatedButton.icon({
        icon: new Icon(Icons.add),
        label: new Text('Icon'),
        onPressed: press('Elevated'),
      }),
      M.FilledButton.icon({
        icon: new Icon(Icons.add),
        label: new Text('Icon'),
        onPressed: press('Filled'),
      }),
      M.FilledButton.tonalIcon({
        icon: new Icon(Icons.add),
        label: new Text('Icon'),
        onPressed: press('Filled tonal'),
      }),
      M.OutlinedButton.icon({
        icon: new Icon(Icons.add),
        label: new Text('Icon'),
        onPressed: press('Outlined'),
      }),
      M.TextButton.icon({
        icon: new Icon(Icons.add),
        label: new Text('Icon'),
        onPressed: press('Text'),
      }),
    ]);
    return new SingleBoxScrollView({
      scrollDirection: Axis.horizontal,
      primary: false,
      child: new Row([standard(true), withIcon, standard(false)], { mainSize: 'min' }),
    });
  }

  private floatingButtons(context: BuildContext): Widget {
    const options = (label: string) => ({
      heroTag: null,
      tooltip: label,
      onPressed: () => notify(context, 'Create'),
      child: new Icon(Icons.add, { semanticLabel: label }),
    });
    return new Wrap(
      [
        M.FloatingActionButton.small(options('Small')),
        M.FloatingActionButton.extended({
          heroTag: null,
          label: new Text('Create'),
          icon: new Icon(Icons.add),
          tooltip: 'Extended',
          onPressed: () => notify(context, 'Create'),
        }),
        new M.FloatingActionButton(options('Standard')),
        M.FloatingActionButton.large(options('Large')),
      ],
      { spacing: 10, runSpacing: 10, crossAxisAlignment: 'center', alignment: 'center' },
    );
  }

  private iconButtons(update: Update): Widget {
    const variants = [
      (options: M.IconButtonOptions) => new M.IconButton(options),
      M.IconButton.filled,
      M.IconButton.filledTonal,
      M.IconButton.outlined,
    ];
    return new Row(
      variants.map((create, index) => {
        const label = ['Standard', 'Filled', 'Filled tonal', 'Outlined'][index] + ' settings';
        const options = {
          icon: new Icon(Icons.settings_outlined, { semanticLabel: label }),
          selectedIcon: new Icon(Icons.settings, { semanticLabel: label }),
          isSelected: this.iconSelected[index],
        };
        return new Column(
          [
            create({
              ...options,
              tooltip: label,
              onPressed: () =>
                update(() => {
                  this.iconSelected[index] = !this.iconSelected[index];
                }),
            }),
            create({ ...options, onPressed: null }),
          ],
          { mainSize: 'min', spacing: 10 },
        );
      }),
      { mainAxisAlignment: 'spaceAround' },
    );
  }

  private segmented(update: Update): Widget {
    return column(
      new Center(
        new M.SegmentedButton<string>({
          segments: (
            [
              ['Day', Icons.calendar_view_day],
              ['Week', Icons.calendar_view_week],
              ['Month', Icons.calendar_view_month],
              ['Year', Icons.calendar_today],
            ] as const
          ).map(
            ([value, icon]) =>
              new M.ButtonSegment<string>({ value, label: new Text(value), icon: new Icon(icon) }),
          ),
          selected: new Set([this.segment]),
          onSelectionChanged: (values) =>
            update(() => {
              this.segment = [...values][0]!;
            }),
        }),
      ),
      new Center(
        new M.SegmentedButton<string>({
          segments: ['XS', 'S', 'M', 'L', 'XL'].map(
            (value) => new M.ButtonSegment({ value, label: new Text(value) }),
          ),
          multiSelectionEnabled: true,
          selected: this.segments,
          onSelectionChanged: (values) =>
            update(() => {
              this.segments = new Set(values);
            }),
        }),
      ),
    );
  }

  private badges(update: Update): Widget {
    const badges = [
      ['Mail', Icons.mail_outline, Icons.mail, '999+'],
      ['Chat', Icons.chat_bubble_outline, Icons.chat_bubble, '10'],
      ['Rooms', Icons.group_outlined, Icons.group_rounded, null],
      ['Meet', Icons.videocam_outlined, Icons.videocam, '3'],
    ] as const;
    return new M.NavigationBar({
      selectedIndex: this.badgeIndex,
      onDestinationSelected: (index) =>
        update(() => {
          this.badgeIndex = index;
        }),
      destinations: badges.map(
        ([label, icon, selectedIcon, count]) =>
          new M.NavigationDestination({
            label,
            icon: new M.Badge({ label: count ? new Text(count) : null, child: new Icon(icon) }),
            selectedIcon: new M.Badge({
              label: count ? new Text(count) : null,
              child: new Icon(selectedIcon),
            }),
          }),
      ),
    });
  }

  private progress(update: Update): Widget {
    const value = this.animateProgress ? null : 0.7;
    const label = this.animateProgress ? 'Stop progress' : 'Start progress';
    return new Row(
      [
        new M.IconButton({
          tooltip: label,
          icon: new Icon(this.animateProgress ? Icons.pause : Icons.play_arrow, {
            semanticLabel: label,
          }),
          onPressed: () =>
            update(() => {
              this.animateProgress = !this.animateProgress;
            }),
        }),
        new M.CircularProgressIndicator({ value }),
        new Expanded(new M.LinearProgressIndicator({ value })),
        new SizedBox(undefined, 0),
      ],
      { crossAlign: 'center', spacing: 20 },
    );
  }

  private bottomSheet(context: BuildContext, update: Update): Widget {
    const content = (close: () => void) =>
      new SizedBox(
        undefined,
        150,
        new Padding(
          EdgeInsets.symmetric({ horizontal: 32 }),
          new SingleBoxScrollView({
            scrollDirection: Axis.horizontal,
            primary: false,
            child: new Row(
              (
                [
                  ['Share', Icons.share_outlined],
                  ['Add to', Icons.add],
                  ['Trash', Icons.delete_outline],
                  ['Archive', Icons.archive_outlined],
                  ['Settings', Icons.settings_outlined],
                  ['Favorite', Icons.favorite_border],
                ] as const
              ).map(
                ([label, icon]) =>
                  new Padding(
                    EdgeInsets.fromLTRB(20, 30, 20, 20),
                    new Column(
                      [
                        new M.IconButton({
                          icon: new Icon(icon, { semanticLabel: label }),
                          tooltip: label,
                          onPressed: () => {
                            close();
                            notify(context, label);
                          },
                        }),
                        new Text(label),
                      ],
                      { mainSize: 'min' },
                    ),
                  ),
              ),
              { mainSize: 'min' },
            ),
          }),
        ),
      );
    return flow(
      action('Show modal bottom sheet', () => {
        void M.showModalBottomSheet(context, {
          showDragHandle: true,
          constraints: new BoxConstraints(0, 640),
          builder: (sheetContext) => content(() => Navigator.of(sheetContext).pop()),
        });
      }),
      action(this.sheet ? 'Hide bottom sheet' : 'Show bottom sheet', () => {
        if (this.sheet) {
          this.sheet.close();
          return;
        }
        const sheet = M.Scaffold.of(context).showBottomSheet({
          elevation: 8,
          constraints: new BoxConstraints(0, 640),
          builder: () => content(() => this.sheet?.close()),
        });
        update(() => {
          this.sheet = sheet;
        });
        void sheet.closed.then(() => {
          if (this.mounted && this.sheet === sheet)
            update(() => {
              this.sheet = null;
            });
        });
      }),
    );
  }

  private cards(context: BuildContext): Widget {
    const card = (label: string) =>
      new Padding(
        EdgeInsets.fromLTRB(10, 5, 5, 10),
        new Column(
          [
            new Align(
              new M.IconButton({
                icon: new Icon(Icons.more_vert, { semanticLabel: `${label} card` }),
                tooltip: `${label} card`,
                onPressed: () => notify(context, `${label} card`),
              }),
              { alignment: Alignment.topRight },
            ),
            new SizedBox(undefined, 20),
            new Align(new Text(label), { alignment: Alignment.bottomLeft }),
          ],
          { mainSize: 'min' },
        ),
      );
    return new Wrap(
      [
        new SizedBox(115, undefined, new M.Card({ child: card('Elevated') })),
        new SizedBox(115, undefined, M.Card.filled({ child: card('Filled') })),
        new SizedBox(115, undefined, M.Card.outlined({ child: card('Outlined') })),
      ],
      { alignment: 'spaceEvenly' },
    );
  }

  private carousel(context: BuildContext): Widget {
    const carousel = (itemSnapping: boolean) =>
      new SizedBox(
        undefined,
        150,
        new M.CarouselView({
          key: new PageStorageKey(itemSnapping ? 'snapping-carousel' : 'carousel'),
          itemExtent: 180,
          shrinkExtent: 100,
          itemSnapping,
          shape: new RoundedRectangleBorder({
            borderRadius: BorderRadius.circular(10),
            side: new BorderSide({ color: M.Theme.of(context).colorScheme.outline }),
          }),
          children: Array.from({ length: 20 }, (_, index) => new Center(new Text(`Item ${index}`))),
        }),
      );
    return column(
      new Padding(EdgeInsets.only({ left: 8 }), new Text('Uncontained Carousel')),
      carousel(false),
      new Padding(
        EdgeInsets.only({ left: 8 }),
        new Text('Uncontained Carousel with snapping effect'),
      ),
      carousel(true),
    );
  }

  private dialogs(context: BuildContext): Widget {
    return flow(
      action('Show dialog', () => {
        void M.showDialog(context, {
          builder: (dialogContext) =>
            new M.AlertDialog({
              title: new Text('What is a dialog?'),
              content: new Text(
                'A dialog is a type of modal window that appears in front of app content to provide critical information, or prompt for a decision to be made.',
              ),
              actions: [
                action('Dismiss', () => Navigator.of(dialogContext).pop()),
                new M.FilledButton({
                  child: new Text('Okay'),
                  onPressed: () => Navigator.of(dialogContext).pop(),
                }),
              ],
            }),
        });
      }),
      action('Show full-screen dialog', () => {
        void Navigator.of(context).push(
          new M.MaterialPageRoute({
            fullscreenDialog: true,
            builder: (routeContext) =>
              new M.Scaffold({
                appBar: new M.AppBar({
                  title: new Text('Full-screen dialog'),
                  actions: [action('Close', () => Navigator.of(routeContext).pop())],
                }),
              }),
          }),
        );
      }),
    );
  }

  private bottomAppBar(context: BuildContext): Widget {
    return new SizedBox(
      undefined,
      80,
      new M.Scaffold({
        bottomNavigationBar: new M.BottomAppBar({
          child: new Row([
            this.menu(context, true),
            new M.IconButton({
              icon: new Icon(Icons.search, { semanticLabel: 'Search' }),
              tooltip: 'Search',
              onPressed: () => notify(context, 'Search'),
            }),
            new M.IconButton({
              icon: new Icon(Icons.favorite, { semanticLabel: 'Favorite item' }),
              tooltip: 'Favorite item',
              onPressed: () => notify(context, 'Favorite'),
            }),
          ]),
        }),
        floatingActionButtonLocation: M.FloatingActionButtonLocation.endContained,
        floatingActionButton: new M.FloatingActionButton({
          heroTag: null,
          elevation: 0,
          tooltip: 'Add',
          child: new Icon(Icons.add, { semanticLabel: 'Add' }),
          onPressed: () => notify(context, 'Add'),
        }),
      }),
    );
  }

  private tabs(): Widget {
    const tabs = [
      ['Video', Icons.videocam_outlined],
      ['Photos', Icons.photo_outlined],
      ['Audio', Icons.audiotrack_sharp],
    ] as const;
    return new M.DefaultTabController({
      length: tabs.length,
      child: new SizedBox(
        undefined,
        80,
        new M.Scaffold({
          appBar: new M.AppBar({
            primary: false,
            bottom: new M.TabBar({
              tabs: tabs.map(
                ([text, icon]) =>
                  new M.Tab({ text, icon: new Icon(icon), iconMargin: EdgeInsets.zero }),
              ),
            }),
          }),
        }),
      ),
    });
  }

  private search(update: Update): Widget {
    const colors: Readonly<Record<string, number>> = {
      red: 0xfff44336,
      orange: 0xffff9800,
      yellow: 0xffffeb3b,
      green: 0xff4caf50,
      blue: 0xff2196f3,
      indigo: 0xff3f51b5,
      violet: 0xff8f00ff,
      purple: 0xff9c27b0,
      pink: 0xffe91e63,
      silver: 0xff808080,
      gold: 0xffffd700,
      beige: 0xfff5f5dc,
      brown: 0xff795548,
      grey: 0xff9e9e9e,
      black: 0xff000000,
      white: 0xffffffff,
    };
    return column(
      M.SearchAnchor.bar({
        barHintText: 'Search colors',
        suggestionsBuilder: (_context, controller) => {
          const query = controller.text.trim().toLowerCase();
          const history = query.length === 0;
          const matches = history
            ? this.searchHistory
            : Object.keys(colors).filter((color) => color.includes(query));
          if (matches.length === 0)
            return [new Center(new Text(history ? 'No search history.' : 'No matching colors'))];
          return matches.map(
            (color) =>
              new M.ListTile({
                title: new Text(color),
                leading: history
                  ? new Icon(Icons.history)
                  : new M.CircleAvatar({ backgroundColor: new Color(colors[color]!) }),
                trailing: new M.IconButton({
                  tooltip: `Use ${color}`,
                  icon: new Icon(Icons.call_missed, { semanticLabel: `Use ${color}` }),
                  onPressed: () => {
                    controller.text = color;
                  },
                }),
                onTap: () => {
                  controller.closeView(color);
                  update(() => {
                    this.searchColor = color;
                    this.searchHistory = [
                      color,
                      ...this.searchHistory.filter((previous) => previous !== color),
                    ].slice(0, 5);
                  });
                },
              }),
          );
        },
      }),
      new Text(this.searchColor ? `Last selected color is ${this.searchColor}` : 'Select a color'),
    );
  }

  private topAppBars(context: BuildContext): Widget {
    const leading = new M.IconButton({
      tooltip: 'Back',
      icon: new Icon(Icons.arrow_back, { semanticLabel: 'Back' }),
      onPressed: () => notify(context, 'Back'),
    });
    const topButton = (label: string, icon: typeof Icons.more_vert, iconSize?: number) =>
      new M.IconButton({
        tooltip: label,
        icon: new Icon(icon, { semanticLabel: label }),
        iconSize,
        onPressed: () => notify(context, label),
      });
    const actions = [
      topButton('Attach file', Icons.attach_file),
      topButton('Event', Icons.event),
      topButton('More options', Icons.more_vert),
    ];
    return column(
      new SizedBox(
        undefined,
        56,
        new M.AppBar({
          leading,
          actions: [topButton('Account', Icons.account_circle_outlined, 32)],
          title: new Text('Center-aligned'),
          centerTitle: true,
          primary: false,
        }),
      ),
      new SizedBox(
        undefined,
        56,
        new M.AppBar({ leading, actions, title: new Text('Small'), primary: false }),
      ),
      new SizedBox(
        undefined,
        100,
        new CustomScrollView({
          key: new PageStorageKey('medium-app-bar'),
          primary: false,
          slivers: [
            M.SliverAppBar.medium({ leading, actions, title: new Text('Medium'), primary: false }),
          ],
        }),
      ),
      new SizedBox(
        undefined,
        130,
        new CustomScrollView({
          key: new PageStorageKey('large-app-bar'),
          primary: false,
          slivers: [
            M.SliverAppBar.large({ leading, actions, title: new Text('Large'), primary: false }),
          ],
        }),
      ),
    );
  }

  private checkboxes(update: Update): Widget {
    return column(
      ...[...this.checks, true].map(
        (value, index) =>
          new M.CheckboxListTile({
            title: new Text(`Option ${index + 1}`),
            value,
            tristate: true,
            onChanged:
              index === 3
                ? null
                : (checked) =>
                    update(() => {
                      this.checks[index] = checked;
                    }),
          }),
      ),
    );
  }

  private chips(context: BuildContext, update: Update): Widget {
    return column(
      flow(
        new M.ActionChip({
          avatar: new Icon(Icons.event),
          label: new Text('Assist'),
          onPressed: () => notify(context, 'Assist'),
        }),
        new M.FilterChip({
          label: new Text('Filter'),
          selected: this.filter,
          onSelected: (selected) =>
            update(() => {
              this.filter = selected;
            }),
        }),
        new M.InputChip({
          label: new Text('Input'),
          selected: this.inputChip,
          onSelected: (selected) =>
            update(() => {
              this.inputChip = selected;
            }),
        }),
        new M.ActionChip({
          label: new Text('Suggestion'),
          onPressed: () => notify(context, 'Suggestion'),
        }),
      ),
      flow(
        new M.ActionChip({ avatar: new Icon(Icons.event), label: new Text('Assist') }),
        new M.FilterChip({ label: new Text('Filter'), selected: this.filter, onSelected: null }),
        new M.InputChip({ label: new Text('Input'), onDeleted: () => {}, isEnabled: false }),
        new M.ActionChip({ label: new Text('Suggestion') }),
      ),
    );
  }

  private async pickDate(context: BuildContext, update: Update) {
    const now = M.DateTime.now();
    const date = await M.showDatePicker({
      context,
      initialDate: this.date ?? now,
      firstDate: new M.DateTime(now.year - 2, 1, 1),
      lastDate: new M.DateTime(now.year + 1, 1, 1),
    });
    if (!this.mounted || date === null) return;
    update(() => {
      this.date = date;
    });
    notify(this.context, `Selected date: ${date.day}/${date.month}/${date.year}`);
  }

  private async pickTime(context: BuildContext, update: Update) {
    const time = await M.showTimePicker({
      context,
      initialTime: this.time ?? M.TimeOfDay.now(),
      builder: (dialogContext, child) =>
        new MediaQuery(
          { ...MediaQuery.of(dialogContext), alwaysUse24HourFormat: true },
          child ?? SizedBox.shrink(),
        ),
    });
    if (!this.mounted || time === null) return;
    update(() => {
      this.time = time;
    });
    notify(this.context, `Selected time: ${time.format(this.context)}`);
  }

  private menu(context: BuildContext, icon: boolean): Widget {
    const item = (label: string, leadingIcon?: Widget) =>
      new M.MenuItemButton({
        child: new Text(label),
        leadingIcon,
        onPressed: () => notify(context, label),
      });
    return new M.MenuAnchor({
      menuChildren: icon
        ? [
            item('Menu 1'),
            item('Menu 2'),
            new M.SubmenuButton({
              child: new Text('Menu 3'),
              menuChildren: ['Menu 3.1', 'Menu 3.2', 'Menu 3.3'].map((label) => item(label)),
            }),
          ]
        : [
            item('Item 1', new Icon(Icons.people_alt_outlined)),
            item('Item 2', new Icon(Icons.remove_red_eye_outlined)),
            item('Item 3', new Icon(Icons.refresh)),
          ],
      builder: (_context, controller) => {
        const toggle = () => {
          if (controller.isOpen) controller.close();
          else controller.open();
        };
        return icon
          ? new M.IconButton({
              tooltip: 'Open menu',
              icon: new Icon(Icons.more_vert, { semanticLabel: 'Open menu' }),
              onPressed: toggle,
            })
          : M.FilledButton.tonal({ child: new Text('Show menu'), onPressed: toggle });
      },
    });
  }

  private menus(context: BuildContext, update: Update): Widget {
    const colors = Object.keys(menuColors) as (keyof typeof menuColors)[];
    const icons = Object.keys(menuIcons) as (keyof typeof menuIcons)[];
    return column(
      new Row([this.menu(context, false), this.menu(context, true)], {
        mainAxisAlignment: 'center',
        spacing: 20,
      }),
      new Wrap(
        [
          new M.DropdownMenu<keyof typeof menuColors | 'Grey'>({
            controller: this.colorMenu,
            initialSelection: this.menuColor,
            label: new Text('Color'),
            width: 140,
            enableFilter: true,
            inputDecorationTheme: new M.InputDecorationThemeData({ filled: true }),
            dropdownMenuEntries: [...colors, 'Grey' as const].map(
              (label) =>
                new M.DropdownMenuEntry({ value: label, label, enabled: label !== 'Grey' }),
            ),
            onSelected: (value) => {
              if (value && value !== 'Grey')
                update(() => {
                  this.menuColor = value;
                });
            },
          }),
          new M.DropdownMenu<keyof typeof menuIcons>({
            controller: this.iconMenu,
            initialSelection: this.menuIcon,
            leadingIcon: new Icon(Icons.search),
            label: new Text('Icon'),
            width: 140,
            dropdownMenuEntries: icons.map(
              (label) => new M.DropdownMenuEntry({ value: label, label }),
            ),
            onSelected: (value) => {
              if (value)
                update(() => {
                  this.menuIcon = value;
                });
            },
          }),
          new Icon(menuIcons[this.menuIcon], {
            color: this.menuColor ? menuColors[this.menuColor] : M.Colors.grey.withAlpha(128),
          }),
        ],
        { alignment: 'spaceAround', crossAxisAlignment: 'center', spacing: 10, runSpacing: 10 },
      ),
    );
  }

  private radios(update: Update): Widget {
    return new RadioGroup<number>({
      typeToken: this.radioToken,
      groupValue: this.radio,
      onChanged: (value) => {
        if (value !== null)
          update(() => {
            this.radio = value;
          });
      },
      child: column(
        ...[0, 1, 2].map(
          (value) =>
            new M.RadioListTile({
              groupToken: this.radioToken,
              value,
              title: new Text(`Option ${value + 1}`),
              enabled: value !== 2,
            }),
        ),
      ),
    });
  }

  private sliders(update: Update): Widget {
    return column(
      new M.Slider({
        min: 0,
        max: 100,
        value: this.slider,
        onChanged: (value) =>
          update(() => {
            this.slider = value;
          }),
      }),
      new SizedBox(undefined, 0),
      new M.Slider({
        min: 0,
        max: 100,
        value: this.discreteSlider,
        divisions: 5,
        label: String(this.discreteSlider),
        onChanged: (value) =>
          update(() => {
            this.discreteSlider = value;
          }),
      }),
    );
  }

  private switches(update: Update): Widget {
    return new Column(
      [
        new Row(
          [
            new M.Switch({
              value: this.switched,
              onChanged: (value) =>
                update(() => {
                  this.switched = value;
                }),
            }),
            new M.Switch({
              value: this.iconSwitch,
              thumbIcon: switchThumb,
              onChanged: (value) =>
                update(() => {
                  this.iconSwitch = value;
                }),
            }),
          ],
          { mainAxisAlignment: 'spaceEvenly' },
        ),
        new Row(
          [
            new M.Switch({ value: false, onChanged: null }),
            new M.Switch({ value: true, onChanged: null, thumbIcon: switchThumb }),
          ],
          { mainAxisAlignment: 'spaceEvenly' },
        ),
      ],
      { mainSize: 'min' },
    );
  }

  private textInputs(): Widget {
    const field = (outlined: boolean, state: InputState) => {
      const group = this.fields[Number(outlined)]!;
      const controller = group[state];
      const mirror = (text: string) => {
        for (const other of Object.values(group))
          if (other !== controller && other.text !== text) other.text = text;
      };
      return new M.TextField({
        id: `testbed-${outlined ? 'outlined' : 'filled'}-${state}`,
        controller,
        enabled: state !== 'disabled',
        maxLength: state === 'error' && !outlined ? 10 : null,
        maxLengthEnforcement: 'none',
        onChanged: mirror,
        decoration: new M.InputDecoration({
          labelText: state === 'disabled' ? 'Disabled' : outlined ? 'Outlined' : 'Filled',
          hintText: 'hint text',
          helperText: 'supporting text',
          errorText: state === 'error' ? 'error text' : null,
          filled: !outlined || state !== 'normal',
          border: outlined ? new M.OutlineInputBorder() : null,
          prefixIcon: new Icon(Icons.search),
          suffixIcon: new M.IconButton({
            tooltip: 'Clear text',
            icon: new Icon(Icons.close, { semanticLabel: 'Clear text' }),
            onPressed:
              state === 'disabled'
                ? null
                : () => {
                    controller.clear();
                    mirror('');
                  },
          }),
        }),
      });
    };
    const pad = (child: Widget) => new Padding(EdgeInsets.all(10), child);
    return new Column(
      [false, true].flatMap((outlined) => [
        pad(field(outlined, 'normal')),
        pad(
          new Row(
            [
              new Flexible(new SizedBox(200, undefined, field(outlined, 'error'))),
              new Flexible(new SizedBox(200, undefined, field(outlined, 'disabled'))),
            ],
            { mainAxisAlignment: 'spaceBetween', spacing: 10 },
          ),
        ),
      ]),
      { mainSize: 'min', crossAlign: 'stretch' },
    );
  }
}
