// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { androidTextSelection } from '../dist/backends/tauri-text-selection.js';

test(
  'Android invokes system suggestions only for their selected text and current menu',
  { timeout: 1_200_000 },
  async (t) => {
    const calls = [],
      events = [];
    let channel,
      unavailable = false;
    const cancel = new AbortController();
    globalThis.window = {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (_command, { request, onEvent }) => {
          calls.push(request);
          if (onEvent) channel = onEvent;
          if (request.kind === 'capabilities') return { menu: true, magnifier: false };
          if (request.kind === 'menu' && unavailable) throw new Error('no window');
          if (request.kind === 'queryProcessors') return { 'app/Read': 'Read aloud' };
          if (request.kind === 'processText') return { text: '' };
        },
      },
    };
    t.after(() => {
      cancel.abort();
      delete globalThis.window;
    });
    const create = await androidTextSelection(() => {}, cancel.signal);
    const host = create((point) => point);
    assert.ok(host.prefersSystemMenu && host.systemMenu);
    const [processor] = await host.processText.queryTextActions();
    assert.deepEqual([processor.id, processor.label], ['app/Read', 'Read aloud']);
    assert.equal(await host.processText.processTextAction(processor.id, 'selected', false), '');
    await host.textActions.perform('share', 'selected', { x: 0, y: 0 });
    assert.deepEqual(calls.at(-1), { kind: 'share', text: 'selected' });

    const open = () =>
      host.createMenu(
        () => events.push('dismiss'),
        () => events.push('fallback'),
      );
    const menu = open(),
      point = { x: 10, y: 20 };
    const actions = [{ label: 'Copy', onPressed: () => events.push('copy') }];
    menu.update(point, point, actions, 'one');
    await flush();
    const first = calls.at(-1);
    menu.update(point, point, actions, 'two');
    await flush();
    const second = calls.at(-1);
    assert.ok(second.revision > first.revision);
    channel.onmessage({ owner: first.owner, revision: first.revision, smartIndex: 0 });
    await flush();
    assert.equal(calls.at(-1), second);
    channel.onmessage({ owner: second.owner, revision: second.revision, smartIndex: 1 });
    await flush();
    assert.equal(calls.at(-1).kind, 'smartAction');
    assert.equal(calls.at(-1).index, 1);
    menu.update(point, point, actions);
    await flush();
    assert.equal(calls.at(-1).selectedText, undefined);
    channel.onmessage({ owner: first.owner, revision: calls.at(-1).revision, index: 0 });
    await flush();
    assert.deepEqual(events, ['dismiss', 'copy']);
    unavailable = true;
    const logged = t.mock.method(console, 'error', () => {});
    open().update(point, point, actions);
    await flush();
    assert.deepEqual(events, ['dismiss', 'copy', 'fallback']);
    assert.equal(logged.mock.callCount(), 1);
  },
);
