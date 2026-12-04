// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { prefersDomSelection } from '@urivf/core/hosting/interaction';
import { setSelectionColors } from '../dist/backends/browser/selection-css.js';

test('selection colors and observers preserve DOM ownership', () => {
  assert.ok(prefersDomSelection({ selectionColor: 0xff29465c, onSelectionChanged() {} }));
  assert.ok(
    prefersDomSelection({
      contextMenuBuilder: undefined,
      selectionControls: null,
      magnifierConfiguration: null,
    }),
  );
  for (const options of [
    { selectionInteractionMode: 'framework' },
    { contextMenuBuilder: null },
    { contextMenuBuilder() {} },
    { magnifierConfiguration: {} },
    { selectionControls: {} },
  ])
    assert.equal(prefersDomSelection(options), false);
});

test('theme updates preserve ARGB alpha and keep selected glyphs legible', () => {
  const properties = new Map();
  const element = {
    style: {
      setProperty: (name, value) => properties.set(name, value),
      removeProperty: (name) => properties.delete(name),
    },
  };
  const colors = () => [
    properties.get('--urivf-selection-background'),
    properties.get('--urivf-selection-foreground'),
  ];
  setSelectionColors(element, 0x66336699, 0xff492123);
  assert.deepEqual(colors(), ['#33669966', '#492123ff']);
  setSelectionColors(element, 0xff29465c, 0xff000000);
  assert.deepEqual(colors(), ['#29465cff', '#ffffffff']);
  setSelectionColors(element, 0xffffd980, 0xffffffff);
  assert.deepEqual(colors(), ['#ffd980ff', '#000000ff']);
  setSelectionColors(element, null, 0xff000000);
  assert.equal(properties.size, 0);
});
