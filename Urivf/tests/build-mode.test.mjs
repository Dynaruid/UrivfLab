// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'vite';

// Bundle a consumer of the published ESM. A runtime-only mode switch can pass
// the behavior checks while still shipping the diagnostic messages and imports.
const entry = 'virtual:build-mode-test';
const consumer = `
import { FoundationBuildMode, kDebugMode } from '@urivf/core/foundation/constants';
import { describeError, invariant } from '@urivf/core/foundation/errors';
export { nearEqual } from '@urivf/core/framework/physics/utils';
export { debugCheckHasCupertinoLocalizations } from '@urivf/cupertino/debug';
export function diagnostic(error) { return kDebugMode ? describeError(error) : ''; }
export function requireValue(value) { invariant(value, 'required', 'value is required'); }
export function setMode(value) { FoundationBuildMode.mode = value; return FoundationBuildMode.mode; }
`;

for (const mode of ['debug', 'release']) {
  test('published Urivf framework in a ' + mode + ' bundle', { timeout: 1_200_000 }, async () => {
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      define: { __URIVF_BUILD_MODE__: JSON.stringify(mode) },
      build: {
        write: false,
        lib: { entry, formats: ['es'], fileName: 'test' },
        rolldownOptions: { input: entry },
      },
      plugins: [
        {
          name: 'build-mode-test-entry',
          resolveId(id) {
            if (id === entry) return '\0' + entry;
          },
          load(id) {
            if (id === '\0' + entry) return consumer;
          },
        },
      ],
    });
    const [{ code }] = [result]
      .flat()
      .flatMap(({ output }) => output)
      .filter((chunk) => chunk.type === 'chunk');
    const debug = mode === 'debug';
    for (const marker of [
      'invalid-physics-epsilon',
      'No CupertinoLocalizations found.',
      'Unprintable error',
    ])
      assert.equal(code.includes(marker), debug, marker);
    const app = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
    assert.equal(app.nearEqual(1, 1, 0), true);
    assert.throws(() => app.requireValue(false), /value is required/);
    if (debug) {
      assert.throws(() => app.nearEqual(1, 1, -1), /Epsilon must be nonnegative/);
      assert.match(app.diagnostic(new Error('sample')), /sample/);
      app.setMode('release');
      assert.equal(app.nearEqual(1, 1, -1), true);
    } else {
      assert.equal(app.nearEqual(1, 1, -1), true);
      assert.equal(app.debugCheckHasCupertinoLocalizations(null), true);
      assert.equal(app.diagnostic(new Error('sample')), '');
      assert.equal(app.setMode('debug'), 'release');
    }
  });
}
