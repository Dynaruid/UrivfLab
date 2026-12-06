// SPDX-License-Identifier: BSD-3-Clause
// Adapted from DorotiTestbedApp and the Flutter Material 3 sample. See LICENSE.flutter.
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { BorderRadius } from '@urivf/core/framework/painting/border-radius';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import { Border } from '@urivf/core/framework/painting/box-border';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import {
  Align,
  AspectRatio,
  Column,
  DecoratedBox,
  Expanded,
  IndexedSemantics,
  Padding,
  Positioned,
  Row,
  SizedBox,
  SliverToBoxAdapter,
  Stack,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { FittedBox } from '@urivf/core/framework/widgets/fitted-box';
import {
  State,
  StatefulWidget,
  StatelessWidget,
  type BuildContext,
  type Widget,
} from '@urivf/core/framework/widgets/framework';
import { Icon } from '@urivf/core/framework/widgets/icon';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { MouseRegion } from '@urivf/core/framework/widgets/mouse-region';
import { RepaintBoundary } from '@urivf/core/framework/widgets/repaint-boundary';
import { CustomScrollView, ListView } from '@urivf/core/framework/widgets/scroll-view';
import { Clipboard, ClipboardData } from '@urivf/core/services/clipboard';
import { Color } from '@urivf/core/ui/color';
import { FontWeight } from '@urivf/core/ui/typography';
import * as M from '@urivf/material/widgets';

const typography = [
  ['Display Large', 'displayLarge'],
  ['Display Medium', 'displayMedium'],
  ['Display Small', 'displaySmall'],
  ['Headline Large', 'headlineLarge'],
  ['Headline Medium', 'headlineMedium'],
  ['Headline Small', 'headlineSmall'],
  ['Title Large', 'titleLarge'],
  ['Title Medium', 'titleMedium'],
  ['Title Small', 'titleSmall'],
  ['Label Large', 'labelLarge'],
  ['Label Medium', 'labelMedium'],
  ['Label Small', 'labelSmall'],
  ['Body Large', 'bodyLarge'],
  ['Body Medium', 'bodyMedium'],
  ['Body Small', 'bodySmall'],
] as const;

export class TypographyScreen extends StatelessWidget {
  override build(context: BuildContext): Widget {
    const { textTheme, colorScheme } = M.Theme.of(context);
    return new ListView({
      children: [
        new SizedBox(undefined, 8),
        ...typography.map(
          ([name, role]) =>
            new Padding(
              EdgeInsets.all(8),
              new Text(name, {
                style: textTheme[role]?.copyWith({ color: colorScheme.onSurface }),
              }),
            ),
        ),
      ],
    });
  }
}

type Role = M.ColorRole;
type RolePair = readonly [Role, Role | null];
const primary = [
  ['primary', 'onPrimary'],
  ['onPrimary', 'primary'],
  ['primaryContainer', 'onPrimaryContainer'],
  ['onPrimaryContainer', 'primaryContainer'],
] as const satisfies readonly RolePair[];
const secondary = [
  ['secondary', 'onSecondary'],
  ['onSecondary', 'secondary'],
  ['secondaryContainer', 'onSecondaryContainer'],
  ['onSecondaryContainer', 'secondaryContainer'],
] as const satisfies readonly RolePair[];
const tertiary = [
  ['tertiary', 'onTertiary'],
  ['onTertiary', 'tertiary'],
  ['tertiaryContainer', 'onTertiaryContainer'],
  ['onTertiaryContainer', 'tertiaryContainer'],
] as const satisfies readonly RolePair[];
const error = [
  ['error', 'onError'],
  ['onError', 'error'],
  ['errorContainer', 'onErrorContainer'],
  ['onErrorContainer', 'errorContainer'],
] as const satisfies readonly RolePair[];
const surfaces = [
  ['surfaceDim', 'onSurface'],
  ['surface', 'onSurface'],
  ['surfaceBright', 'onSurface'],
  ['surfaceContainerLowest', 'onSurface'],
  ['surfaceContainerLow', 'onSurface'],
  ['surfaceContainer', 'onSurface'],
  ['surfaceContainerHigh', 'onSurface'],
  ['surfaceContainerHighest', 'onSurface'],
  ['onSurface', 'surface'],
  ['onSurfaceVariant', 'surfaceContainerHighest'],
] as const satisfies readonly RolePair[];
const roleGroups = [
  primary,
  [
    ['primaryFixed', 'onPrimaryFixed'],
    ['onPrimaryFixed', 'primaryFixed'],
    ['primaryFixedDim', 'onPrimaryFixedVariant'],
    ['onPrimaryFixedVariant', 'primaryFixedDim'],
  ],
  secondary,
  [
    ['secondaryFixed', 'onSecondaryFixed'],
    ['onSecondaryFixed', 'secondaryFixed'],
    ['secondaryFixedDim', 'onSecondaryFixedVariant'],
    ['onSecondaryFixedVariant', 'secondaryFixedDim'],
  ],
  tertiary,
  [
    ['tertiaryFixed', 'onTertiaryFixed'],
    ['onTertiaryFixed', 'tertiaryFixed'],
    ['tertiaryFixedDim', 'onTertiaryFixedVariant'],
    ['onTertiaryFixedVariant', 'tertiaryFixedDim'],
  ],
  error,
  surfaces,
  [
    ['outline', null],
    ['shadow', null],
    ['inverseSurface', 'onInverseSurface'],
    ['onInverseSurface', 'inverseSurface'],
    ['inversePrimary', 'primary'],
  ],
] as const satisfies readonly (readonly RolePair[])[];

class ColorBox extends StatefulWidget {
  constructor(
    readonly label: string,
    readonly color: number,
    readonly onColor: number,
    readonly width: number,
    readonly height: number,
  ) {
    super();
  }

  override createState() {
    return new ColorBoxState();
  }
}

class ColorBoxState extends State<ColorBox> {
  private hovered = false;
  private focused = false;

  private async copy(context: BuildContext) {
    const hex = '#' + (this.widget.color & 0xffffff).toString(16).padStart(6, '0');
    let message = `Copied ${hex} to clipboard`;
    try {
      await Clipboard.setData(new ClipboardData(hex), context.services.binaryMessenger);
    } catch {
      message = `Could not copy ${hex}`;
    }
    if (!context.mounted) return;
    const messenger = M.ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(new M.SnackBar({ content: new Text(message) }));
  }

  override build(context: BuildContext): Widget {
    const { color, onColor, width, height, label } = this.widget;
    const style = M.Theme.of(context).textTheme.labelSmall?.copyWith({ color: onColor });
    return new SizedBox(
      width,
      height,
      new MouseRegion(
        new M.Material({
          color: new Color(color),
          child: new M.InkWell({
            onTap: () => {
              void this.copy(context);
            },
            onFocusChange: (focused) =>
              this.setState(() => {
                this.focused = focused;
              }),
            child: new Stack([
              new Positioned(new Text(label, { style }), { top: 10, left: 10 }),
              ...(this.hovered || this.focused
                ? [
                    new Positioned(
                      new Icon(M.Icons.copy, {
                        size: 20,
                        color: new Color(onColor),
                      }),
                      { top: 8, right: 8 },
                    ),
                  ]
                : []),
            ]),
          }),
        }),
        {
          onEnter: () =>
            this.setState(() => {
              this.hovered = true;
            }),
          onExit: () =>
            this.setState(() => {
              this.hovered = false;
            }),
        },
      ),
    );
  }
}

function schemePreview(label: string, scheme: M.ColorScheme, theme: M.ThemeData): Widget {
  const box = (name: string, role: Role, on: Role, width: number, height: number) =>
    new ColorBox(name, scheme[role], scheme[on], width, height);
  const row = (...children: Widget[]) =>
    new Row(children, { mainSize: 'min', crossAlign: 'start' });
  const column = (...children: Widget[]) =>
    new Column(children, { mainSize: 'min', crossAlign: 'start' });
  const quartet = (
    name: string,
    [base, on, container, onContainer]: readonly [RolePair, RolePair, RolePair, RolePair],
  ) =>
    column(
      box(name, base[0], on[0], 208, 87),
      box('On ' + name, on[0], base[0], 208, 40),
      new SizedBox(undefined, 5),
      box(name + ' Container', container[0], onContainer[0], 208, 87),
      box('On ' + name + ' Container', onContainer[0], container[0], 208, 40),
    );

  return new FittedBox(
    new SizedBox(
      902,
      undefined,
      new DecoratedBox(
        new Padding(
          EdgeInsets.fromLTRB(16, 16, 16, 0),
          column(
            new Text(label, {
              style: theme.textTheme.titleMedium?.copyWith({
                color: scheme.onSurface,
                fontWeight: FontWeight.bold,
              }),
            }),
            new SizedBox(undefined, 20),
            row(
              column(
                row(
                  quartet('Primary', primary),
                  new SizedBox(5),
                  quartet('Secondary', secondary),
                  new SizedBox(5),
                  quartet('Tertiary', tertiary),
                ),
                new SizedBox(undefined, 20),
                row(
                  box('Surface Dim', 'surfaceDim', 'onSurface', 211.45, 105),
                  box('Surface', 'surface', 'onSurface', 211.45, 105),
                  box('Surface Bright', 'surfaceBright', 'onSurface', 211.45, 105),
                ),
                new SizedBox(undefined, 5),
                row(
                  box(
                    'Surf. Container\nLowest',
                    'surfaceContainerLowest',
                    'onSurface',
                    126.87,
                    105,
                  ),
                  box('Surf. Container\nLow', 'surfaceContainerLow', 'onSurface', 126.87, 105),
                  box('Surf. Container', 'surfaceContainer', 'onSurface', 126.87, 105),
                  box('Surf. Container\nHigh', 'surfaceContainerHigh', 'onSurface', 126.87, 105),
                  box(
                    'Surf. Container\nHighest',
                    'surfaceContainerHighest',
                    'onSurface',
                    126.87,
                    105,
                  ),
                ),
                new SizedBox(undefined, 5),
                row(
                  box('On Surface', 'onSurface', 'surface', 158.59, 40),
                  box('On Surface Var.', 'onSurfaceVariant', 'surfaceContainerHighest', 158.59, 40),
                  box('Outline', 'outline', 'surface', 158.59, 40),
                  box('Outline Variant', 'outlineVariant', 'onSurface', 158.59, 40),
                ),
              ),
              new SizedBox(20),
              column(
                quartet('Error', error),
                new SizedBox(undefined, 20),
                box('Inverse Surface', 'inverseSurface', 'onInverseSurface', 208, 120),
                box('Inverse On Surface', 'onInverseSurface', 'inverseSurface', 208, 40),
                new SizedBox(undefined, 5),
                box('Inverse Primary', 'inversePrimary', 'onSurface', 208, 40),
                new SizedBox(undefined, 16),
                row(
                  new ColorBox('Scrim', scheme.scrim, 0xffffffff, 96.31, 40),
                  new SizedBox(20),
                  new ColorBox('Shadow', scheme.shadow, 0xffffffff, 96.31, 40),
                ),
                new SizedBox(undefined, 8),
              ),
            ),
          ),
        ),
        {
          decoration: new BoxDecoration({
            color: scheme.surface,
            borderRadius: BorderRadius.circular(12),
            border: Border.all({
              color: theme.brightness === scheme.brightness ? theme.colorScheme.outlineVariant : 0,
            }),
          }),
        },
      ),
    ),
    { fit: 'fitWidth' },
  );
}

function compactScheme(label: string, scheme: M.ColorScheme): Widget[] {
  return [
    new Align(
      new Padding(
        EdgeInsets.symmetric({ vertical: 15 }),
        new Text(label, {
          style: new TextStyle({ fontWeight: FontWeight.bold }),
        }),
      ),
    ),
    ...roleGroups.map(
      (group) =>
        new Padding(
          EdgeInsets.fromLTRB(15, 0, 15, 10),
          new M.Card({
            clipBehavior: 'antiAlias',
            child: new Column(
              group.map(
                ([role, on]) =>
                  new DecoratedBox(
                    new Padding(
                      EdgeInsets.all(16),
                      new Text(role, {
                        color:
                          on === null
                            ? M.ThemeData.estimateBrightnessForColor(scheme[role]) === 'dark'
                              ? 0xffffffff
                              : 0xff000000
                            : scheme[on],
                      }),
                    ),
                    scheme[role],
                  ),
              ),
              { mainSize: 'min', crossAlign: 'stretch' },
            ),
          }),
        ),
    ),
  ];
}

export class ColorScreen extends StatelessWidget {
  override build(context: BuildContext): Widget {
    const theme = M.Theme.of(context);
    let previous: { wide: boolean; view: Widget } | undefined;
    return new LayoutBuilder((_, constraints) => {
      const wide = constraints.maxWidth >= 500;
      if (previous?.wide === wide) return previous.view;
      const seedColor = wide ? theme.colorScheme.primary : theme.primaryColor;
      const children: Widget[] = wide
        ? []
        : [
            new Padding(
              EdgeInsets.only({ bottom: 10 }),
              new Text(
                'Use the dynamic_color package to create color schemes from platform colors.',
                { style: theme.textTheme.bodySmall ?? undefined, textAlign: 'center' },
              ),
            ),
          ];
      for (const brightness of ['light', 'dark'] as const) {
        const scheme = M.ColorScheme.fromSeed({ seedColor, brightness });
        const title = brightness === 'light' ? 'Light ColorScheme' : 'Dark ColorScheme';
        if (wide) children.push(schemePreview(title, scheme, theme), new SizedBox(undefined, 16));
        else children.push(...compactScheme(title, scheme));
      }
      // The compact palette is a finite, static chart. Keep its measured cards
      // and painting together as the viewport moves across color groups.
      const view = wide
        ? new ListView({ padding: EdgeInsets.all(8), children })
        : new CustomScrollView({
            semanticChildCount: children.length,
            slivers: [
              new SliverToBoxAdapter({
                child: new RepaintBoundary(
                  new Column(
                    children.map((child, index) => new IndexedSemantics({ index, child })),
                    { mainSize: 'min', crossAlign: 'stretch' },
                  ),
                ),
              }),
            ],
          });
      previous = { wide, view };
      return view;
    });
  }
}

const elevations = [0, 1, 3, 6, 8, 12];
const overlays = [0, 5, 8, 11, 12, 14];
const elevationModes = [
  { title: 'Surface Tint Color Only', tint: true, shadow: false },
  { title: 'Surface Tint Color and Shadow Color', tint: true, shadow: true },
  { title: 'Shadow Color Only', tint: false, shadow: true },
];

export class ElevationScreen extends StatelessWidget {
  override build(context: BuildContext): Widget {
    const { colorScheme, textTheme } = M.Theme.of(context);
    const sections = elevationModes.map(({ title, tint, shadow }, group) => ({
      title: new Padding(
        EdgeInsets.fromLTRB(16, group === 0 ? 20 : 18, 16, 0),
        new Text(title, { style: textTheme.titleLarge ?? undefined }),
      ),
      tiles: elevations.map(
        (elevation, index) =>
          new Padding(
            EdgeInsets.all(8),
            new M.Material({
              type: M.MaterialType.card,
              borderRadius: BorderRadius.circular(4),
              elevation,
              color: new Color(colorScheme.surface),
              shadowColor: new Color(shadow ? colorScheme.shadow : 0),
              surfaceTintColor: new Color(tint ? colorScheme.primary : 0),
              child: new Padding(
                EdgeInsets.all(8),
                new Column(
                  [
                    new Text(`Level ${index}`, { style: textTheme.labelMedium ?? undefined }),
                    new Text(`${elevation} dp`, { style: textTheme.labelMedium ?? undefined }),
                    ...(tint
                      ? [
                          new Expanded(
                            new Align(
                              new Text(`${overlays[index]}%`, {
                                style: textTheme.bodySmall ?? undefined,
                              }),
                              { alignment: Alignment.bottomRight },
                            ),
                          ),
                        ]
                      : []),
                  ],
                  { crossAlign: 'start' },
                ),
              ),
            }),
          ),
      ),
    }));
    const grid = (columns: number) =>
      new ListView({
        padding: EdgeInsets.zero,
        addSemanticIndexes: false,
        semanticChildCount: sections.length * elevations.length,
        children: sections.map(({ title, tiles }, group) => {
          const rows: Widget[] = [];
          for (let first = 0; first < tiles.length; first += columns) {
            const cells = tiles.slice(first, first + columns).map(
              (tile, i) =>
                new Expanded(
                  new AspectRatio(
                    new IndexedSemantics({
                      index: group * elevations.length + first + i,
                      child: tile,
                    }),
                    1,
                  ),
                ),
            );
            rows.push(new Row(cells));
          }
          return new Column([title, new Padding(EdgeInsets.all(8), new Column(rows))], {
            mainSize: 'min',
            crossAlign: 'stretch',
          });
        }),
      });
    const narrow = grid(3);
    const wide = grid(6);
    return new LayoutBuilder((_, { maxWidth }) => (maxWidth - 16 < 450 ? narrow : wide));
  }
}
