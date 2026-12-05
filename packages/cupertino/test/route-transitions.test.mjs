// SPDX-License-Identifier: BSD-3-Clause
import { testLayoutSession } from '../../../Urivf/tests/taffy-test-session.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FoundationPlatform } from '@urivf/core/foundation/platform';
import { AnimationStatus } from '@urivf/core/framework/animation/animation';
import { GestureBinding } from '@urivf/core/framework/gestures/binding';
import { PipelineOwner } from '@urivf/core/framework/rendering/object';
import { FrameScheduler } from '@urivf/core/framework/scheduler/scheduler';
import { Directionality, MediaQuery } from '@urivf/core/framework/widgets/app-data';
import { AppFocus } from '@urivf/core/framework/widgets/app-focus';
import { SizedBox } from '@urivf/core/framework/widgets/basic';
import { BuildOwner } from '@urivf/core/framework/widgets/framework';
import { GlobalKey } from '@urivf/core/framework/widgets/global-key';
import {
  Navigator,
  NavigatorController,
  NavigatorObserver,
} from '@urivf/core/framework/widgets/navigation';
import {
  registerTickerScheduler,
  unregisterTickerScheduler,
} from '@urivf/core/internal/framework/widgets/ticker-scheduler';
import { Offset } from '@urivf/core/ui/offset';
import { CupertinoPageRoute } from '@urivf/cupertino/route';
import { CupertinoSheetRoute } from '@urivf/cupertino/sheet';

const timeout = 1_200_000;
const dims = { width: 400, height: 800 };

for (const [Route, axis, finalPosition] of [
  [CupertinoPageRoute, 'x', 0],
  [CupertinoSheetRoute, 'y', 64],
]) {
  test(
    `${Route.name} preserves position and completion order in both directions`,
    { timeout },
    async () => {
      let now = 0;
      const clock = { now: () => now };
      const scheduler = new FrameScheduler(clock, () => {});
      const media = {
        ...dims,
        scale: 3,
        textScale: 1,
        keyboardInset: 0,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      };
      const errors = [];
      const owner = new BuildOwner(
        {
          clock,
          scheduler,
          readMetrics: () => media,
          readStatus: () => 'open',
          reportError: ({ exception }) => errors.push(exception),
        },
        () => {},
        (callback) => scheduler.addPostFrame(callback),
      );
      const pipeline = new PipelineOwner({
        accessibilityEnabled: false,
        taffy: testLayoutSession(),
      });
      const gestures = new GestureBinding({
        devicePixelRatioForView: () => media.scale,
        gestureArena: owner.gestures,
        scheduler,
        hitTestInView: () => {},
      });
      const gestureLease = owner.bindGestureBinding(gestures);
      const marker = new GlobalKey();
      const route = new Route({ builder: () => SizedBox.expand(undefined, { key: marker }) });
      const home = new CupertinoPageRoute({ builder: () => new SizedBox() });
      const navigation = new NavigatorController();
      const events = [];
      class Observer extends NavigatorObserver {
        didPush(value, previous) {
          if (value === route) events.push(['push', now, previous === home]);
        }
        didPop(value, previous) {
          if (value === route) events.push(['pop', now, previous === home]);
        }
      }
      const root = new MediaQuery(
        media,
        new Directionality(
          'ltr',
          new AppFocus(new Navigator(navigation, home, null, { observers: [new Observer()] })),
        ),
      ).createElement();
      const flush = (time) => {
        now = time;
        scheduler.handleBeginFrame(now);
        owner.flushBuild();
        pipeline.flushLayout(dims);
        owner.finalizeTree();
        scheduler.handleDrawFrame();
        assert.deepEqual(errors, []);
      };
      const position = () =>
        marker.currentContext.findRenderObject().localToGlobal(Offset.zero)[axis];
      const previousPlatform = FoundationPlatform.hostEnvironment;
      registerTickerScheduler(owner, scheduler);
      try {
        FoundationPlatform.configure({ kind: 'native', operatingSystem: 'ios' });
        root.mount(undefined, owner);
        owner.flushBuild();
        pipeline.rootNode = root.renderObjects[0];
        flush(16);
        void route.popped.then((result) => events.push(['popped', now, result]));
        void route.completed.then((result) => events.push(['retired', now, result]));
        void navigation.push(route);
        route.animation.addStatusListener((status) => {
          if (status === AnimationStatus.completed || status === AnimationStatus.dismissed)
            events.push([status.name, now]);
        });
        const start = 32;
        flush(start);
        const forward = [];
        const progress = [];
        for (const elapsed of [100, 250, 495, 496, 497, 498, 499, 500]) {
          flush(start + elapsed);
          forward.push(position());
          progress.push(route.animation.value);
        }
        assert.ok(
          forward.every((value, index) => index === 0 || value < forward[index - 1]),
          JSON.stringify({ forward, progress }),
        );
        const tail = forward.slice(-6);
        assert.ok(tail.slice(1).every((value, index) => (tail[index] - value) * media.scale < 2));
        assert.equal(forward.at(-1), finalPosition);
        assert.equal(route.animation.status, AnimationStatus.forward);
        flush(start + 501);
        assert.equal(route.animation.status, AnimationStatus.completed);

        navigation.pop('done');
        await Promise.resolve();
        const reverseStart = start + 516;
        flush(reverseStart);
        const reverse = [];
        for (const elapsed of [100, 250, 495, 496, 497, 498, 499]) {
          flush(reverseStart + elapsed);
          reverse.push(position());
        }
        assert.ok(
          reverse.every((value, index) => index === 0 || value > reverse[index - 1]),
          String(reverse),
        );
        flush(reverseStart + 500);
        assert.ok(marker.currentContext);
        flush(reverseStart + 501);
        await Promise.resolve();
        await Promise.resolve();
        assert.deepEqual(events, [
          ['push', start, true],
          ['completed', start + 501],
          ['popped', start + 501, 'done'],
          ['pop', reverseStart, true],
          ['dismissed', reverseStart + 501],
          ['retired', reverseStart + 501, 'done'],
        ]);
        flush(reverseStart + 502);
        assert.ok(marker.currentContext === undefined, 'The retired subtree is unmounted');
      } finally {
        pipeline.rootNode = null;
        root.unmount();
        unregisterTickerScheduler(owner, scheduler);
        gestureLease.dispose();
        gestures.dispose();
        owner.dispose();
        scheduler.dispose();
        navigation.dispose();
        FoundationPlatform.configure(previousPlatform);
      }
    },
  );
}
