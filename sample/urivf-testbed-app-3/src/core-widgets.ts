// SPDX-License-Identifier: BSD-3-Clause
import { ValueKey } from '@urivf/core/foundation/key';
import type { Animation } from '@urivf/core/framework/animation/animation';
import {
  AnimatedItemsController,
  AnimatedList,
} from '@urivf/core/framework/widgets/animated-scroll-view';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import { Column, Positioned, Row, SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { StatefulWidget, State } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { OverlayPortal, OverlayPortalController } from '@urivf/core/framework/widgets/overlay';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { SizeTransition } from '@urivf/core/framework/widgets/transitions';
import { UndoHistory, UndoHistoryController } from '@urivf/core/framework/widgets/undo-history';
import * as M from '@urivf/material/widgets';

export class CoreWidgetsScreen extends StatefulWidget {
  override createState(): State<CoreWidgetsScreen> {
    return new CoreWidgetsState();
  }
}

class CoreWidgetsState extends State<CoreWidgetsScreen> {
  private readonly list = new AnimatedItemsController();
  private readonly portal = new OverlayPortalController();
  private readonly history = new UndoHistoryController(0);
  private readonly items = ['1', '2'];
  private serial = 2;

  override initState(): void {
    super.initState();
    this.history.addListener(() => this.setState(() => {}));
  }

  private item(id: string, sizeFactor: Animation<number>): Widget {
    return new SizeTransition({
      key: new ValueKey(id),
      sizeFactor,
      child: new SizedBox(
        220,
        40,
        new Semantics({
          container: true,
          identifier: 'core-widget-item-' + id,
          child: new Text('Item ' + id),
        }),
      ),
    });
  }

  override build(): Widget {
    const button = (label: string, onPressed: (() => void) | null) =>
      new M.TextButton({ child: new Text(label), onPressed });
    return new M.Scaffold({
      appBar: new M.AppBar({ title: new Text('Core widgets') }),
      body: new UndoHistory({
        controller: this.history,
        autofocus: true,
        child: new Column(
          [
            new Row([
              button('Insert first item', () =>
                this.setState(() => {
                  this.items.unshift(String(++this.serial));
                  this.list.insertItem(0);
                }),
              ),
              button(
                'Remove first item',
                this.items.length
                  ? () =>
                      this.setState(() => {
                        const id = this.items.shift()!;
                        this.list.removeItem(0, (_context, animation) => this.item(id, animation));
                      })
                  : null,
              ),
            ]),
            new SizedBox(
              250,
              156,
              new AnimatedList({
                controller: this.list,
                initialItemCount: this.items.length,
                itemBuilder: (_context, index, animation) =>
                  this.item(this.items[index]!, animation),
                findChildIndexCallback: (key) => {
                  const index =
                    key instanceof ValueKey ? this.items.indexOf(String(key.value)) : -1;
                  return index === -1 ? null : index;
                },
              }),
            ),
            new Row([
              button('Record value', () => this.history.record(this.history.value + 1)),
              button('Undo value', this.history.canUndo ? () => this.history.undo() : null),
              button('Redo value', this.history.canRedo ? () => this.history.redo() : null),
              new Semantics({
                identifier: 'core-widget-value',
                liveRegion: true,
                child: new Text('Value ' + this.history.value),
              }),
            ]),
            new Directionality(
              'rtl',
              new OverlayPortal({
                controller: this.portal,
                child: button('Show portal', () => this.portal.show()),
                overlayChildBuilder: (context) =>
                  new Positioned(
                    new M.FilledButton({
                      child: new Text('Close portal ' + Directionality.of(context)),
                      onPressed: () => this.portal.hide(),
                    }),
                    { right: 24, top: 72 },
                  ),
              }),
            ),
          ],
          { crossAlign: 'start', spacing: 8 },
        ),
      }),
    });
  }

  override dispose(): void {
    this.portal.dispose();
    this.history.dispose();
    super.dispose();
  }
}
