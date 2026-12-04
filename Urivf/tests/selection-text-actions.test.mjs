// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { NativeTextSelectionToolbar } from '../dist/framework/widgets/context-menu-controller.js';
import { SelectionTextActions } from '../dist/framework/widgets/selection-text-actions.js';

test('dictionary availability and sharing follow the current selection', async () => {
  const queries = new Map();
  const performed = [];
  const textActions = {
    share: true,
    hasDefinition: (text) => new Promise((resolve) => queries.set(text, resolve)),
    perform: async (action, text) => performed.push([action, text]),
  };
  const context = {
    services: { nativeSelectionContextMenu: { textSelectionUi: { textActions } } },
  };
  const owner = new SelectionTextActions();
  let selected = 'hello',
    refreshes = 0;
  const buttons = () => {
    const text = selected;
    return owner.items(
      context,
      text,
      () => selected === text,
      () => ({ x: 0, y: 0 }),
      () => owner.clear(),
      () => refreshes++,
    );
  };
  const stale = buttons();
  assert.deepEqual(
    stale.map((item) => item.type.name),
    ['share'],
  );
  selected = '안녕';
  buttons();
  queries.get('hello')(true);
  await Promise.resolve();
  assert.equal(refreshes, 0);
  stale[0].onPressed();
  assert.deepEqual(performed, []);
  queries.get(selected)(true);
  await Promise.resolve();
  assert.equal(refreshes, 1);
  const available = buttons();
  assert.deepEqual(
    available.map((item) => item.type.name),
    ['lookUp', 'share'],
  );
  available[0].onPressed();
  assert.deepEqual(performed, [['lookUp', '안녕']]);
  selected = '';
  assert.deepEqual(buttons(), []);
  assert.equal(queries.size, 2);
});

test('a host without a system menu keeps the supplied framework toolbar', () => {
  const fallback = {};
  const context = {
    services: { nativeSelectionContextMenu: { textSelectionUi: { systemMenu: false } } },
  };
  assert.equal(
    NativeTextSelectionToolbar.buttonItems(context, {}, [{ label: 'Copy' }], fallback),
    fallback,
  );
});

test('default menus follow the host preference and explicit system menus use any supported host', () => {
  const anchors = {};
  const host = { systemMenu: true, prefersSystemMenu: true };
  const context = {
    services: { nativeSelectionContextMenu: { textSelectionUi: host } },
    maybeDependOn: () => null,
  };
  const items = [
    { label: 'Second', onPressed() {} },
    { label: 'First', onPressed: null },
  ];
  const fallback = { anchors, buttonItems: items };
  const buildDefault = () => NativeTextSelectionToolbar.forDefault(context, fallback);
  const menu = buildDefault();
  assert.ok(menu instanceof NativeTextSelectionToolbar);
  assert.equal(menu.fallback, fallback);
  assert.deepEqual(menu.items, items);
  assert.equal(
    NativeTextSelectionToolbar.buttonItems(context, anchors, null, fallback, 'adaptive'),
    fallback,
  );
  host.prefersSystemMenu = false;
  assert.equal(buildDefault(), fallback);
  assert.ok(
    NativeTextSelectionToolbar.buttonItems(context, anchors, items, fallback) instanceof
      NativeTextSelectionToolbar,
  );
  host.systemMenu = false;
  host.prefersSystemMenu = true;
  assert.equal(buildDefault(), fallback);
});
