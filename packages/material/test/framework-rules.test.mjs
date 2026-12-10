// SPDX-License-Identifier: BSD-3-Clause
// The engine lays out the overlay theater, the scaffold, the app bar toolbar
// and the navigation tiles from tree policies. Each must place every render
// object exactly where the delegate it replaces does.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ValueKey } from '@urivf/core/foundation/key';
import { Column, Text } from '@urivf/core/framework/widgets/basic';
import { Icon } from '@urivf/core/framework/widgets/icon';
import { _setTaffyFrameworkRules } from '@urivf/core/internal/framework/rendering/taffy-tree';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';
import { MaterialApp, Scaffold } from '@urivf/material/widgets';
import { AppBar } from '@urivf/material/app-bar';
import { IconButton } from '@urivf/material/icon-button';
import { Icons } from '@urivf/material/icons';
import { NavigationBar, NavigationDestination } from '@urivf/material/navigation-bar';
import { TextButton } from '@urivf/material/text-button';
import { ThemeData } from '@urivf/material/theme';
import { mountWidget } from '@urivf/widget-test';

const module = new WebAssembly.Module(
  readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
);
const font = {
  family: 'UrivfSample',
  bytes: readFileSync(
    new URL(
      '../../../Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf',
      import.meta.url,
    ),
  ),
};
const rules = [
  'layoutStack',
  'scaffoldAreas',
  'navigationToolbar',
  'navigationTile',
  'titleBarBounds',
  'titleBarOffset',
  'iconBox',
];
const root = new ValueKey('rules-root');

const screens = {
  bars: (centered) =>
    new Scaffold({
      key: root,
      appBar: new AppBar({
        leading: new IconButton({ icon: new Icon(Icons.menu), onPressed() {} }),
        title: new Text('A title long enough to meet the actions of a narrow bar'),
        centerTitle: centered,
        actions: [
          new IconButton({ icon: new Icon(Icons.search), onPressed() {} }),
          new IconButton({ icon: new Icon(Icons.settings, { size: 30 }), onPressed() {} }),
        ],
      }),
      body: new Column([new Text('First line'), new Text('Second line')]),
      bottomNavigationBar: new NavigationBar({
        selectedIndex: 1,
        destinations: [
          new NavigationDestination({ icon: new Icon(Icons.widgets), label: 'Components' }),
          new NavigationDestination({ icon: new Icon(Icons.format_paint), label: 'Color' }),
          new NavigationDestination({ icon: new Icon(Icons.opacity), label: 'Elevation' }),
        ],
      }),
    }),
  footer: () =>
    new Scaffold({
      key: root,
      appBar: new AppBar({ title: new Text('Footer') }),
      body: new Text('Body'),
      persistentFooterButtons: [
        new TextButton({ child: new Text('Cancel'), onPressed() {} }),
        new TextButton({ child: new Text('Save'), onPressed() {} }),
      ],
    }),
  bare: () => new Scaffold({ key: root, body: new Text('Only a body') }),
};

async function layout(screen, centered, width, height, engineRules) {
  _setTaffyFrameworkRules(engineRules);
  const calls = Object.fromEntries(rules.map((name) => [name, 0]));
  const view = await mountWidget(
    new MaterialApp({
      theme: new ThemeData({ platform: 'android' }),
      home: screens[screen](centered),
    }),
    {
      width,
      height,
      font,
      platform: { kind: 'native', operatingSystem: 'android' },
      openLayout() {
        const engine = webTaffySession(module);
        for (const name of rules) {
          const call = engine[name];
          engine[name] = (request) => (calls[name]++, call(request));
        }
        return engine;
      },
    },
  );
  try {
    await view.pumpAndSettle();
    // Every render object from the view down: the theater sits above the scaffold.
    let top = view.findByKey(root)[0].findRenderObject();
    while (top.parent) top = top.parent;
    const boxes = [];
    const visit = (node, depth) => {
      const sized = 'hasSize' in node && node.hasSize;
      boxes.push(
        [
          depth,
          node.constructor.name,
          sized ? node.size.width + 'x' + node.size.height : '-',
          sized && node.layoutOffset ? node.layoutOffset.x + ',' + node.layoutOffset.y : '-',
        ].join(' '),
      );
      for (const child of node.children ?? []) visit(child, depth + 1);
    };
    visit(top, 0);
    return { boxes, calls };
  } finally {
    await view.dispose();
    _setTaffyFrameworkRules(true);
  }
}

test(
  'framework-owned layouts placed by the engine match their delegates',
  { timeout: 1_200_000 },
  async () => {
    for (const [screen, centered] of [
      ['bars', false],
      ['bars', true],
      ['footer', false],
      ['bare', false],
    ])
      for (const [width, height] of [
        [360, 640],
        [413, 915],
        [600, 480],
        [1280, 800],
        [200, 300],
      ]) {
        const engine = await layout(screen, centered, width, height, true);
        const delegates = await layout(screen, centered, width, height, false);
        assert.deepEqual(engine.boxes, delegates.boxes, `${screen} ${width}x${height}`);
        assert.ok(engine.boxes.length > 20);
        // The engine reads these rules inside its tree; no request names them.
        for (const name of rules.filter((name) => name !== 'iconBox'))
          assert.equal(engine.calls[name], 0, `${screen} ${width}x${height}: ${name}`);
        assert.ok(delegates.calls.layoutStack > 0);
        assert.ok(delegates.calls.scaffoldAreas > 0);
        if (screen === 'bars') {
          assert.ok(delegates.calls.navigationToolbar > 0);
          assert.ok(delegates.calls.navigationTile > 0);
          assert.ok(delegates.calls.titleBarBounds > 0);
        }
      }
  },
);
