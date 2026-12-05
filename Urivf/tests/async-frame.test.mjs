// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { AppSession } from '@urivf/core/hosting/runtime';

function host() {
  const ticks = new Set(),
    builds = [],
    moves = [],
    submissions = [];
  const clock = {
    request(tick) {
      ticks.add(tick);
      return { dispose: () => ticks.delete(tick) };
    },
  };
  let valid = true,
    credit = true;
  const app = new AppSession(
    {
      createView(ctx) {
        return {
          build({ token }) {
            const result = Promise.withResolvers();
            builds.push({ result, token });
            valid = true;
            return result.promise;
          },
          pointer(event) {
            moves.push(event.timestamp);
            valid = false;
            ctx.requestFrame();
          },
          canSubmitPreparedFrame: () => valid,
          shouldSubmitFrame: () => valid,
          dispose() {},
        };
      },
    },
    clock,
  );
  const view = app.attach({
    id: 'test',
    generation: 1,
    services: {},
    ownership: 'borrowed',
    metrics: {
      logicalWidth: 100,
      logicalHeight: 80,
      physicalWidth: 100,
      physicalHeight: 80,
      scale: 1,
      viewportGeneration: 1,
      rendererGeneration: 1,
      nativeContextGeneration: null,
      nativeSurfaceGeneration: null,
    },
    renderer: {
      capabilities: { notifications: 'unavailable' },
      singleSubmissionPerTick: true,
      canBuildFrame: () => credit,
      updateMetrics() {},
      submit(frame, lease) {
        if (!credit) return { status: 'rejected', reason: 'busy' };
        submissions.push(frame.token.sequence);
        lease.transfer();
        lease.returnBy('renderer');
        return { status: 'accepted', submission: frame.token.sequence };
      },
    },
  });
  const tick = () => {
    assert.equal(ticks.size, 1);
    const [callback] = ticks;
    ticks.delete(callback);
    callback();
  };
  const move = (timestamp) => ({
    kind: 'move',
    device: 'touch',
    pointer: 1,
    buttons: 1,
    x: timestamp,
    y: 1,
    timestamp,
    viewportGeneration: 1,
  });
  const finish = async () => {
    builds.at(-1).result.resolve([]);
    await settle();
  };
  return {
    app,
    view,
    builds,
    submissions,
    moves,
    move,
    tick,
    ticks,
    finish,
    credit: (value) => {
      credit = value;
    },
  };
}

test('motion wakes during pending layout and a continuous drag allows a recovery frame to reach the display', async () => {
  const h = host();
  try {
    h.view.requestFrame();
    h.tick();
    h.view.queuePointer(h.move(1));
    h.tick();
    assert.deepEqual(h.moves, [1]);
    assert.equal(h.builds.length, 1);
    assert.equal(h.ticks.size, 0);
    await h.finish();
    assert.deepEqual(h.submissions, []);
    h.tick();
    h.view.dispatchPointer(h.move(2));
    assert.deepEqual(h.moves, [1]);
    await h.finish();
    assert.deepEqual(h.submissions, [2]);
    h.tick();
    assert.deepEqual(h.moves, [1, 2]);
  } finally {
    if (h.builds.length) await h.finish();
    await h.app.dispose();
  }
});

test('an asynchronous animation submits on completion and keeps its frame across GPU backpressure', async () => {
  const h = host();
  try {
    h.view.requestFrame();
    h.tick();
    h.view.requestFrame();
    await h.finish();
    assert.deepEqual(h.submissions, [1]);
    h.tick();
    h.view.requestFrame();
    h.credit(false);
    await h.finish();
    assert.deepEqual(h.submissions, [1]);
    h.credit(true);
    h.tick();
    assert.deepEqual(h.submissions, [1, 2]);
    assert.equal(h.builds.length, 2);
  } finally {
    await h.app.dispose();
  }
});
