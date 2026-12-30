// SPDX-License-Identifier: BSD-3-Clause
// What a view of a Wasm renderer holds apart from its surfaces: images, image codecs, captures
// and path queries, against each built module. Nothing here needs CanvasKit or a GPU.
import assert from 'node:assert/strict';
import { RasterizationService } from '@urivf/core/hosting/rasterization';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { freezeFrame, resourceKey } from '@urivf/core/ui/frame';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { Rect } from '@urivf/core/ui/rect';
import { RRect } from '@urivf/core/ui/rrect';
import { EngineViewResources } from '../sdk/dist/backends/browser/engine/resources.js';
import { engineTest, testImage } from './engine-node-runtime.mjs';

const owner = Object.freeze({ id: 'engine-resources', generation: 1 });
const metrics = Object.freeze({
  logicalWidth: 40,
  logicalHeight: 20,
  physicalWidth: 40,
  physicalHeight: 20,
  scale: 1,
  viewportGeneration: 1,
  rendererGeneration: 1,
  nativeContextGeneration: null,
  nativeSurfaceGeneration: null,
});
async function open(t, { engine, runtime }, options) {
  const module = await runtime();
  const resources = new EngineViewResources(engine, owner, () => module.openResources(), options);
  const retired = [];
  resources.setRetirementListener((key) => retired.push(key));
  t.after(() => resources.dispose());
  return { resources, retired };
}

const pixel = ({ width, pixels }, x, y) =>
  Array.from(pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));
function near(actual, expected, tolerance, what) {
  actual.forEach((value, index) =>
    assert.ok(
      Math.abs(value - expected[index]) <= tolerance,
      `${what}: ${actual} is not within ${tolerance} of ${expected}`,
    ),
  );
}
const moduleError = (renderer, stage) => (error) => {
  assert.equal(error.name, renderer.errorName, String(error));
  assert.equal(error.stage, stage, String(error));
  return true;
};
const empty = { images: 0, bytes: 0, codecBytes: 0 };

engineTest('still PNG, JPEG and WebP images decode to premultiplied sRGB', async (t, renderer) => {
  const { resources, retired } = await open(t, renderer);
  for (const [name, tolerance, corner] of [
    ['quad.png', 0, [128, 128, 128, 128]],
    ['quad.webp', 0, [128, 128, 128, 128]],
    ['quad.jpg', 6, [255, 255, 255, 255]],
  ]) {
    const codec = resources.instantiateCodec(testImage(name));
    assert.equal(codec.then, undefined, 'Node has no browser decoder, so the module decodes');
    assert.deepEqual([codec.frameCount, codec.repetitionCount], [1, 0]);
    assert.equal(resources.stats.codecBytes, 8 * 6 * 4);
    const frame = codec.getNextFrame();
    assert.deepEqual(
      [frame.width, frame.height, frame.duration, frame.descriptor.kind],
      [8, 6, 0, 'image'],
    );
    const image = resources.imagePixels(frame.descriptor);
    assert.deepEqual([image.width, image.height], [8, 6]);
    near(pixel(image, 1, 1), [255, 0, 0, 255], tolerance, name);
    near(pixel(image, 6, 1), [0, 255, 0, 255], tolerance, name);
    near(pixel(image, 1, 4), [0, 0, 255, 255], tolerance, name);
    // White at half alpha is kept multiplied by its alpha.
    near(pixel(image, 6, 4), corner, tolerance, name);
    // A still gives its picture again each time it is asked.
    const again = codec.getNextFrame();
    assert.notEqual(resourceKey(again.descriptor), resourceKey(frame.descriptor));
    assert.equal(resources.stats.images, 2);
    codec.dispose();
    codec.dispose();
    assert.throws(() => codec.getNextFrame(), /codec disposed/);
    // A frame outlives its codec, and retires once.
    assert.deepEqual(pixel(resources.imagePixels(again.descriptor), 1, 1), pixel(image, 1, 1));
    frame.retire();
    frame.retire();
    again.retire();
  }
  assert.equal(retired.length, 6);
  assert.equal(new Set(retired).size, 6);
  assert.deepEqual(resources.stats, empty);
});

engineTest(
  'a declared image asset decodes at once into the resource its descriptor names',
  async (t, renderer) => {
    const { resources, retired } = await open(t, renderer);
    const asset = { id: 'assets/quad.png', kind: 'image', sha256: 'abc' };
    const decoded = resources.decode(asset, testImage('quad.png'));
    assert.deepEqual(decoded.descriptor, {
      id: 'assets/quad.png',
      generation: 1,
      kind: 'image',
      asset: { id: 'assets/quad.png', kind: 'image', sha256: 'abc' },
    });
    assert.equal(resources.has(decoded.descriptor), true);
    assert.deepEqual(pixel(resources.imagePixels(decoded.descriptor), 6, 4), [128, 128, 128, 128]);
    assert.throws(() => resources.decode(asset, testImage('quad.png')), /Duplicate web resource/);
    // What a surface registers the image from: the store's pixels, by identity.
    const source = resources.source(decoded.descriptor);
    assert.deepEqual([source.kind, source.bytes], ['stored', 8 * 6 * 4]);
    assert.deepEqual(
      Array.from(source.resources.imagePixels(source.stored).subarray(0, 4)),
      [255, 0, 0, 255],
    );

    // The picture stands upright as its EXIF orientation says, and an animation gives its
    // first frame.
    const turned = resources.decode(
      { id: 'turned', kind: 'image', sha256: '' },
      testImage('turned.jpg'),
    );
    const upright = resources.imagePixels(turned.descriptor);
    assert.deepEqual([upright.width, upright.height], [6, 8]);
    near(pixel(upright, 4, 1), [255, 0, 0, 255], 6, 'turned.jpg');
    const first = resources.decode(
      { id: 'frames', kind: 'image', sha256: '' },
      testImage('frames.gif'),
    );
    assert.deepEqual(pixel(resources.imagePixels(first.descriptor), 3, 3), [255, 0, 0, 255]);

    for (const each of [decoded, turned, first]) {
      each.retire();
      each.retire();
    }
    assert.deepEqual(
      retired,
      ['assets/quad.png', 'turned', 'frames'].map((id) => resourceKey({ id, generation: 1 })),
    );
    assert.throws(() => resources.imagePixels(decoded.descriptor), /image retired/);
    assert.deepEqual(resources.stats, empty);
  },
);

engineTest(
  'a codec resizes its frames to the target size with a linear filter',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    const half = resources.instantiateCodec(testImage('quad.png'), {
      targetWidth: 4,
      targetHeight: 3,
    });
    const small = half.getNextFrame();
    assert.deepEqual([small.width, small.height], [4, 3]);
    const image = resources.imagePixels(small.descriptor);
    assert.equal(image.pixels.length, 4 * 3 * 4);
    assert.deepEqual(pixel(image, 0, 0), [255, 0, 0, 255]);
    assert.deepEqual(pixel(image, 3, 0), [0, 255, 0, 255]);
    assert.deepEqual(pixel(image, 0, 2), [0, 0, 255, 255]);
    assert.deepEqual(pixel(image, 3, 2), [128, 128, 128, 128]);
    // The codec is charged for the picture at its own size, the frame for what it keeps.
    assert.deepEqual(resources.stats, { images: 1, bytes: 4 * 3 * 4, codecBytes: 8 * 6 * 4 });

    const asked = [];
    const doubled = resources.instantiateCodec(testImage('quad.jpg'), {
      getTargetSize(width, height) {
        asked.push([width, height]);
        return { width: width * 2, height: height * 2 };
      },
    });
    const large = doubled.getNextFrame();
    assert.deepEqual(asked, [[8, 6]]);
    assert.deepEqual([large.width, large.height], [16, 12]);
    near(pixel(resources.imagePixels(large.descriptor), 2, 2), [255, 0, 0, 255], 6, 'doubled');

    // A target no image may have fails before anything is kept for the codec.
    assert.throws(() => resources.instantiateCodec(testImage('quad.png'), { targetWidth: 0 }));
    for (const each of [half, doubled]) each.dispose();
    for (const each of [small, large]) each.retire();
    assert.deepEqual(resources.stats, empty);
  },
);

engineTest(
  'animated GIF and WebP give frames, durations and repetitions, and start over',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    for (const [name, repetitions] of [
      ['frames.gif', 2],
      // A GIF without a loop extension plays once.
      ['once.gif', 0],
      // A WebP that loops three times plays again twice.
      ['frames.webp', 2],
    ]) {
      const codec = resources.instantiateCodec(testImage(name));
      assert.deepEqual([codec.frameCount, codec.repetitionCount], [3, repetitions], name);
      // An animation keeps its canvas and the frame before, besides the frame it gives.
      assert.equal(resources.stats.codecBytes, 8 * 6 * 4 * 3);
      const frames = [];
      for (let run = 0; run < 2; run++)
        for (const [color, duration] of [
          [[255, 0, 0, 255], 100],
          [[0, 255, 0, 255], 200],
          [[0, 0, 255, 255], 300],
        ]) {
          const frame = codec.getNextFrame();
          assert.deepEqual([frame.width, frame.height, frame.duration], [8, 6, duration], name);
          assert.deepEqual(pixel(resources.imagePixels(frame.descriptor), 3, 3), color, name);
          frames.push(frame);
        }
      codec.dispose();
      for (const frame of frames) frame.retire();
    }
    const sized = resources.instantiateCodec(testImage('frames.gif'), {
      targetWidth: 2,
      targetHeight: 2,
    });
    const frame = sized.getNextFrame();
    assert.deepEqual([frame.width, frame.height, frame.duration], [2, 2, 100]);
    sized.dispose();
    frame.retire();
    assert.deepEqual(resources.stats, empty);
  },
);

engineTest(
  'input that is no image, cut short or past the limits fails and keeps nothing',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    assert.throws(
      () => resources.instantiateCodec(new Uint8Array(0)),
      moduleError(renderer, 'image-decode'),
    );
    assert.throws(
      () => resources.instantiateCodec(new TextEncoder().encode('not an image at all')),
      moduleError(renderer, 'image-decode'),
    );
    assert.throws(
      () =>
        resources.decode(
          { id: 'broken', kind: 'image', sha256: '' },
          new TextEncoder().encode('not an image at all'),
        ),
      moduleError(renderer, 'image-decode'),
    );
    // The header of a file cut short still reads; its frame does not.
    const cut = resources.instantiateCodec(testImage('cut.png'));
    assert.throws(() => cut.getNextFrame(), moduleError(renderer, 'image-decode'));
    assert.throws(
      () => resources.decode({ id: 'cut', kind: 'image', sha256: '' }, testImage('cut.png')),
      moduleError(renderer, 'image-decode'),
    );
    cut.dispose();
    // An animation cut short gives the frames it holds whole, then fails.
    const gif = testImage('frames.gif');
    const short = resources.instantiateCodec(gif.subarray(0, gif.length / 2));
    assert.ok(short.frameCount < 3);
    short.dispose();
    // Pixels of a size no image may have are refused by the store.
    assert.throws(() => resources.createRgbaFrame(new Uint8Array(8193 * 4), 8193, 1));
    assert.throws(() => resources.createRgbaFrame(new Uint8Array(4), 2, 1));
    assert.equal(resources.has({ id: 'cut', generation: 1 }), false);
    assert.deepEqual(resources.stats, empty);
  },
);

engineTest(
  'a view holds at most 1024 images, and closing lets go of codecs and pixels',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    const frames = [];
    for (let index = 0; index < 1024; index++)
      frames.push(resources.createRgbaFrame(new Uint8Array([index & 255, 0, 0, 255]), 1, 1));
    assert.throws(
      () => resources.createRgbaFrame(new Uint8Array(4), 1, 1),
      /image count or byte budget/,
    );
    frames.pop().retire();
    const codec = resources.instantiateCodec(testImage('quad.png'));
    frames.push(codec.getNextFrame());
    assert.throws(() => codec.getNextFrame(), /image count or byte budget/);
    assert.equal(resources.stats.images, 1024);

    resources.dispose();
    assert.deepEqual(resources.stats, empty);
    assert.throws(() => codec.getNextFrame(), /codec disposed/);
    assert.throws(() => resources.createRgbaFrame(new Uint8Array(4), 1, 1), /closed/);
    // Frames still held retire through their owner, after the store closed, without a fault.
    for (const frame of frames) frame.retire();
    codec.dispose();
  },
);

engineTest('an image reads back in every byte format', async (t, renderer) => {
  const { resources } = await open(t, renderer);
  const frame = resources.createRgbaFrame(
    new Uint8Array([255, 0, 0, 128, 0, 255, 0, 255, 10, 20, 30, 0, 64, 128, 255, 255]),
    2,
    2,
  );
  const premultiplied = [128, 0, 0, 128, 0, 255, 0, 255, 0, 0, 0, 0, 64, 128, 255, 255];
  assert.deepEqual(Array.from(await frame.readBytes('rawRgba')), premultiplied);
  assert.deepEqual(Array.from(await frame.readBytes('rawUnmodified')), premultiplied);
  assert.deepEqual(
    Array.from(await frame.readBytes('rawStraightRgba')),
    [255, 0, 0, 128, 0, 255, 0, 255, 0, 0, 0, 0, 64, 128, 255, 255],
  );
  const floats = await frame.readBytes('rawExtendedRgba128');
  assert.equal(floats.byteLength, 2 * 2 * 16);
  const values = Array.from(new Float32Array(floats.buffer, floats.byteOffset, 16));
  near(
    values,
    [1, 0, 0, 128 / 255, 0, 1, 0, 1, 0, 0, 0, 0, 64 / 255, 128 / 255, 1, 1],
    1e-6,
    'floats',
  );
  // The PNG holds straight alpha; decoding it gives the stored pixels again.
  const png = await frame.readBytes('png');
  assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  const codec = resources.instantiateCodec(png);
  const decoded = codec.getNextFrame();
  assert.deepEqual(Array.from(resources.imagePixels(decoded.descriptor).pixels), premultiplied);
  codec.dispose();
  decoded.retire();
  frame.retire();
  await assert.rejects(frame.readBytes('rawRgba'), /image retired/);
});

/** Browser decoders that decode when the test says so, into one straight colour a frame. */
function stubBrowserDecoders(t, { types = ['image/gif', 'image/png'], frames } = {}) {
  const pending = [],
    inits = [];
  const colors = [
    [255, 0, 0, 128],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
  ];
  class VideoFrame {
    allocationSize(options) {
      void options.format;
      void options.colorSpace;
      return 4;
    }
    close() {}
  }
  class ImageDecoder {
    static isTypeSupported = async (type) => types.includes(type);
    completed = Promise.resolve();
    constructor(init) {
      // Before its first image the backend decodes a 1x1 PNG, to see that alpha stays
      // straight; the PNG header holds the width.
      this.probe = init.type === 'image/png' && init.data[19] === 1;
      if (!this.probe) inits.push(init);
      this.tracks = {
        ready: Promise.resolve(),
        selectedTrack: {
          frameCount: this.probe ? 1 : (frames ?? (init.type === 'image/gif' ? 3 : 1)),
        },
      };
    }
    decode({ frameIndex, completeFramesOnly }) {
      assert.equal(completeFramesOnly, true);
      if (this.probe)
        return Promise.resolve({
          complete: true,
          image: {
            displayWidth: 1,
            displayHeight: 1,
            copyTo: async (pixels) => pixels.set([64, 128, 255, 128]),
            close() {},
          },
        });
      return new Promise((resolve, reject) =>
        pending.push({
          frameIndex,
          reject,
          resolve: () =>
            resolve({
              complete: true,
              image: {
                displayWidth: 8,
                displayHeight: 6,
                async copyTo(pixels, { format, colorSpace }) {
                  assert.deepEqual([format, colorSpace], ['RGBA', 'srgb']);
                  for (let at = 0; at < pixels.length; at += 4) pixels.set(colors[frameIndex], at);
                },
                close() {},
              },
            }),
        }),
      );
    }
    close() {
      this.closed = true;
      for (const each of pending.splice(0)) each.reject(new Error('The decoder was closed'));
    }
  }
  Object.assign(globalThis, { ImageDecoder, VideoFrame });
  t.after(() => {
    delete globalThis.ImageDecoder;
    delete globalThis.VideoFrame;
  });
  return { pending, inits };
}

engineTest(
  "the browser's decoder gives frames where it has one, under the module's header",
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    const { pending, inits } = stubBrowserDecoders(t);
    const codec = await resources.instantiateCodec(testImage('frames.gif'), {
      targetWidth: 4,
      targetHeight: 3,
    });
    // Frame count, repetitions and durations are the module's, whatever browser decodes.
    assert.deepEqual([codec.frameCount, codec.repetitionCount], [3, 2]);
    assert.deepEqual([inits[0].type, inits[0].premultiplyAlpha], ['image/gif', 'none']);
    const decoded = [];
    for (const [index, color, duration] of [
      // Straight alpha from the browser is multiplied as every other image is.
      [0, [128, 0, 0, 128], 100],
      [1, [0, 255, 0, 255], 200],
      [2, [0, 0, 255, 255], 300],
      // After the last frame the first follows.
      [0, [128, 0, 0, 128], 100],
    ]) {
      const next = codec.getNextFrame();
      assert.equal(pending.at(-1).frameIndex, index);
      pending.pop().resolve();
      const frame = await next;
      assert.deepEqual([frame.width, frame.height, frame.duration], [4, 3, duration]);
      assert.deepEqual(pixel(resources.imagePixels(frame.descriptor), 2, 1), color);
      decoded.push(frame);
    }

    // Cancelled while the browser decodes: the decode stops and nothing of the frame is kept.
    const cancelled = codec.getNextFrame();
    codec.dispose();
    await assert.rejects(cancelled, /decoder was closed/);
    assert.equal(inits[0].data.length > 0, true);
    // Cancelled after the browser answered but before the pixels were kept.
    const late = await resources.instantiateCodec(testImage('quad.png'));
    const racing = late.getNextFrame();
    pending.pop().resolve();
    late.dispose();
    await assert.rejects(racing, /codec disposed/);
    assert.equal(resources.stats.images, decoded.length);
    for (const frame of decoded) frame.retire();
    assert.deepEqual(resources.stats, empty);
  },
);

engineTest(
  'the module decodes what the browser cannot, or reads differently',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    const { inits } = stubBrowserDecoders(t, { types: ['image/gif', 'image/jpeg'], frames: 5 });
    const check = async (codec, size) => {
      const frame = await codec.getNextFrame();
      assert.deepEqual([frame.width, frame.height], size);
      codec.dispose();
      frame.retire();
    };
    // No browser decoder for the type.
    await check(await resources.instantiateCodec(testImage('quad.webp')), [8, 6]);
    assert.equal(inits.length, 0);
    // The browser counts other frames than the header.
    await check(await resources.instantiateCodec(testImage('frames.gif')), [8, 6]);
    assert.equal(inits.length, 1);
    // A picture stored turned is stood upright by the module, without asking the browser.
    const turned = resources.instantiateCodec(testImage('turned.jpg'));
    assert.equal(turned.then, undefined);
    await check(turned, [6, 8]);
    assert.equal(inits.length, 1);

    // A view may keep to the module for every image.
    const { resources: own } = await open(t, renderer, { browserDecoders: false });
    const codec = own.instantiateCodec(testImage('frames.gif'));
    assert.equal(codec.then, undefined);
    await check(codec, [8, 6]);
    assert.deepEqual(resources.stats, empty);
  },
);

engineTest(
  'a path query follows the fill rule, closes open contours and follows curves',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    const contains = (path, x, y) => resources.paths.contains(path.snapshot(), { x, y });

    // Two rectangles wound the same way: the inner one is a hole only under even-odd.
    const nested = new Path();
    nested.addRect(Rect.fromLTWH(0, 0, 30, 30));
    nested.addRect(Rect.fromLTWH(10, 10, 10, 10));
    assert.equal(contains(nested, 15, 15), true);
    assert.equal(contains(nested, 5, 5), true);
    assert.equal(contains(nested, 35, 5), false);
    nested.fillType = 'evenOdd';
    assert.equal(contains(nested, 15, 15), false);
    assert.equal(contains(nested, 5, 5), true);
    // A contour wound the other way is a hole under both rules.
    const ring = new Path();
    ring.addRect(Rect.fromLTWH(0, 0, 30, 30));
    ring.moveTo(10, 10);
    ring.lineTo(10, 20);
    ring.lineTo(20, 20);
    ring.lineTo(20, 10);
    ring.close();
    assert.equal(contains(ring, 15, 15), false);
    assert.equal(contains(ring, 25, 15), true);

    // A contour left open fills as if it were closed.
    const open3 = new Path();
    open3.moveTo(0, 0);
    open3.lineTo(20, 0);
    open3.lineTo(0, 20);
    assert.equal(contains(open3, 5, 5), true);
    assert.equal(contains(open3, 15, 15), false);
    // A point on the outline counts as covered.
    assert.equal(contains(open3, 10, 0), true);
    assert.equal(contains(open3, 10, 10), true);

    // Curves: just inside and just outside each boundary.
    const oval = new Path();
    oval.addOval(Rect.fromLTWH(0, 0, 40, 20));
    assert.equal(contains(oval, 20, 10), true);
    assert.equal(contains(oval, 39.5, 10), true);
    assert.equal(contains(oval, 40.5, 10), false);
    // The corner of the bounding box lies outside the ellipse.
    assert.equal(contains(oval, 3, 2), false);
    assert.equal(contains(oval, 7, 4), true);

    const quad = new Path();
    quad.moveTo(0, 0);
    quad.quadraticBezierTo(20, 40, 40, 0);
    quad.close();
    // The curve reaches half way to its control point.
    assert.equal(contains(quad, 20, 19.5), true);
    assert.equal(contains(quad, 20, 20.5), false);

    const cubic = new Path();
    cubic.moveTo(0, 0);
    cubic.cubicTo(0, 40, 40, 40, 40, 0);
    cubic.close();
    // At its middle the curve reaches three quarters of the way to its control points.
    assert.equal(contains(cubic, 20, 29.5), true);
    assert.equal(contains(cubic, 20, 30.5), false);

    const conic = new Path();
    conic.moveTo(20, 0);
    conic.conicTo(20, 20, 0, 20, Math.SQRT1_2);
    conic.lineTo(0, 0);
    conic.close();
    // That weight draws a quarter circle of radius 20 about the origin.
    assert.equal(contains(conic, 14, 14), true);
    assert.equal(contains(conic, 14.3, 14.3), false);

    const rounded = new Path();
    rounded.addRRect(RRect.fromRectXY(Rect.fromLTWH(0, 0, 40, 40), 10, 10));
    assert.equal(contains(rounded, 20, 1), true);
    assert.equal(contains(rounded, 1, 1), false);
    assert.equal(contains(rounded, 3.5, 3.5), true);
    assert.equal(contains(rounded, 2.5, 2.5), false);

    assert.equal(contains(new Path(), 0, 0), false);
    assert.throws(() => contains(oval, Number.NaN, 0), /must be finite/);
  },
);

/** A registry and a recording that count what a capture keeps of them. */
function captureOwners() {
  const held = { leases: 0, returned: 0, retained: 0, disposed: 0, ids: 0 };
  const frame = freezeFrame({ owner, sequence: 1, metrics }, [
    { op: 'rect', rect: { x: 0, y: 0, width: 20, height: 20 }, color: 0xffff0000 },
  ]);
  const registry = {
    allocateId: (prefix) => ({ id: `${prefix}:${++held.ids}`, generation: 1 }),
    isRetained: () => false,
    acquire() {
      held.leases++;
      let returned = false;
      return {
        returnBy(holder) {
          assert.equal(holder, 'caller');
          assert.equal(returned, false, 'a lease returns once');
          returned = true;
          held.returned++;
        },
      };
    },
  };
  const capture = {
    frame,
    retain() {
      held.retained++;
      let disposed = false;
      return {
        frame,
        dispose() {
          assert.equal(disposed, false, 'a retained recording is disposed once');
          disposed = true;
          held.disposed++;
        },
      };
    },
    dispose() {},
  };
  return { held, frame, registry, capture };
}

engineTest(
  'a capture is an image at once, keeps its recording and lets go of it once',
  async (t, renderer) => {
    const { resources, retired } = await open(t, renderer);
    const { held, frame, registry, capture } = captureOwners();
    assert.throws(() => resources.rasterize(capture, 30, 20), /resource registry/);
    resources.bind(registry);

    const image = resources.rasterize(capture, 30, 20);
    assert.deepEqual(
      [image.width, image.height, image.duration, image.descriptor.kind],
      [30, 20, 0, 'image'],
    );
    assert.match(image.descriptor.id, /^engine-resources:1:raster:/);
    // The recording and what it draws are held; nothing was drawn, and no pixel exists yet.
    assert.deepEqual(held, { leases: 1, returned: 0, retained: 1, disposed: 0, ids: 1 });
    assert.deepEqual(resources.stats, { images: 1, bytes: 30 * 20 * 4, codecBytes: 0 });
    assert.deepEqual(resources.source(image.descriptor), {
      kind: 'capture',
      frame,
      width: 30,
      height: 20,
    });
    assert.throws(() => resources.imagePixels(image.descriptor), /GPU texture/);
    await assert.rejects(image.readBytes('rawRgba'), /surface of its view, not open/);

    image.retire();
    image.retire();
    assert.deepEqual(held, { leases: 1, returned: 1, retained: 1, disposed: 1, ids: 1 });
    assert.deepEqual(retired, [resourceKey(image.descriptor)]);
    assert.deepEqual(resources.stats, empty);
    await assert.rejects(image.readBytes('rawRgba'), /capture retired/);

    // A size or a budget the capture does not fit keeps nothing of the recording.
    assert.throws(() => resources.rasterize(capture, 0, 20));
    assert.throws(() => resources.rasterize(capture, 8193, 20));
    assert.deepEqual([held.leases, held.retained], [1, 1]);

    // A listener that fails does not keep the other references from going.
    const failing = resources.rasterize(capture, 4, 4);
    resources.setRetirementListener(() => {
      throw new Error('the display failed to release its texture');
    });
    assert.throws(() => failing.retire(), /failed to release/);
    assert.deepEqual([held.returned, held.disposed], [2, 2]);

    // A capture still held when the view closes returns what it kept when it retires.
    resources.setRetirementListener(undefined);
    const last = resources.rasterize(capture, 4, 4);
    resources.dispose();
    last.retire();
    assert.deepEqual([held.leases, held.returned, held.retained, held.disposed], [3, 3, 3, 3]);
  },
);

engineTest('shader warm-up draws once at idle and releases its capture', async (t, renderer) => {
  const { resources, retired } = await open(t, renderer);
  const registry = new ResourceRegistry();
  resources.bind(registry);
  const pending = [],
    drawn = [];
  resources.setCaptureTarget({
    draw: (resource) => drawn.push(resourceKey(resource)),
    read: () => assert.fail('warming a shader needs no readback'),
  });
  const service = new RasterizationService(
    registry,
    {
      scheduleShaderWarmUp: (work) => pending.push(work),
      rasterize: () => assert.fail('warm-up needs the asynchronous capture'),
      rasterizeAsync: (...args) => resources.rasterizeAsync(...args),
      dispose() {},
    },
    { bitmapCache: false },
  );
  const paint = (canvas) => canvas.drawPaint(new Paint({ color: 0xff008800 }));
  service.warmUpShaders(8, 8, paint);
  service.warmUpShaders(8, 8, paint);
  assert.equal(pending.length, 1);
  assert.deepEqual(drawn, []);
  await pending.shift()();
  assert.equal(drawn.length, 1);
  assert.deepEqual(retired, drawn);
  assert.deepEqual(resources.stats, empty);
  service.warmUpShaders(8, 8, paint);
  service.warmUpShaders(8, 8, () => assert.fail('view already closed'));
  assert.equal(pending.length, 1);
  await service.dispose();
  await pending.shift()();
  registry.dispose();
});

engineTest(
  'an asynchronous capture is drawn at once where a surface is open',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    const { held, registry, capture } = captureOwners();
    resources.bind(registry);

    // No surface yet: the capture waits for the one that first shows it.
    const waiting = await resources.rasterizeAsync(capture, 10, 10);
    assert.deepEqual([held.leases, held.returned], [1, 0]);

    const drawn = [];
    let refuse;
    const pixels = new Uint8Array([128, 0, 0, 128, 0, 255, 0, 255]);
    resources.setCaptureTarget({
      draw(resource) {
        if (refuse) throw refuse;
        drawn.push(resourceKey(resource));
      },
      read: async () => pixels.slice(),
    });
    const image = await resources.rasterizeAsync(capture, 2, 1);
    assert.deepEqual(drawn, [resourceKey(image.descriptor)]);

    // The bytes are read from the surface only when asked for, in the form asked for.
    assert.deepEqual(Array.from(await image.readBytes('rawRgba')), Array.from(pixels));
    assert.deepEqual(
      Array.from(await image.readBytes('rawStraightRgba')),
      [255, 0, 0, 128, 0, 255, 0, 255],
    );
    const png = await image.readBytes('png');
    const codec = resources.instantiateCodec(png);
    const decoded = codec.getNextFrame();
    assert.deepEqual([decoded.width, decoded.height], [2, 1]);
    assert.deepEqual(
      Array.from(resources.imagePixels(decoded.descriptor).pixels),
      Array.from(pixels),
    );
    codec.dispose();
    decoded.retire();

    // A recording the renderer cannot draw rejects the request, which keeps nothing.
    refuse = new Error('runtime shader without a GPU program is not drawn');
    await assert.rejects(resources.rasterizeAsync(capture, 2, 1), (error) => error === refuse);
    assert.deepEqual([held.leases, held.returned, held.retained, held.disposed], [3, 1, 3, 1]);
    assert.equal(resources.stats.images, 2);

    // A read the surface fails leaves the image as it was.
    resources.setCaptureTarget({
      draw() {},
      read: () => Promise.reject(new Error('The GPU surface was lost before the capture was read')),
    });
    await assert.rejects(image.readBytes('png'), /lost before the capture was read/);
    for (const each of [waiting, image]) each.retire();
    assert.deepEqual([held.leases, held.returned, held.retained, held.disposed], [3, 3, 3, 3]);
    assert.deepEqual(resources.stats, empty);
  },
);

engineTest(
  'the foreground of a native view comes from the open surface, with its frame',
  async (t, renderer) => {
    const { resources } = await open(t, renderer);
    const range = { start: 1, end: 2 };
    const bounds = { x: 3, y: 4, width: 2, height: 1 };
    const frame = {};
    const absent = /on the GPU surface of its view, not open/;
    assert.throws(() => resources.rasterPlatformView(frame, range, bounds), absent);

    const asked = [];
    const pixels = new Uint8Array(8);
    resources.setCaptureTarget({
      drawNow(...request) {
        asked.push(request);
        return pixels;
      },
    });
    assert.equal(resources.rasterPlatformView(frame, range, bounds), pixels);
    assert.equal(asked.length, 1);
    assert.deepEqual(
      [frame, range, bounds].map((each, index) => asked[0][index] === each),
      [true, true, true],
    );

    // A display that closes takes its surface with it.
    resources.setCaptureTarget(undefined);
    assert.throws(() => resources.rasterPlatformView(frame, range, bounds), absent);
  },
);

engineTest('a view whose module did not start says so when it needs the store', (t, { engine }) => {
  const resources = new EngineViewResources(engine, owner, undefined);
  const absent = (error) => error.message.includes(engine.name + ' runtime did not start');
  assert.throws(() => resources.createRgbaFrame(new Uint8Array(4), 1, 1), absent);
  assert.throws(() => resources.paths.contains(new Path().snapshot(), { x: 0, y: 0 }), absent);
  resources.dispose();
});
