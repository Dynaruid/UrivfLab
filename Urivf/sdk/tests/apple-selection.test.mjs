// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { appleTextSelection } from '../dist/backends/tauri-apple-selection.js';

test('Apple menu sessions apply only current actions, preserve order and fall back once', async (t) => {
  const calls = [],
    events = [],
    released = [];
  let callback = 0,
    accepts = true;
  const cancel = new AbortController();
  globalThis.window = {
    __TAURI_INTERNALS__: {
      transformCallback: () => ++callback,
      invoke: async (_command, args) => {
        calls.push(args);
        return args.request.kind === 'capabilities'
          ? { menu: true, prefersSystemMenu: true, dictionary: false, share: false }
          : accepts;
      },
    },
  };
  t.after(() => {
    cancel.abort();
    delete globalThis.window;
  });
  const create = await appleTextSelection((id) => released.push(id), cancel.signal);
  const host = create(({ x, y }) => ({ x: 2 * x, y: 2 * y }));
  assert.equal(host.prefersSystemMenu, true);
  const open = () =>
    host.createMenu(
      () => events.push('dismiss'),
      () => events.push('fallback'),
    );
  const items = ['Copy', 'App action'].map((label) => ({
    label,
    onPressed: () => events.push(label),
  }));
  const point = { x: 10, y: 20 };
  const first = open();
  first.update(point, point, items, 'first');
  await flush();
  const initial = calls.at(-1);
  assert.equal(initial.request.open, true);
  assert.equal(initial.request.selectedText, 'first');
  assert.deepEqual(initial.request.above, { x: 20, y: 40 });
  first.update({ x: 12, y: 20 }, point, items, 'first');
  await flush();
  assert.equal(calls.at(-1).request.revision, initial.request.revision);
  first.update({ x: 12, y: 20 }, point, items, 'second');
  await flush();
  assert.equal(calls.at(-1).request.selectedText, 'second');
  assert.ok(calls.at(-1).request.revision > initial.request.revision);
  first.update(point, point, items.toReversed());
  await flush();
  const update = calls.at(-1).request;
  assert.equal(update.open, false);
  assert.equal(update.selectedText, undefined);
  assert.deepEqual(
    update.items.map(({ label }) => label),
    ['App action', 'Copy'],
  );
  initial.onEvent.onmessage({ revision: initial.request.revision, index: 0 });
  assert.deepEqual(events, []);
  initial.onEvent.onmessage({ revision: update.revision, index: 0 });
  initial.onEvent.onmessage({ revision: update.revision, index: -1 });
  await flush();
  assert.deepEqual(events, ['dismiss', 'App action']);
  assert.equal(calls.at(-1).request.kind, 'closeMenu');
  accepts = false;
  const second = open();
  second.update(point, point, items);
  await flush();
  assert.deepEqual(events, ['dismiss', 'App action', 'fallback']);
  second.dispose();
  host.dispose();
  assert.equal(new Set(released).size, 2);
});
