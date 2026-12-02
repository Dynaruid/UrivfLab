// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { ImageService } from '@urivf/core/hosting/images';
import { RasterizationService } from '@urivf/core/hosting/rasterization';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { ImageConfiguration } from '@urivf/core/framework/painting/image-configuration';
import { ImageProvider, MemoryImage } from '@urivf/core/framework/painting/image-provider';
import { ImageInfo, ImageStreamCompleter } from '@urivf/core/framework/painting/image-stream';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { readWebRuntime } from '../../../Urivf/sdk/tooling/contracts/src/web-runtime.mjs';
import { WebSkiaReplay } from '../../../Urivf/skia/packages/web/dist/replay.js';
import { ColorScheme } from '../dist/color-scheme.js';

const root = new URL('../../../', import.meta.url);
const timeout = 1_200_000;

async function withColors(verify) {
  const { runtime } = readWebRuntime(fileURLToPath(root));
  const ck = await CanvasKitInit({
    wasmBinary: runtime.find(({ file }) => file.id === 'canvaskit.wasm').bytes,
  });
  const resources = new ResourceRegistry();
  const library = new WebSkiaLibrary(ck, () => assert.fail('Only offscreen surfaces are used'), {
    id: 'palettes',
    generation: 1,
  });
  library.bind(resources);
  const images = new ImageService(
    resources,
    {
      createRgbaFrame: (...args) => library.createRgbaFrame(...args),
      instantiateCodec: (...args) => library.instantiateImageCodec(...args),
    },
    {
      request(callback) {
        const id = setImmediate(callback, performance.now());
        return { dispose: () => clearImmediate(id) };
      },
    },
    {
      now: () => performance.now(),
      scheduleTimer(callback, duration) {
        const id = setTimeout(callback, duration);
        return { dispose: () => clearTimeout(id) };
      },
    },
  );
  const captures = [],
    reads = [];
  const replay = new WebSkiaReplay(ck, { image: (key) => library.images.get(key) });
  const rasterizer = new RasterizationService(
    resources,
    {
      rasterize(capture, width, height) {
        captures.push([width, height]);
        const surface = ck.MakeSurface(width, height);
        assert.ok(surface);
        let bytes;
        try {
          const canvas = surface.getCanvas();
          replay.draw(canvas, capture.frame);
          bytes = canvas.readPixels(0, 0, {
            width,
            height,
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Premul,
            colorSpace: ck.ColorSpace.SRGB,
          });
          assert.ok(bytes instanceof Uint8Array);
        } finally {
          surface.dispose();
        }
        return {
          descriptor: { id: 'palette-' + captures.length, generation: 1, kind: 'image' },
          width,
          height,
          duration: 0,
          async readBytes() {
            reads.push(bytes);
            return bytes;
          },
          retire() {},
        };
      },
      dispose() {},
    },
    { bitmapCache: false },
  );
  class Frames extends ImageProvider {
    key = Symbol();
    constructor(width, height, colors) {
      super();
      Object.assign(this, { width, height, colors });
    }
    obtainKey() {
      return this.key;
    }
    loadImage() {
      const completer = new (class extends ImageStreamCompleter {})();
      queueMicrotask(() => {
        for (const color of this.colors) {
          if (completer.debugDisposed) break;
          const pixels = new Uint8Array(this.width * this.height * 4);
          for (let index = 0; index < pixels.length; index += 4) pixels.set(color, index);
          completer.setImage(
            new ImageInfo({ image: images.createRgbaImage(pixels, this.width, this.height) }),
          );
        }
      });
      return completer;
    }
  }
  const configuration = new ImageConfiguration({ images });
  try {
    await verify({ configuration, rasterizer, captures, reads, Frames });
  } finally {
    replay.dispose();
    await images.dispose();
    await rasterizer.dispose();
    await library.dispose();
  }
}

test(
  'the entire short axis of narrow palette samples contains image pixels',
  { timeout },
  async () => {
    await withColors(async ({ configuration, rasterizer, captures, reads, Frames }) => {
      const color = [200, 45, 90, 255];
      const expected = ColorScheme.fromSeed({ seedColor: 0xffc82d5a });
      for (const [width, height, sampleWidth, sampleHeight] of [
        [2048, 8, 112, 1],
        [8, 2048, 1, 112],
        [1, 1, 1, 1],
      ]) {
        const scheme = await ColorScheme.fromImageProvider({
          provider: new Frames(width, height, [color]),
          configuration,
          rasterizer,
        });
        assert.deepEqual(captures.at(-1), [sampleWidth, sampleHeight]);
        assert.deepEqual(scheme, expected);
        const pixels = reads.at(-1);
        for (let offset = 0; offset < pixels.length; offset += 4)
          assert.deepEqual([...pixels.subarray(offset, offset + 4)], color);
      }
    });
  },
);

test('one sampled frame produces the same light and dark roles', { timeout }, async () => {
  await withColors(async ({ configuration, rasterizer, captures, reads, Frames }) => {
    const bytes = readFileSync(
      new URL('sample/urivf-testbed-app-3/assets/theme/scheme-3.png', root),
    );
    const source = { provider: new MemoryImage(bytes), configuration, rasterizer };
    const light = await ColorScheme.fromImageProvider(source);
    const dark = await ColorScheme.fromImageProvider({ ...source, brightness: 'dark' });
    const roleHash = (scheme) => createHash('sha256').update(JSON.stringify(scheme)).digest('hex');
    assert.equal(
      roleHash(light),
      '3989775344f35ec2323af7d6fd39fe47edb189fc8b09fd7a632ea62f1545049d',
    );
    assert.equal(
      roleHash(dark),
      '5943f58e7b76afcceb50ba54954b968eaa4951f54789f75b6b1dea249e08c34c',
    );
    assert.deepEqual(captures, [
      [112, 111],
      [112, 111],
    ]);
    assert.equal(reads.length, 2);
    const seedColor = await ColorScheme.seedColorFromImageProvider(source);
    assert.deepEqual(captures, [
      [112, 111],
      [112, 111],
      [112, 111],
    ]);
    assert.equal(reads.length, 3);
    assert.deepEqual(ColorScheme.fromSeed({ seedColor }), light);
    assert.deepEqual(ColorScheme.fromSeed({ seedColor, brightness: 'dark' }), dark);

    const animation = new Frames(8, 8, [
      [200, 45, 90, 255],
      [17, 162, 31, 255],
    ]);
    const sameFrame = await ColorScheme.seedColorFromImageProvider({
      ...source,
      provider: animation,
    });
    assert.equal(sameFrame, 0xffc82d5a);
    assert.deepEqual(captures.at(-1), [8, 8]);
    assert.equal(reads.length, 4);
  });
});
