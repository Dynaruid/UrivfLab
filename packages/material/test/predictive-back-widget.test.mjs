// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ValueKey } from '@urivf/core/foundation/key';
import { Text } from '@urivf/core/framework/widgets/basic';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { FocusNode } from '@urivf/core/framework/widgets/focus';
import { NavigatorController } from '@urivf/core/framework/widgets/navigation';
import { MaterialApp, MaterialPageRoute, Scaffold, TextField } from '@urivf/material/widgets';
import { ThemeData } from '@urivf/material/theme';
import { mountWidget } from '@urivf/widget-test';

test(
  'Material predictive back restores the focused editor on cancel and pops once on commit',
  {
    timeout: 1_200_000,
  },
  async (t) => {
    const routes = new NavigatorController();
    const focus = new FocusNode();
    const controller = new TextEditingController('Editable draft');
    const editor = new ValueKey('route-editor');
    const view = await mountWidget(
      new MaterialApp({
        navigatorController: routes,
        theme: new ThemeData({ platform: 'android' }),
        home: new Scaffold({ body: new Text('Previous page') }),
      }),
      {
        platform: { kind: 'native', operatingSystem: 'android' },
        font: {
          family: 'UrivfSample',
          bytes: readFileSync(
            new URL(
              '../../../Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf',
              import.meta.url,
            ),
          ),
        },
      },
    );
    t.after(async () => {
      await view.dispose();
      routes.dispose();
      focus.dispose();
      controller.dispose();
    });

    let pops = 0;
    class EditorRoute extends MaterialPageRoute {
      didPop(result) {
        pops++;
        return super.didPop(result);
      }
    }
    const route = new EditorRoute({
      builder: () =>
        new Scaffold({
          body: new TextField({ id: 'route-editor', key: editor, focusNode: focus, controller }),
        }),
    });
    const finished = routes.push(route);
    await view.pumpAndSettle();
    focus.requestFocus();
    await view.pump();
    const before = view.findByKey(editor)[0];
    assert.ok(before);
    assert.equal(focus.hasFocus, true);
    assert.equal(view.handlesBack, true);

    const start = { progress: 0, swipeEdge: 0, touchOffset: [1, 112] };
    assert.equal(await view.backGesture('startBackGesture', start), true);
    assert.equal(route.popGestureInProgress, true);
    await view.backGesture('updateBackGestureProgress', {
      ...start,
      progress: 0.51,
      touchOffset: [173, 112],
    });
    await view.pump();
    assert.ok(route.animation.value < 1, 'The route animation follows gesture progress');
    await view.backGesture('cancelBackGesture');
    await view.pumpAndSettle();
    assert.equal(route.isCurrent, true);
    assert.equal(route.popGestureInProgress, false);
    assert.equal(route.animation.value, 1);
    assert.equal(view.findByKey(editor)[0], before);
    assert.equal(controller.text, 'Editable draft');
    assert.equal(focus.hasFocus, true);
    assert.equal(pops, 0);

    assert.equal(await view.backGesture('startBackGesture', start), true);
    await view.backGesture('updateBackGestureProgress', {
      ...start,
      progress: 0.85,
      touchOffset: [245, 112],
    });
    await view.pump();
    await view.backGesture('commitBackGesture');
    await view.pumpAndSettle(32);
    await finished;
    assert.equal(pops, 1);
    assert.equal(view.findByKey(editor).length, 0);
  },
);
