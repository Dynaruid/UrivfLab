// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { WebSkiaLibrary } from '@urivf/skia-web/library';

test('an ignored bitmap resize falls back at the requested size and calls the size callback once', async (t) => {
  const bytes = await readFile(
    new URL('../../sample/urivf-testbed-app-3/assets/component-image.webp', import.meta.url),
  );
  const ck = await CanvasKitInit();
  const registry = new ResourceRegistry();
  const library = new WebSkiaLibrary(ck, () => assert.fail('a GPU surface is unnecessary'), {
    id: 'photo',
    generation: 1,
  });
  library.bind(registry);
  t.after(async () => {
    await library.dispose();
    registry.dispose();
  });

  let closed = 0;
  const previous = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({
    width: 960,
    height: 1440,
    close() {
      closed++;
    },
  });
  t.after(() => {
    if (previous) globalThis.createImageBitmap = previous;
    else delete globalThis.createImageBitmap;
  });
  let requests = 0;
  const codec = await library.instantiateBrowserImageCodec(bytes, {
    getTargetSize(width, height) {
      assert.deepEqual([width, height], [960, 1440]);
      requests++;
      return { width: 320 };
    },
  });
  try {
    const frame = await codec.getNextFrame();
    try {
      assert.deepEqual([requests, closed, frame.width, frame.height], [1, 1, 320, 480]);
      assert.equal((await frame.readBytes('rawRgba')).length, 320 * 480 * 4);
    } finally {
      frame.retire();
    }
  } finally {
    codec.dispose();
  }
});
