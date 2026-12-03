// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { TextLayoutBudget } from '@urivf/core/hosting/text-layout-budget';
import { admitTextLayoutResources, textLimits } from '@urivf/core/ui/text';

const label = {
  text: 'OK',
  width: 100,
  font: { id: 'font', generation: 1 },
  fontSize: 14,
  locale: 'en',
  direction: 'ltr',
  scale: 1,
};

test('many owners of one paragraph shrink optional caches and allow required text', (t) => {
  const registry = new ResourceRegistry();
  t.after(() => registry.dispose());
  const budget = new TextLayoutBudget(registry);
  const layout = { resource: registry.allocateId('paragraph'), input: label };
  budget.admit(label);
  registry.register(
    { ...layout.resource, kind: 'paragraph' },
    () => {},
    budget.registration(layout),
  );
  const owners = textLimits.resources + textLimits.pageTransitionReserve + 1;
  for (let count = 1; count < owners; count++) registry.retainInitialProducer(layout.resource);
  let reclaimed = false;
  registry.addOptionalResourceReclaimer(() => {
    reclaimed = true;
  });
  let capacity;
  const newLabel = { ...label, text: 'Open menu' };
  budget.admit(newLabel, {}, undefined, {
    limitRetention: (value) => {
      capacity = value;
    },
  });
  assert.equal(capacity, 0);
  assert.equal(reclaimed, true);
  budget.admit(label, {}, layout);
  admitTextLayoutResources([layout], () => owners, newLabel);
  admitTextLayoutResources([layout], () => owners, label, {}, layout);
});

test('shared paragraphs still charge input units and bytes per owner', () => {
  const input = { ...label, text: 'x'.repeat(textLimits.units) };
  const layout = { input };
  const owners = textLimits.producerUnits / textLimits.units;
  assert.throws(() => admitTextLayoutResources([layout], () => owners, label), /content budget/);
  admitTextLayoutResources([layout], () => owners, label, { replacing: layout });

  const shared = { input: label };
  const byteCost = JSON.stringify(label).length * 2;
  const byteLimitedOwners = Math.floor(textLimits.producerInputBytes / byteCost);
  assert.ok((byteLimitedOwners + 1) * label.text.length < textLimits.producerUnits);
  assert.throws(
    () => admitTextLayoutResources([shared], () => byteLimitedOwners, label),
    /content budget/,
  );
});

test('a full resident pool can reuse a paragraph but cannot admit a new one', () => {
  const layouts = Array.from({ length: textLimits.retainedResources }, () => ({ input: label }));
  assert.throws(() => admitTextLayoutResources(layouts, () => 0, label), /resource budget/);
  admitTextLayoutResources(layouts, () => 0, label, {}, layouts[0]);
});
