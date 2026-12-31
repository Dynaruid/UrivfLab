// SPDX-License-Identifier: BSD-3-Clause
// Page half of app-errors.browser.mjs: one Material app in the SDK's own React surface. The
// driver chooses what the app shows through `window.show`.
import { createElement, useState } from 'react';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import {
  Builder,
  Column,
  Expanded,
  Row,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { ListView, SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { MaterialApp, Scaffold } from '@urivf/material/widgets';
import { RefreshIndicator } from '@urivf/material/refresh-indicator';
import { TextButton } from '@urivf/material/text-button';
import { TextField } from '@urivf/material/text-field';
import { defineApp } from '@urivf/sdk/app';
import { openWasmBackend } from '@urivf/sdk/backends/web-wasm';
import { registerApplication } from '@urivf/sdk/frontend/dom/application';
import { ApplicationSurface } from '@urivf/sdk/frontend/dom/surface';

const font = 'Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf';
const bytes = await (await fetch('/' + font)).arrayBuffer();
const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const { identity, sha256 } = window.backend;
const options = {
  backend: await openWasmBackend(
    new URL('/', location.href),
    identity,
    sha256,
    new AbortController().signal,
  ),
  profile: new URL(location.href).searchParams.get('profile'),
  renderProfiles: ['ganesh-webgl2', 'palettev-webgpu', 'palettev-webgl2', 'graphite-webgpu'],
  canvasKitRoot: new URL('/canvaskit/', location.href),
  palettevRoot: new URL('/palettev/', location.href),
  graphiteRoot: new URL('/graphite/', location.href),
  assetsRoot: new URL('/', location.href),
  manifest: [
    {
      id: 'font',
      kind: 'font',
      path: font,
      fontFamily: 'Test',
      sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    },
  ],
};

const list = (count, build) => Array.from({ length: count }, (_, index) => build(index));
const fails = () => {
  throw new Error('Expected failure');
};
class Painter extends CustomPainter {
  constructor(paint) {
    super();
    this.draw = paint;
  }
  paint(canvas, size) {
    this.draw(canvas, size);
  }
  shouldRepaint() {
    return true;
  }
}
const painted = (draw) => new CustomPaint(new SizedBox(400, 300), { painter: new Painter(draw) });
const gray = new Paint({ color: 0xffd0d0d0 });
/** Draws `count` boxes and then the mark that the driver looks for. */
const boxes = (canvas, count) => {
  for (let index = 0; index < count; index++)
    canvas.drawRect({ x: index % 380, y: 60 + (index % 220), width: 2, height: 2 }, gray);
  canvas.drawRect({ x: 10, y: 10, width: 40, height: 40 }, new Paint({ color: 0xffff0000 }));
};
const table = (columns) => () =>
  new ListView({
    children: list(
      200,
      (row) =>
        new SizedBox(
          400,
          20,
          new Row(list(columns, (column) => new Expanded(new Text(`${(row * column) % 90}`)))),
        ),
    ),
  });
const field = new TextEditingController();
const multiline = { maxLines: null, minLines: 5 };

const cases = {
  empty: () => new Text('Empty'),
  'failed refresh': () =>
    new RefreshIndicator({
      onRefresh: async () => fails(),
      child: new ListView({
        children: list(40, (row) => new SizedBox(400, 40, new Text('R' + row))),
      }),
    }),
  'build exception': () => new Builder(fails),
  'LayoutBuilder exception': () => new LayoutBuilder(fails),
  'ListView in a Column': () =>
    new Column([new ListView({ children: [new Text('Row')] }), new Text('Beside')]),
  'painter exception': () => new Column([painted(fails), new Text('Beside')]),
  '500 texts': () =>
    new SingleBoxScrollView({ child: new Column(list(500, (row) => new Text('Text ' + row))) }),
  'text of 5,000 characters': () =>
    new SingleBoxScrollView({ child: new Text('word '.repeat(1000)) }),
  'text of 1,000 lines': () =>
    new SingleBoxScrollView({ child: new Text(list(1000, (line) => 'line ' + line).join('\n')) }),
  '20,000 rectangles': () => painted((canvas) => boxes(canvas, 20_000)),
  '20,000 rectangles in a clip': () =>
    painted((canvas) => {
      canvas.save();
      canvas.clipRect({ x: 0, y: 0, width: 30, height: 300 });
      boxes(canvas, 20_000);
      canvas.restore();
    }),
  'path over the limit': () =>
    new Column([
      painted((canvas) => {
        const path = new Path();
        path.moveTo(0, 0);
        for (let index = 0; index < 5000; index++) path.lineTo(index % 400, index % 300);
        canvas.drawPath(path, gray);
      }),
      new Text('Beside'),
    ]),
  'text over the limit': () =>
    new Column([new SizedBox(400, 200, new Text('x'.repeat(65_537))), new Text('Beside')]),
  'table of 15 columns': table(15),
  'table of 16 columns': table(16),
  'table of 40 columns': table(40),
  'text field': () => new TextField({ id: 'field', controller: field, ...multiline }),
  // Without the menu of the browser the text is edited in an EditContext.
  'text field without a menu': () =>
    new TextField({ id: 'menuless', controller: field, contextMenuBuilder: null, ...multiline }),
};

let app;
const recovered = [];
class Home extends StatefulWidget {
  createState() {
    return (app = new HomeState());
  }
}
class HomeState extends State {
  count = 0;
  name = 'empty';
  build() {
    return new Scaffold({
      body: new Column([
        new TextButton({
          child: new Text('Add'),
          onPressed: () => this.setState(() => this.count++),
        }),
        new Text('Count ' + this.count),
        new SizedBox(400, 400, cases[this.name]()),
      ]),
    });
  }
}
window.cases = Object.keys(cases).filter((name) => name !== 'failed refresh');
window.show = (name) => app.setState(() => (app.name = name));
window.recovered = () => recovered.splice(0);
window.fieldText = () => field.text;
/** Pastes without the clipboard of the computer. An EditContext takes the event itself. */
window.paste = (text) => {
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
  if (document.activeElement.dispatchEvent(event)) document.execCommand('insertText', false, text);
  return !!document.activeElement.editContext;
};

const definition = defineApp({
  id: 'app-errors',
  defaultFont: 'font',
  createRoot: () => new MaterialApp({ supportedLocales: ['en-US'], home: new Home() }),
});
function Page() {
  const [error, setError] = useState('');
  return createElement(
    'main',
    null,
    error && createElement('p', { role: 'alert' }, error),
    createElement(ApplicationSurface, {
      definition,
      options,
      style: { width: 400, height: 500 },
      onError: (error) => setError(String(error)),
      reportError: ({ exception }) => recovered.push(String(exception)),
    }),
  );
}
registerApplication('AppErrors', Page, document.getElementById('app'));
