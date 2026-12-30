// SPDX-License-Identifier: BSD-3-Clause
// Page half of graphite-images.browser.mjs. Publishes its findings on `window.imageResults`.
//
// A view's store decodes a still image and the frames of an animation with the runtime's module
// of image codecs, and a Graphite surface draws them: by themselves, inside a picture, and inside
// a capture that draws another capture. The page compares what the canvas shows with the rows the
// store holds, counts what reaches the GPU, and draws the same frame again on the device that
// follows a loss.
import { Canvas } from '@urivf/core/ui/canvas';
import { freezeFrame } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { Rect } from '@urivf/core/ui/rect';
import { loadGraphite } from '@urivf/graphite-web/loader';
import { graphite } from '/Urivf/sdk/dist/backends/browser/graphite/backend.js';

// What reaches the GPU: the textures made for images, and every read of a buffer.
const gpu = {
  devices: 0,
  imageTextures: 0,
  captureTextures: 0,
  destroyed: 0,
  maps: 0,
  readBuffers: 0,
};
const readBuffersFreed = new Set();
{
  const { requestDevice } = GPUAdapter.prototype;
  GPUAdapter.prototype.requestDevice = function (...values) {
    gpu.devices++;
    return requestDevice.apply(this, values);
  };
  const { createTexture } = GPUDevice.prototype;
  GPUDevice.prototype.createTexture = function (descriptor) {
    if (descriptor?.label === 'Urivf Graphite image') gpu.imageTextures++;
    if (descriptor?.label === 'Urivf Graphite capture') gpu.captureTextures++;
    const texture = createTexture.call(this, descriptor);
    texture.urivfLabel = descriptor?.label;
    return texture;
  };
  const destroyTexture = GPUTexture.prototype.destroy;
  GPUTexture.prototype.destroy = function () {
    if (this.urivfLabel?.startsWith('Urivf Graphite ')) gpu.destroyed++;
    return destroyTexture.call(this);
  };
  const { createBuffer } = GPUDevice.prototype;
  GPUDevice.prototype.createBuffer = function (descriptor) {
    const buffer = createBuffer.call(this, descriptor);
    if (descriptor?.label === 'Urivf Graphite readback') {
      gpu.readBuffers++;
      buffer.urivfRead = true;
    }
    return buffer;
  };
  const destroyBuffer = GPUBuffer.prototype.destroy;
  GPUBuffer.prototype.destroy = function () {
    if (this.urivfRead) readBuffersFreed.add(this);
    return destroyBuffer.call(this);
  };
  const { mapAsync } = GPUBuffer.prototype;
  GPUBuffer.prototype.mapAsync = function (...values) {
    gpu.maps++;
    return mapAsync.apply(this, values);
  };
}

const width = 120,
  height = 80,
  scale = 2;
const owner = Object.freeze({ id: 'graphite-images', generation: 1 });
const metricsOf = (logicalWidth, logicalHeight, ratio = scale) =>
  Object.freeze({
    logicalWidth,
    logicalHeight,
    physicalWidth: logicalWidth * ratio,
    physicalHeight: logicalHeight * ratio,
    scale: ratio,
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
  });
const metrics = metricsOf(width, height);
let sequence = 0;

const image = (id) => Object.freeze({ id: 'image:' + id, generation: 1 });
const picture = (id) => Object.freeze({ id: 'picture:' + id, generation: 1 });
/** A frame names a resource by the number the surface holds it under. */
const named = (resource) => ({
  id: Number(resource.id.slice(resource.id.indexOf(':') + 1)),
  generation: resource.generation,
});
const encode = (frame) => encodeFrame(frame, named, { format: 'web', sksl: graphite.sksl });
/** A frame of what `draw` draws, on a transparent ground unless it clears. */
function record(draw, of = metrics) {
  const canvas = new Canvas();
  draw(canvas);
  return freezeFrame({ owner, sequence: ++sequence, metrics: of }, canvas.commands);
}
const fill = (color) => new Paint({ color });
const nearest = new Paint({ filterQuality: 'none' }).snapshot();
/** Draws image `resource` with each of its pixels as one block of the target. */
const blocks = (resource, { width: w, height: h }, x, y, size) => ({
  op: 'drawImageRect',
  resource,
  src: { x: 0, y: 0, width: w, height: h },
  dst: { x, y, width: w * size, height: h * size },
  paint: nearest,
});

const copy = document.createElement('canvas');
const context = copy.getContext('2d', { willReadFrequently: true });
/** What the canvas shows, read in the task that drew it: rows with straight alpha. */
function read(canvas) {
  if (copy.width !== canvas.width || copy.height !== canvas.height)
    [copy.width, copy.height] = [canvas.width, canvas.height];
  context.clearRect(0, 0, copy.width, copy.height);
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, copy.width, copy.height).data;
}

/** The premultiplied pixel a canvas pixel with straight alpha came from. */
const premultiplied = (data, at) => {
  const alpha = data[at + 3];
  return [0, 1, 2].map((channel) => Math.round((data[at + channel] * alpha) / 255)).concat(alpha);
};

/**
 * How far the canvas is from the rows of an image drawn at `x`, `y` with `size` target pixels a
 * pixel of the image: the largest difference in a channel at the middle of each block.
 */
function blockDifference(data, rows, { width: w, height: h }, x, y, size) {
  let most = 0;
  for (let row = 0; row < h; row++)
    for (let column = 0; column < w; column++) {
      const at =
        ((y + row * size + (size >> 1)) * width * scale + x + column * size + (size >> 1)) * 4;
      const shown = premultiplied(data, at);
      for (let channel = 0; channel < 4; channel++)
        most = Math.max(most, Math.abs(shown[channel] - rows[(row * w + column) * 4 + channel]));
    }
  return most;
}

function samples(rows, rowWidth, expected) {
  const wrong = [];
  for (const [x, y, color] of expected) {
    const at = (y * rowWidth + x) * 4;
    const actual = Array.from(rows.subarray(at, at + 4));
    if (actual.some((value, index) => Math.abs(value - color[index]) > 2))
      wrong.push({ x, y, expected: color, actual });
  }
  return wrong;
}

const target = (canvas) => ({
  width: canvas.width,
  height: canvas.height,
  scale,
  left: 0,
  right: canvas.width,
  bottom: canvas.height,
});

/** A five-pointed star about the origin: its edges cross, and none is level or upright. */
function star() {
  const path = new Path();
  for (let point = 0; point < 5; point++) {
    const angle = (point * 4 * Math.PI) / 5 - Math.PI / 2;
    const [x, y] = [Math.cos(angle) * 14, Math.sin(angle) * 14];
    if (point) path.lineTo(x, y);
    else path.moveTo(x, y);
  }
  path.close();
  return path;
}

// What the view's store holds, by the names the page gives them on a surface.
const still = 1,
  firstFrame = 2,
  unused = 5,
  ofPicture = 6,
  inner = 10,
  outer = 11,
  kept = 20,
  keeping = 21;

/** The images the store holds now. */
const stored = new Set([still, firstFrame, firstFrame + 1, firstFrame + 2, unused, ofPicture]);

/** The capture inside the capture: an opaque shape and one half so. */
const innerRecording = () =>
  record(
    (c) => {
      c.drawRect(Rect.fromLTWH(0, 0, 10, 10), fill(0xffff0000));
      c.drawRect(Rect.fromLTWH(20, 10, 10, 10), fill(0x800000ff));
    },
    metricsOf(30, 20, 1),
  );
/** A capture of the capture: once as it is, once turned half round beside it. */
const outerRecording = () =>
  record(
    (c) => {
      c.addCommands([
        { op: 'image', resource: image(inner), rect: { x: 0, y: 0, width: 30, height: 20 } },
      ]);
      c.save();
      c.translate(60, 20);
      c.rotate(Math.PI);
      c.addCommands([
        { op: 'image', resource: image(inner), rect: { x: 0, y: 0, width: 30, height: 20 } },
      ]);
      c.restore();
    },
    metricsOf(60, 40, 1),
  );
/** What `readImage` gives of the outer capture: premultiplied RGBA, top row first. */
const outerSamples = [
  [5, 5, [255, 0, 0, 255]],
  [25, 15, [0, 0, 128, 128]],
  [15, 5, [0, 0, 0, 0]],
  // The copy turned half round: a point of the capture lies at 60 - x, 20 - y.
  [55, 15, [255, 0, 0, 255]],
  [35, 5, [0, 0, 128, 128]],
  [45, 15, [0, 0, 0, 0]],
  // Below both, where nothing was drawn.
  [10, 30, [0, 0, 0, 0]],
  [59, 39, [0, 0, 0, 0]],
];

/**
 * A surface on a canvas of its own with everything the frames of the page name: the images of
 * the store, a picture, and the two captures. A surface that follows a loss is given the same.
 */
async function open(runtime, store, sizes) {
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  canvas.style.cssText = `display:block;width:${width}px;height:${height}px`;
  document.body.append(canvas);
  const surface = await runtime.open(canvas, 'webgpu', owner);
  for (const id of stored) surface.registerStoredImage(id, 1, store, id);
  // A picture of the still image and a turned star, read once when it is registered.
  surface.registerPicture(
    kept,
    1,
    encode(
      record((c) => {
        c.addCommands([blocks(image(still), sizes.still, 0, 0, 1)]);
        c.save();
        c.translate(30, 16);
        c.rotate(0.5);
        c.drawPath(star(), fill(0xc000a040));
        c.restore();
      }),
    ),
  );
  surface.registerPicture(
    keeping,
    1,
    encode(record((c) => c.addCommands([blocks(image(ofPicture), sizes.still, 0, 0, 1)]))),
  );
  surface.renderImage(inner, 1, encode(innerRecording()), 30, 20);
  surface.renderImage(outer, 1, encode(outerRecording()), 60, 40);
  // The capture inside is given up: the one around it holds its own pixels of it.
  surface.releaseImage(inner);
  return { canvas, surface };
}

/** The frame of the page: every image, the picture, the capture and a path of its own. */
const scene = (sizes, extra = () => {}) =>
  record((c) => {
    c.addCommands([
      blocks(image(still), sizes.still, 4, 4, 1),
      ...[0, 1, 2].map((frame) =>
        blocks(image(firstFrame + frame), sizes.frame, 20 + frame * 12, 4, 1),
      ),
      // One pixel of the capture a pixel of the target.
      {
        op: 'drawImageRect',
        resource: image(outer),
        src: { x: 0, y: 0, width: 60, height: 40 },
        dst: { x: 4, y: 20, width: 30, height: 20 },
        paint: nearest,
      },
    ]);
    c.save();
    c.translate(70, 20);
    c.addCommands([{ op: 'drawPicture', resource: picture(kept) }]);
    c.restore();
    c.save();
    c.translate(60, 58);
    c.rotate(-0.4);
    c.drawPath(star(), fill(0xff2060e0));
    c.restore();
    // Opaque: a canvas that shows it is drawn on a device that lives.
    c.drawRect(Rect.fromLTWH(110, 70, 8, 8), fill(0xff00ff00));
    extra(c);
  });

function draw({ canvas, surface }, frame) {
  surface.submit(encode(frame), target(canvas));
  const data = read(canvas);
  surface.poll();
  return data;
}

const differing = (a, b) => {
  let count = 0;
  for (let at = 0; at < a.length; at++) if (Math.abs(a[at] - b[at]) > 2) count++;
  return count;
};
const stageOf = (action) => {
  try {
    action();
    return 'accepted';
  } catch (error) {
    return error?.stage ?? String(error);
  }
};
const settled = (promise) =>
  promise.then(
    () => 'resolved',
    (error) => 'rejected at ' + (error?.stage ?? error),
  );
const frames = () => new Promise(requestAnimationFrame);

const results = {};
const step = (name) => (window.imageStep = name);
try {
  step('load');
  const root = new URL('/Urivf/engine/graphite-web/runtime/', location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await loadGraphite(root, manifest);
  const bytes = async (name) =>
    new Uint8Array(await (await fetch('/Urivf/tests/images/' + name)).arrayBuffer());

  // ---- The store, before any device: decoding needs none.
  step('store');
  const store = runtime.openResources(graphite.textInkOwner);
  const sizes = { still: store.decodeImage(still, await bytes('quad.png')) };
  store.decodeImage(ofPicture, await bytes('quad.png'));
  const codec = store.openCodec(await bytes('frames.gif'));
  sizes.frame = { width: codec.width, height: codec.height };
  const durations = [0, 1, 2].map((frame) => codec.nextFrame(firstFrame + frame));
  // Rows no frame draws.
  store.addImage(unused, 2, 2, new Uint8Array(16).fill(255));
  const rows = (id) => store.imagePixels(id);
  results.store = {
    sizes,
    animation: [codec.frameCount, codec.repetitionCount, durations],
    // A still image with pixels that are transparent and half so.
    alphas: [...new Set(rows(still).filter((_, index) => index % 4 === 3))].sort((a, b) => a - b),
    framesDiffer: differing(rows(firstFrame), rows(firstFrame + 1)) > 0,
    stats: store.stats(),
    devices: gpu.devices,
  };

  // ---- A surface with all of it.
  step('first frame');
  let view = await open(runtime, store, sizes);
  const mapsBefore = gpu.maps;
  const first = draw(view, scene(sizes));
  const blocksOf = (data) => ({
    still: blockDifference(data, rows(still), sizes.still, 8, 8, 2),
    frames: [0, 1, 2].map((frame) =>
      blockDifference(data, rows(firstFrame + frame), sizes.frame, (20 + frame * 12) * 2, 8, 2),
    ),
    // The still image inside the picture, which the frame draws from 70, 20.
    inPicture: blockDifference(data, rows(still), sizes.still, 140, 40, 2),
  });
  const pixel = (data, x, y) => Array.from(data.subarray((y * width * scale + x) * 4).slice(0, 4));
  results.first = {
    blocks: blocksOf(first),
    transparent: pixel(first, 236, 4),
    marker: pixel(first, 228, 148),
    // The middle of the star the frame draws itself, and a point its turn leaves empty.
    star: [pixel(first, 120, 116), pixel(first, 120, 86)],
    // The capture, a pixel a pixel from 8, 40: its red, its half blue, and both turned.
    capture: [
      [5, 5],
      [25, 15],
      [55, 15],
      [35, 5],
      [15, 5],
    ].map(([x, y]) => premultiplied(first, ((40 + y) * width * scale + 8 + x) * 4)),
    // Nothing was read from the GPU to draw a capture inside a capture, nor after the inner
    // one was given up.
    cpuReads: gpu.maps - mapsBefore,
    stats: view.surface.takeTextureStats(),
    textures: { ...gpu },
  };

  // ---- The same frame again uploads nothing.
  step('again');
  const again = draw(view, scene(sizes));
  results.again = {
    differing: differing(first, again),
    uploads: view.surface.takeTextureStats().uploads,
    imageTextures: gpu.imageTextures,
  };

  // ---- The capture read back: RGBA rows without the padding of the copy.
  step('read');
  const captured = await view.surface.readImage(outer);
  results.read = {
    length: captured.length,
    wrong: samples(captured, 60, outerSamples),
    unknown: await settled(view.surface.readImage(inner)),
    notACapture: await settled(view.surface.readImage(still)),
    buffers: [gpu.readBuffers, readBuffersFreed.size],
  };

  // ---- An image a picture's recording holds stays good after the surface gives it up.
  step('kept by a picture');
  {
    const withPicture = () =>
      scene(sizes, (c) => {
        c.save();
        c.translate(84, 60);
        c.addCommands([{ op: 'drawPicture', resource: picture(keeping) }]);
        c.restore();
      });
    const before = draw(view, withPicture());
    const destroyed = gpu.destroyed;
    view.surface.releaseImage(ofPicture);
    store.releaseImage(ofPicture);
    stored.delete(ofPicture);
    const after = draw(view, withPicture());
    const held = gpu.destroyed - destroyed;
    // A frame that names the image itself no longer finds it.
    const direct = stageOf(() =>
      view.surface.submit(
        encode(
          scene(sizes, (c) => c.addCommands([blocks(image(ofPicture), sizes.still, 84, 60, 1)])),
        ),
        target(view.canvas),
      ),
    );
    view.surface.releasePicture(keeping);
    results.keptByPicture = {
      inPicture: blockDifference(before, rows(still), sizes.still, 168, 120, 2),
      differing: differing(before, after),
      texturesFreedWhileRecorded: held,
      texturesFreedWithThePicture: gpu.destroyed - destroyed,
      direct,
      afterwards: differing(first, draw(view, scene(sizes))),
    };
  }

  // ---- What a surface refuses of pictures, each before anything is drawn.
  step('limits');
  {
    const { surface, canvas } = view;
    const one = encode(record((c) => c.drawRect(Rect.fromLTWH(0, 0, 1, 1), fill(0xff000000))));
    const draws = (id, times = 1) =>
      encode(
        record((c) =>
          c.addCommands(
            Array.from({ length: times }, () => ({ op: 'drawPicture', resource: picture(id) })),
          ),
        ),
      );
    const limits = {};
    limits.twice = stageOf(() => surface.registerPicture(kept, 1, one));
    // A chain of pictures, each drawing the next: thirty-two draw, one more does not.
    const chain = 34;
    surface.registerPicture(100 + chain, 1, one);
    for (let link = chain - 1; link >= 0; link--)
      surface.registerPicture(100 + link, 1, draws(100 + link + 1));
    limits.deep = [3, 2].map((from) =>
      stageOf(() => surface.submit(draws(100 + from), target(canvas))),
    );
    // A picture of 1,024 commands drawn 1,024 times is more than a frame may expand to.
    surface.registerPicture(
      200,
      1,
      encode(
        record((c) => {
          for (let at = 0; at < 1024; at++)
            c.drawRect(Rect.fromLTWH(at % 32, at >> 5, 1, 1), fill(0xff000000));
        }),
      ),
    );
    surface.registerPicture(201, 1, draws(200, 1024));
    surface.registerPicture(202, 1, draws(200, 10));
    limits.expanded = [202, 201].map((id) =>
      stageOf(() => surface.submit(draws(id), target(canvas))),
    );
    for (let link = 0; link <= chain; link++) surface.releasePicture(100 + link);
    for (const id of [200, 201, 202]) surface.releasePicture(id);
    limits.afterwards = differing(first, draw(view, scene(sizes)));
    results.limits = limits;
  }

  // ---- A surface closed while a capture is read: the read ends and its buffer is freed.
  step('closed while reading');
  {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    document.body.append(canvas);
    const surface = await runtime.open(canvas, 'webgpu', owner);
    surface.renderImage(1, 1, encode(innerRecording()), 30, 20);
    const made = gpu.readBuffers,
      freed = readBuffersFreed.size,
      destroyed = gpu.destroyed;
    const reading = settled(surface.readImage(1));
    surface.dispose();
    canvas.remove();
    results.closedWhileReading = {
      read: await reading,
      buffers: [gpu.readBuffers - made, readBuffersFreed.size - freed],
      captureFreed: gpu.destroyed - destroyed,
      afterwards: await settled(surface.readImage(1)),
    };
  }

  // ---- The GPU process crashes. The store keeps its rows and the codec its place; the
  // surface that follows is given the same and draws the same.
  step('loss');
  if (window.crashGpu) {
    const before = {
      pixels: first,
      stats: JSON.stringify(store.stats()),
      instance: runtime.cpu().generation,
    };
    await window.crashGpu();
    // The loss reaches the page a while after the crash. Until then a surface still opens on
    // the lost device and shows nothing; the first that shows the marker is on the next.
    let pixels;
    for (let attempt = 0; attempt < 100 && !pixels; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      try {
        const next = await open(runtime, store, sizes);
        const drawn = draw(next, scene(sizes));
        if (pixel(drawn, 228, 148)[3] === 255) {
          pixels = drawn;
          try {
            view.surface.dispose();
          } catch {
            // Its device is gone.
          }
          view.canvas.remove();
          view = next;
        } else {
          next.surface.dispose();
          next.canvas.remove();
        }
      } catch (error) {
        results.lossError = `${error?.stage ?? ''} ${error?.message ?? error}`;
      }
    }
    // The animation goes on from where it was: after the last frame the first follows.
    const original = rows(firstFrame);
    store.releaseImage(firstFrame);
    const duration = codec.nextFrame(firstFrame);
    const recaptured = pixels ? await view.surface.readImage(outer) : new Uint8Array();
    results.loss = {
      drawn: Boolean(pixels),
      differing: pixels ? differing(before.pixels, pixels) : -1,
      blocks: pixels ? blocksOf(pixels) : undefined,
      instances: [before.instance, runtime.cpu().generation],
      sameStore: JSON.stringify(store.stats()) === before.stats,
      nextFrame: [duration, differing(rows(firstFrame), original)],
      capture: samples(recaptured, 60, outerSamples),
      captureDiffering:
        recaptured.length === captured.length ? differing(recaptured, captured) : -1,
    };
  }

  step('close');
  await frames();
  view.surface.poll();
  results.fault = view.surface.takeFault();
  const destroyed = gpu.destroyed;
  view.surface.dispose();
  results.closed = {
    texturesFreed: gpu.destroyed - destroyed,
    readBuffers: [gpu.readBuffers, readBuffersFreed.size],
  };
  codec.dispose();
  store.dispose();
} catch (error) {
  results.error = `${window.imageStep}: ${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.imageResults = results;
