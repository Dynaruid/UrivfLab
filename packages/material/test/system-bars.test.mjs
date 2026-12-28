// SPDX-License-Identifier: BSD-3-Clause
// The style that an app without settings asks the phone to draw its system bars with.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { SystemChrome } from '@urivf/core/services/system-chrome';
import { CupertinoApp } from '@urivf/cupertino/app';
import { CupertinoThemeData } from '@urivf/cupertino/theme';
import { AppBar } from '@urivf/material/app-bar';
import { ThemeData } from '@urivf/material/theme';
import { MaterialApp, Scaffold } from '@urivf/material/widgets';
import { mountWidget } from '@urivf/widget-test';
import { font } from './support.mjs';

const apps = {
  material: (brightness) =>
    new MaterialApp({
      theme: new ThemeData({ brightness }),
      home: new Scaffold({
        appBar: new AppBar({ title: new Text('Title') }),
        body: SizedBox.expand(),
      }),
    }),
  cupertino: (brightness) =>
    new CupertinoApp({ theme: new CupertinoThemeData({ brightness }), home: SizedBox.expand() }),
};

for (const [name, app] of Object.entries(apps))
  for (const theme of ['light', 'dark'])
    test(
      `a ${theme} ${name} app shows through the system bars`,
      { timeout: 1_200_000 },
      async (t) => {
        const styles = [];
        t.mock.method(SystemChrome, 'setSystemUIOverlayStyle', async (style) => {
          styles.push(style);
        });
        const view = await mountWidget(() => app(theme), {
          font,
          platform: { kind: 'native', operatingSystem: 'android' },
        });
        t.after(() => view.dispose());
        await view.pumpAndSettle();
        const style = styles.at(-1);
        const icons = theme === 'light' ? 'dark' : 'light';
        assert.equal(style.statusBarColor?.alpha ?? 0, 0);
        assert.equal(style.statusBarIconBrightness, icons);
        assert.equal(style.systemNavigationBarColor.alpha, 0);
        assert.equal(style.systemNavigationBarIconBrightness, icons);
      },
    );
