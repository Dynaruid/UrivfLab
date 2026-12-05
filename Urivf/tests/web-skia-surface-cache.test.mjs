// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSkiaSurface } from '../engine/skia-web/dist/surface.js';

for (const getter of ['public', 'native', 'unavailable']) {
  test(`WebGL parking preserves the active cache limit with the ${getter} getter`, () => {
    let limit = 123456;
    const writes = [];
    const context = {
      getResourceCacheLimitBytes: () => (getter === 'public' ? limit : undefined),
      _getResourceCacheLimitBytes: () => (getter === 'native' ? limit : undefined),
      setResourceCacheLimitBytes(bytes) {
        writes.push(bytes);
        limit = bytes;
      },
      delete() {},
    };
    const canvas = { getContext: () => ({ isContextLost: () => false }) };
    const kit = { GetWebGLContext: () => 1, MakeWebGLContext: () => context, deleteContext() {} };
    const surface = new WebSkiaSurface(kit, canvas, {});
    surface.prepare();
    assert.deepEqual(writes, []);

    limit = 98765;
    surface.park();
    surface.park();
    surface.prepare();
    assert.deepEqual(writes, getter === 'unavailable' ? [] : [0, 98765]);
    assert.equal(limit, 98765);

    surface.park();
    surface.reset(false);
    limit = 45678;
    surface.prepare();
    assert.equal(limit, 45678);
    surface.reset(false);
  });
}
