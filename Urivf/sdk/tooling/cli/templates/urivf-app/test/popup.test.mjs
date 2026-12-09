// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValueKey } from '@urivf/core/foundation/key';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import { SizedBox } from '@urivf/core/framework/widgets/basic';
import { Navigator, NavigatorController, Route } from '@urivf/core/framework/widgets/navigation';
import { PageRouteBuilder } from '@urivf/core/framework/widgets/pages';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { mountWidget } from '@urivf/widget-test';

test(
  'cancel keeps the popup and a committed back dismisses it once',
  { timeout: 1_200_000 },
  async (t) => {
    const routes = new NavigatorController();
    const popupKey = new ValueKey('popup');
    const home = new Route(() => new SizedBox(24, 24));
    const view = await mountWidget(new Directionality('ltr', new Navigator(routes, home)), {
      platform: { kind: 'native', operatingSystem: 'android' },
    });
    t.after(async () => {
      await view.dispose();
      routes.dispose();
    });

    let pops = 0;
    class PopupRoute extends PageRouteBuilder {
      didPop(result) {
        pops++;
        return super.didPop(result);
      }
    }
    const closed = routes.push(
      new PopupRoute({
        opaque: false,
        transitionDuration: 160,
        pageBuilder: () =>
          new Semantics({ label: 'Popup', child: new SizedBox(96, 64, undefined, popupKey) }),
      }),
    );
    await view.pumpAndSettle();
    assert.equal(view.handlesBack, true);
    const [before] = view.findByKey(popupKey);
    assert.ok(before);
    assert.equal(view.findSemantics('Popup').length, 1);
    assert.equal(
      await view.backGesture('startBackGesture', {
        progress: 0,
        swipeEdge: 0,
        touchOffset: [1, 100],
      }),
      false,
    );
    await view.backGesture('updateBackGestureProgress', {
      progress: 0.5,
      swipeEdge: 0,
      touchOffset: [150, 105],
    });
    await view.backGesture('cancelBackGesture');
    await view.pumpAndSettle();
    assert.equal(view.findByKey(popupKey)[0], before);
    assert.equal(pops, 0);
    await view.backGesture('commitBackGesture');
    await view.pumpAndSettle();
    await closed;
    assert.equal(pops, 1);
    assert.equal(view.findByKey(popupKey).length, 0);
  },
);
