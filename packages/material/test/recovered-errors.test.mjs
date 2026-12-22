// SPDX-License-Identifier: BSD-3-Clause
// An error the framework recovers from reaches `reportError` and leaves the app running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Builder, SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { ListView } from '@urivf/core/framework/widgets/scroll-view';
import { RefreshIndicator } from '@urivf/material/refresh-indicator';
import { mountWidget } from '@urivf/widget-test';
import { trial } from './support.mjs';

const timeout = 1_200_000;
const failure = () => {
  throw new Error('Expected failure');
};

test('a failed refresh leaves the app running', { timeout }, async (t) => {
  let refreshes = 0;
  const { view, errors, answers } = await trial(
    t,
    () =>
      new RefreshIndicator({
        onRefresh: async () => {
          refreshes++;
          throw new Error('Offline');
        },
        child: new ListView({
          children: Array.from(
            { length: 30 },
            (_, i) => new SizedBox(400, 40, new Text('Row ' + i)),
          ),
        }),
      }),
  );
  view.pointer('down', 200, 220);
  for (let y = 240; y <= 440; y += 20) {
    view.pointer('move', 200, y);
    await view.pump(16);
  }
  view.pointer('up', 200, 440);
  await view.pumpAndSettle(16, 200);
  assert.equal(refreshes, 1);
  assert.deepEqual(
    errors.map((error) => error.message),
    ['Offline'],
  );
  await answers();
});

for (const [name, build] of [
  ['build', () => new Builder(failure)],
  ['LayoutBuilder', () => new LayoutBuilder(failure)],
])
  test(`an exception in ${name} leaves the app running`, { timeout }, async (t) => {
    const subject = await trial(t, (failing) => (failing ? build() : new Text('Working')));
    await subject.answers();
    await subject.switch();
    assert.ok(subject.errors.length > 0);
    for (const error of subject.errors) assert.equal(error.message, 'Expected failure');
    await subject.answers();
    await subject.switch();
    assert.equal(subject.view.findSemantics('Working').length, 1);
    await subject.answers();
  });

test('pump throws a recovered error that nothing receives', { timeout }, async () => {
  await assert.rejects(mountWidget(new Builder(failure)), /Expected failure/);
});
