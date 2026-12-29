// SPDX-License-Identifier: BSD-3-Clause
// The checks computed in this realm must equal their Rust commands bit for bit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { webTaffyEngine } from '@urivf/core/hosting/taffy-web';
import * as wire from '@urivf/core/hosting/taffy.generated';
import { testLayoutSession } from './taffy-test-session.mjs';

const engine = webTaffyEngine(
  new WebAssembly.Module(
    fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
  ),
);
let generation = 0;
/** The Rust command's reply, or its failure. */
function rust(name, input) {
  const next = ++generation;
  let packet;
  try {
    packet = wire['encode_' + name](input, next);
  } catch (error) {
    return { thrown: error.constructor.name };
  }
  try {
    return { value: wire['decode_' + name](engine.call(name, packet), next) };
  } catch {
    return { thrown: 'Error' };
  }
}
function local(run, input) {
  try {
    return { value: run(input) };
  } catch (error) {
    return { thrown: error.constructor.name };
  }
}
/** Every number bit for bit: -0 differs from 0. */
function identical(actual, expected, context) {
  assert.deepEqual(Object.keys(actual), Object.keys(expected), context);
  for (const key of Object.keys(expected)) {
    const a = actual[key],
      e = expected[key];
    if (e && typeof e === 'object') identical(a, e, context);
    else assert.ok(Object.is(a, e), context + ': ' + key + ' is ' + a + ', the engine has ' + e);
  }
}

// A fixed sequence keeps a failure reproducible.
let seed = 0x2f6e2b1;
function random() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 0x100000000;
}
const special = [0, -0, 1, -1, 0.5, 100, 1e-320, 5e-324, 1e308, Infinity, -Infinity, 360.5, 1400];
const number = () =>
  random() < 0.55
    ? special[Math.floor(random() * special.length)]
    : (random() - 0.2) * 10 ** Math.floor(random() * 6);
const pick = (...values) => values[Math.floor(random() * values.length)];
function bounds() {
  // Mostly ordered intervals, as layout produces. Some are deliberately invalid.
  const [a, b, c, d] = [number(), number(), number(), number()];
  return random() < 0.7
    ? {
        min_width: Math.min(a, b),
        max_width: Math.max(a, b),
        min_height: Math.min(c, d),
        max_height: Math.max(c, d),
      }
    : { min_width: a, max_width: b, min_height: c, max_height: d };
}
const size = () => ({ width: number(), height: number() });
const record = () => ({
  direction: pick(0, 1, 2, 3, 4, 7),
  growth: pick(0, 1, 2),
  user: pick(0, 1, 2, 3),
  cross_direction: pick(0, 1, 2, 3, 5),
  scroll: number(),
  preceding: number(),
  overlap: number(),
  paint: number(),
  cross: number(),
  viewport: number(),
  cache: number(),
  origin: number(),
});
/** Often the same record again, sometimes with one changed or sign-flipped field. */
function previous(current) {
  const roll = random();
  if (roll < 0.2) return null;
  const copy = { ...current };
  if (roll < 0.5) return copy;
  const keys = Object.keys(copy),
    key = keys[Math.floor(random() * keys.length)];
  if (roll < 0.7 && copy[key] === 0) copy[key] = Object.is(copy[key], -0) ? 0 : -0;
  else if (Number.isInteger(copy[key]) && copy[key] >= 0 && copy[key] < 8) copy[key] = pick(0, 1);
  else copy[key] = number();
  return copy;
}

const session = testLayoutSession();
const cases = {
  compare_box: {
    method: 'compareBox',
    input() {
      const current = bounds();
      return { current, previous: previous(current) };
    },
  },
  compare_sliver: {
    method: 'compareSliver',
    input() {
      const current = record();
      return { current, previous: previous(current), debug: random() < 0.5 };
    },
  },
  measured_size: { method: 'measuredSize', input: () => ({ bounds: bounds(), natural: size() }) },
  delegate_size: { method: 'delegateSize', input: () => ({ bounds: bounds(), natural: size() }) },
};
for (const [name, { method, input }] of Object.entries(cases))
  test(name + ' in this realm equals the Rust command on random inputs', () => {
    let values = 0,
      failures = 0;
    for (let i = 0; i < 20000; i++) {
      const q = input();
      const expected = rust(name, q),
        actual = local(session[method], q);
      const context = name + ' ' + JSON.stringify(q, (_k, v) => (Object.is(v, -0) ? '-0' : v));
      assert.equal(actual.thrown !== undefined, expected.thrown !== undefined, context);
      if (expected.thrown) failures++;
      else {
        identical(actual.value, expected.value, context);
        values++;
      }
    }
    // Both the accepted and, where the command has one, the rejected side were exercised.
    assert.ok(values > 1000, name + ' accepted ' + values);
    if (name.endsWith('_size')) assert.ok(failures > 1000, name + ' rejected ' + failures);
  });

test('the local checks reject what the packet codec rejects', () => {
  const b = { min_width: 0, max_width: 10, min_height: 0, max_height: 10 };
  for (const [name, { method }] of Object.entries(cases)) {
    const inputs =
      name === 'compare_box'
        ? [{ current: { ...b, max_width: NaN }, previous: null }]
        : name === 'compare_sliver'
          ? [
              { current: { ...record(), overlap: NaN }, previous: null, debug: false },
              { current: { ...record(), direction: 1.5 }, previous: null, debug: false },
              { current: { ...record(), growth: -1 }, previous: null, debug: false },
              { current: record(), previous: null, debug: 1 },
            ]
          : [
              { bounds: b, natural: { width: NaN, height: 1 } },
              { bounds: { ...b, min_height: '0' }, natural: { width: 1, height: 1 } },
            ];
    for (const q of inputs) {
      const expected = rust(name, q),
        actual = local(session[method], q);
      assert.ok(expected.thrown, name + ' engine accepted ' + JSON.stringify(q));
      assert.equal(actual.thrown, expected.thrown, name + ' ' + JSON.stringify(q));
    }
  }
});

test('a closed session rejects a local check', () => {
  const closed = testLayoutSession();
  closed.close();
  const b = { min_width: 0, max_width: 10, min_height: 0, max_height: 10 };
  assert.throws(() => closed.compareBox({ current: b, previous: null }), /closed/);
});
