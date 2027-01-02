// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BorderSide } from '@urivf/core/framework/painting/borders';
import { Border } from '@urivf/core/framework/painting/box-border';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { Column, Expanded, Padding, Positioned, Row } from '@urivf/core/framework/widgets/basic';
import { SizedBox, Stack, Text } from '@urivf/core/framework/widgets/basic';
import { Container } from '@urivf/core/framework/widgets/container';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import { IgnorePointer } from '@urivf/core/framework/widgets/pointer-blocking';
import { PrimaryScrollController } from '@urivf/core/framework/widgets/primary-scroll-controller';
import type { ScrollController } from '@urivf/core/framework/widgets/scroll-controller';
import { ListView } from '@urivf/core/framework/widgets/scroll-view';
import { FontWeight } from '@urivf/core/ui/typography';
import {
  CupertinoActionSheet,
  CupertinoActionSheetAction,
  CupertinoAlertDialog,
  CupertinoButton,
  CupertinoDialogAction,
  CupertinoListTile,
  CupertinoMenuAnchor,
  CupertinoMenuItem,
  CupertinoNavigationBar,
  CupertinoPageRoute,
  CupertinoPageScaffold,
  CupertinoPicker,
  CupertinoSlider,
  CupertinoTextField,
  showCupertinoDialog,
  showCupertinoModalPopup,
  showCupertinoSheet,
} from '@urivf/cupertino/widgets';
import { scrollPage, section } from './layout.ts';
import { connectScrollLab, ruler } from './scroll-lab.ts';

// The same bands as in experiments/max-scroll-extent-canvas-page, to compare the two by number.
const BAND = 48;
const ITEMS = 200;
const DARK = 0xff111111;
const LIGHT = 0xffffd60a;
const WHITE = 0xffffffff;
const BLACK = 0xff000000;
const RULER_WIDTH = 44;
/** Bands of the ruler above the viewport, where a view that is larger than it goes on. */
const RULER_ABOVE = 3;
const RULER_BANDS = 30;

const colors = (index: number) =>
  (index % 2 === 0 ? [DARK, LIGHT] : [LIGHT, DARK]) as [number, number];

function band(index: number, control?: Widget): Widget {
  const [fill, ink] = colors(index);
  return new Container({
    height: BAND,
    color: fill,
    padding: EdgeInsets.only({ left: RULER_WIDTH * 2 + 12, right: 12 }),
    child: new Row(
      [
        new Text(`${index} · ${index * BAND}px`, {
          style: new TextStyle({ color: ink, fontSize: 16, fontWeight: FontWeight.w600 }),
        }),
        ...(control ? [new Expanded(control)] : []),
      ],
      { spacing: 8 },
    ),
  });
}

/** Stays in place beside a fixed DOM ruler. Where the two differ, the canvas left its place. */
function paintedRuler(top: number): Widget {
  return new Positioned(
    new IgnorePointer(
      new Column(
        Array.from({ length: RULER_BANDS }, (_, index) => {
          return new Container({
            width: RULER_WIDTH,
            height: BAND,
            decoration: new BoxDecoration({
              color: WHITE,
              border: new Border({ top: new BorderSide({ color: BLACK, width: 3 }) }),
            }),
            child: new Text(String(index - RULER_ABOVE), {
              style: new TextStyle({ color: BLACK, fontSize: 12 }),
            }),
          });
        }),
      ),
    ),
    { left: 0, top: top - RULER_ABOVE * BAND, width: RULER_WIDTH, height: RULER_BANDS * BAND },
  );
}

const smallButton = (label: string, onPressed: () => void) =>
  new CupertinoButton({
    child: new Text(label, { style: new TextStyle({ fontSize: 15 }) }),
    padding: EdgeInsets.symmetric({ horizontal: 6 }),
    minimumSize: { width: 36, height: 36 },
    onPressed,
  });

/** In the app only with `?scrollLab`. */
export class ExpandableViewPage extends StatefulWidget {
  override createState(): State<ExpandableViewPage> {
    return new ExpandableViewState();
  }
}

class ExpandableViewState extends State<ExpandableViewPage> {
  private disconnect: (() => void) | undefined;
  private volume = 0.5;
  private presses = 0;

  override initState(): void {
    super.initState();
    this.disconnect = connectScrollLab({
      position: () => (this.scroll?.hasClients ? this.scroll.position : undefined),
      presses: () => this.presses,
    });
  }

  private get scroll(): ScrollController | null {
    return PrimaryScrollController.maybeOf(this.context);
  }

  override build(context: BuildContext): Widget {
    return new CupertinoPageScaffold({
      navigationBar: new CupertinoNavigationBar({
        leading: new Row(
          [
            smallButton('Top', () => this.moveTo(0)),
            smallButton('Mid', () => this.moveTo(0.5)),
            smallButton('End', () => this.moveTo(1)),
          ],
          { mainAxisSize: 'min' },
        ),
        middle: new CupertinoTextField({ id: 'scroll-lab-bar', placeholder: 'In the bar' }),
      }),
      child: new Stack(
        [
          ListView.builder({
            itemExtent: BAND,
            itemCount: ITEMS,
            itemBuilder: (_, index) => band(index, this.control(context, index)),
          }),
          ...(ruler ? [paintedRuler(MediaQuery.viewPaddingOf(context).top)] : []),
        ],
        { fit: 'expand' },
      ),
    });
  }

  private control(context: BuildContext, index: number): Widget | undefined {
    switch (index) {
      case 2:
        return new Row([
          smallButton('Route', () => void Navigator.of(context).push(shortPage())),
          smallButton('Dialog', () => showDialog(context)),
          smallButton('Scroll', () => void Navigator.of(context).push(scrollViewPage())),
        ]);
      case 3:
        return smallButton('Pressed ' + this.presses, () =>
          this.setState(() => {
            this.presses++;
          }),
        );
      case 4:
        return new CupertinoSlider({
          value: this.volume,
          onChanged: (value) =>
            this.setState(() => {
              this.volume = value;
            }),
        });
      case 10:
        return new CupertinoTextField({ id: 'scroll-lab-list', placeholder: 'In the list' });
      default:
        return undefined;
    }
  }

  private moveTo(fraction: number): void {
    this.scroll?.jumpTo(this.scroll.position.maxScrollExtent * fraction);
  }

  override dispose(): void {
    this.disconnect?.();
    super.dispose();
  }
}

function showDialog(context: BuildContext): void {
  void showCupertinoDialog(context, {
    builder: (dialog) =>
      new CupertinoAlertDialog({
        title: new Text('Scroll lab'),
        content: new Text('Drag here. The list and the toolbar stay.'),
        actions: [
          new CupertinoDialogAction({
            child: new Text('Close'),
            onPressed: () => Navigator.of(dialog).pop(),
          }),
        ],
      }),
  });
}

/** A scroll view under a navigation bar and without a tab bar, so that it ends behind the toolbar. */
function scrollViewPage(): CupertinoPageRoute {
  const groups = 8;
  const rows = 6;
  return new CupertinoPageRoute({
    title: 'Scroll view',
    builder: (context) =>
      scrollPage(
        context,
        'Scroll view',
        Array.from({ length: groups }, (_, group) =>
          section(
            'Group ' + (group + 1),
            ...Array.from({ length: rows }, (_, row) => {
              const number = group * rows + row + 1;
              const edge = number === 1 ? 'First' : number === groups * rows ? 'Last' : '';
              return new CupertinoListTile({
                title: new Text('Row ' + number),
                additionalInfo: new Text(edge),
              });
            }),
          ),
        ),
      ),
  });
}

/** A list shorter than the screen, and a picker, which takes a vertical drag without being a list. */
function shortPage(): CupertinoPageRoute {
  return new CupertinoPageRoute({
    title: 'Short list',
    builder: (context) =>
      new CupertinoPageScaffold({
        navigationBar: new CupertinoNavigationBar({ middle: new Text('Short list') }),
        child: new ListView({
          children: [
            band(
              0,
              new Row([
                smallButton('Sheet', () => showSheet(context)),
                smallButton('Actions', () => showActions(context)),
              ]),
            ),
            band(1, longMenu()),
            new Padding(
              EdgeInsets.symmetric({ vertical: 12 }),
              new SizedBox(
                undefined,
                180,
                new CupertinoPicker({
                  itemExtent: 32,
                  onSelectedItemChanged: () => {},
                  children: Array.from({ length: 20 }, (_, index) => new Text('Choice ' + index)),
                }),
              ),
            ),
            band(2),
          ],
        }),
      }),
  });
}

/** Its list reaches to the end of the view, and the top of the sheet stays below the status bar. */
function showSheet(context: BuildContext): void {
  void showCupertinoSheet({
    context,
    showDragHandle: true,
    scrollableBuilder: (_sheet, controller) =>
      ListView.builder({
        controller,
        itemExtent: BAND,
        itemCount: 40,
        itemBuilder: (_, index) => band(index),
      }),
  });
}

function showActions(context: BuildContext): void {
  void showCupertinoModalPopup(context, {
    builder: (popup) => {
      const close = () => Navigator.of(popup).pop();
      return new CupertinoActionSheet({
        title: new Text('Scroll lab'),
        actions: Array.from(
          { length: 3 },
          (_, index) =>
            new CupertinoActionSheetAction({
              child: new Text('Action ' + index),
              onPressed: close,
            }),
        ),
        cancelButton: new CupertinoActionSheetAction({
          child: new Text('Cancel'),
          onPressed: close,
        }),
      });
    },
  });
}

/** Higher than the screen, so that both of its ends are where a menu may reach. */
function longMenu(): Widget {
  return new CupertinoMenuAnchor({
    menuChildren: Array.from(
      { length: 30 },
      (_, index) => new CupertinoMenuItem({ child: new Text('Item ' + index), onPressed() {} }),
    ),
    builder: (_context, controller) => smallButton('Menu', () => controller.open()),
  });
}
