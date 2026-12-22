// SPDX-License-Identifier: BSD-3-Clause
// Each surface that opens over the page: open it, choose something, and see the page get the
// answer with the surface gone.
import assert from 'node:assert/strict';
import test from 'node:test';
import { StatefulWidget, State } from '@urivf/core/framework/widgets/framework';
import { Column, Text } from '@urivf/core/framework/widgets/basic';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import {
  AlertDialog,
  AppBar,
  DateTime,
  Drawer,
  DropdownButton,
  DropdownMenu,
  DropdownMenuEntry,
  DropdownMenuItem,
  ListTile,
  MenuAnchor,
  MenuItemButton,
  PopupMenuButton,
  PopupMenuItem,
  Scaffold,
  showDatePicker,
  showDateRangePicker,
  showDialog,
  showModalBottomSheet,
  showTimePicker,
  TextButton,
  TimeOfDay,
} from '@urivf/material/widgets';
import { mountApp, node, tap } from './support.mjs';

const timeout = 1_200_000;

/** A page with one widget under test that shows the last answer it received. */
class Page extends StatefulWidget {
  constructor(subject, scaffold = () => ({})) {
    super();
    this.subject = subject;
    this.scaffold = scaffold;
  }
  createState() {
    return new PageState();
  }
}
class PageState extends State {
  answer = 'none';
  receive = (answer) => {
    if (this.mounted) this.setState(() => (this.answer = String(answer)));
  };
  build(context) {
    return new Scaffold({
      ...this.widget.scaffold(this.receive),
      body: new Column([
        new Text('Answer ' + this.answer),
        this.widget.subject(this.receive, context, this.answer),
      ]),
    });
  }
}
const open = (label, onPressed) => new TextButton({ child: new Text(label), onPressed });
const mount = (t, page) => mountApp(t, page, { width: 800, height: 700 });
const gone = (view, name) =>
  assert.equal(view.findSemantics(name).length, 0, `"${name}" should be closed`);

test('a popup menu', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page(
      (receive) =>
        new PopupMenuButton({
          child: new Text('Menu'),
          onSelected: receive,
          onCanceled: () => receive('cancelled'),
          itemBuilder: () =>
            ['Copy', 'Paste'].map(
              (label) => new PopupMenuItem({ value: label, child: new Text(label) }),
            ),
        }),
    ),
  );
  await tap(view, 'Menu');
  await tap(view, 'Paste');
  node(view, 'Answer Paste');
  gone(view, 'Copy');
  await tap(view, 'Menu');
  view.key('Escape');
  await view.pumpAndSettle(16, 120);
  node(view, 'Answer cancelled');
  gone(view, 'Copy');
});

test('a menu anchor', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page(
      (receive) =>
        new MenuAnchor({
          menuChildren: ['Bold', 'Italic'].map(
            (label) =>
              new MenuItemButton({ child: new Text(label), onPressed: () => receive(label) }),
          ),
          builder: (_context, controller) =>
            open('Style', () => (controller.isOpen ? controller.close() : controller.open())),
        }),
    ),
  );
  await tap(view, 'Style');
  await tap(view, 'Italic');
  node(view, 'Answer Italic');
  gone(view, 'Bold');
});

test('a dropdown button', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page(
      (receive, _context, answer) =>
        new DropdownButton({
          value: answer === 'none' ? 'One' : answer,
          onChanged: receive,
          items: ['One', 'Two', 'Three'].map(
            (label) => new DropdownMenuItem({ value: label, child: new Text(label) }),
          ),
        }),
    ),
  );
  await tap(view, 'One');
  await tap(view, 'Three');
  node(view, 'Answer Three');
  gone(view, 'Two');
});

test('a dropdown menu', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page(
      (receive) =>
        new DropdownMenu({
          label: new Text('Color'),
          onSelected: receive,
          dropdownMenuEntries: ['Red', 'Green'].map(
            (label) => new DropdownMenuEntry({ value: label, label }),
          ),
        }),
    ),
  );
  await tap(view, (found) => found.role === 'button');
  await tap(view, 'Green');
  node(view, 'Answer Green');
  gone(view, 'Red');
});

test('a dialog', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page((receive, context) =>
      open('Ask', () => {
        void showDialog(context, {
          builder: (dialog) =>
            new AlertDialog({
              title: new Text('Delete it?'),
              actions: [
                open('No', () => Navigator.of(dialog).pop('no')),
                open('Yes', () => Navigator.of(dialog).pop('yes')),
              ],
            }),
        }).then(receive);
      }),
    ),
  );
  await tap(view, 'Ask');
  node(view, 'Delete it?');
  await tap(view, 'Yes');
  node(view, 'Answer yes');
  gone(view, 'Delete it?');
});

test('a modal bottom sheet', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page((receive, context) =>
      open('Share', () => {
        void showModalBottomSheet(context, {
          builder: (sheet) =>
            new Column(
              ['Mail', 'Link'].map(
                (label) =>
                  new ListTile({
                    title: new Text(label),
                    onTap: () => Navigator.of(sheet).pop(label),
                  }),
              ),
              { mainSize: 'min' },
            ),
        }).then(receive);
      }),
    ),
  );
  await tap(view, 'Share');
  await tap(view, 'Link');
  node(view, 'Answer Link');
  gone(view, 'Mail');
});

test('a drawer', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page(
      () => new Text('Body'),
      (receive) => ({
        appBar: new AppBar({ title: new Text('Title') }),
        drawer: new Drawer({
          child: new Column([
            new ListTile({ title: new Text('Inbox'), onTap: () => receive('Inbox') }),
          ]),
        }),
      }),
    ),
  );
  await tap(view, 'Open navigation menu');
  await tap(view, 'Inbox');
  // Tap the scrim, to the right of the drawer.
  view.pointer('down', 780, 400);
  view.pointer('up', 780, 400);
  await view.pumpAndSettle(16, 120);
  node(view, 'Answer Inbox');
  gone(view, 'Inbox');
});

const day = (value) => value && `${value.year}-${value.month}-${value.day}`;

test('a date picker', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page((receive, context) =>
      open('Date', () => {
        void showDatePicker({
          context,
          initialDate: new DateTime(2026, 3, 10),
          firstDate: new DateTime(2026, 1, 1),
          lastDate: new DateTime(2026, 12, 31),
        }).then((value) => receive(day(value)));
      }),
    ),
  );
  await tap(view, 'Date');
  await tap(view, (found) => found.tooltip === 'Next month');
  await tap(view, (found) => /April 21, 2026/.test(found.name));
  await tap(view, 'OK');
  node(view, 'Answer 2026-4-21');
  await tap(view, 'Date');
  await tap(view, 'Cancel');
  node(view, 'Answer null');
});

test('a date range picker', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page((receive, context) =>
      open('Range', () => {
        void showDateRangePicker({
          context,
          currentDate: new DateTime(2026, 3, 10),
          firstDate: new DateTime(2026, 3, 1),
          lastDate: new DateTime(2026, 12, 31),
        }).then((value) => receive(value && `${day(value.start)} to ${day(value.end)}`));
      }),
    ),
  );
  await tap(view, 'Range');
  for (const date of [/March 12, 2026/, /March 18, 2026/])
    await tap(view, (found) => date.test(found.name));
  await tap(view, 'Save');
  node(view, 'Answer 2026-3-12 to 2026-3-18');
});

test('a time picker', { timeout }, async (t) => {
  const view = await mount(
    t,
    new Page((receive, context) =>
      open('Time', () => {
        void showTimePicker({
          context,
          initialTime: new TimeOfDay({ hour: 9, minute: 30 }),
        }).then((value) => receive(value && `${value.hour}:${value.minute}`));
      }),
    ),
  );
  await tap(view, 'Time');
  await tap(view, 'PM');
  await tap(view, 'OK');
  node(view, 'Answer 21:30');
});
