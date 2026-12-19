// SPDX-License-Identifier: BSD-3-Clause
// Page half of vello-surfaces.browser.mjs. Publishes its findings on `window.velloResults`.
import { Canvas } from '@urivf/core/ui/canvas';
import { freezeFrame } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { Rect } from '@urivf/core/ui/rect';
import { loadVello } from '@urivf/vello-web/loader';
import { VelloDisplay } from '/Urivf/sdk/dist/backends/browser/vello-display.js';

const owner = Object.freeze({ id: 'vello-surfaces', generation: 1 });
let sequence = 0;

function viewMetrics(width, height) {
  return Object.freeze({
    logicalWidth: width,
    logicalHeight: height,
    physicalWidth: width * 2,
    physicalHeight: height * 2,
    scale: 2,
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
  });
}

/** A frame that clears to `background`, draws with `draw` and ends with `extra`. */
function record(metrics, draw, extra = [], background) {
  const canvas = new Canvas();
  draw(canvas);
  const first = background === undefined ? [] : [{ op: 'clear', color: background }];
  return freezeFrame({ owner, sequence: ++sequence, metrics }, [
    ...first,
    ...canvas.commands,
    ...extra,
  ]);
}

const pictureResource = Object.freeze({ id: 'picture', generation: 1 });
const resolve = () => ({ id: 1, generation: 1 });
const encode = (frame) => encodeFrame(frame, resolve, { format: 'web' });
const fill = (color) => new Paint({ color });

function read(canvas) {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d');
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, copy.width, copy.height).data;
}

function compare(data, width, samples) {
  const mismatches = [];
  for (const [x, y, expected] of samples) {
    const at = (y * width + x) * 4;
    const actual = Array.from(data.subarray(at, at + 4));
    if (actual.some((value, index) => Math.abs(value - expected[index]) > 2))
      mismatches.push({ x, y, expected, actual });
  }
  return mismatches;
}

function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  document.body.append(canvas);
  return canvas;
}

const picture = record(viewMetrics(60, 40), (c) =>
  c.drawRect(Rect.fromLTWH(40, 20, 10, 10), fill(0xffffff00)),
);
const scene = (metrics) =>
  record(
    metrics,
    (c) => {
      c.drawRect(Rect.fromLTWH(0, 0, 20, 10), fill(0xffff0000));
      c.save();
      c.translate(30, 0);
      c.clipRect(Rect.fromLTWH(0, 0, 10, 10));
      c.drawRect(Rect.fromLTWH(0, 0, 30, 30), fill(0xff00ff00));
      c.restore();
      c.drawRect(Rect.fromLTWH(0, 20, 20, 20), fill(0x800000ff));
    },
    [{ op: 'drawPicture', resource: pictureResource }],
    0xffffffff,
  );

async function pixels(runtime, api) {
  const canvas = canvasOf(120, 80);
  const surface = await runtime.open(canvas, api);
  surface.registerPicture(1, 1, encode(picture));
  const target = { width: 120, height: 80, scale: 2, left: 0, right: 120, bottom: 80 };
  let error;
  try {
    surface.submit(encode(scene(viewMetrics(60, 40))), target);
  } catch (caught) {
    error = caught;
  }
  const data = read(canvas);
  const done = await completion(surface);
  surface.dispose();
  canvas.remove();
  return {
    error: error && `${error.stage}: ${error.message}`,
    done,
    data,
    mismatches: compare(data, 120, [
      [10, 10, [255, 0, 0, 255]],
      [70, 10, [0, 255, 0, 255]],
      [90, 10, [255, 255, 255, 255]],
      [20, 60, [127, 127, 255, 255]],
      [90, 50, [255, 255, 0, 255]],
      [110, 70, [255, 255, 255, 255]],
    ]),
  };
}

async function completion(surface) {
  for (let frame = 0; frame < 120; frame++) {
    const done = surface.poll();
    if (done.length) return done;
    await new Promise(requestAnimationFrame);
  }
  return [];
}

/** The frame covers part of a larger backing; the rest stays transparent. */
async function partial(runtime, api) {
  const canvas = canvasOf(150, 90);
  const surface = await runtime.open(canvas, api);
  const frame = record(
    viewMetrics(60, 40),
    (c) => c.drawRect(Rect.fromLTWH(0, 0, 10, 10), fill(0xff0000ff)),
    [],
    0x80ff0000,
  );
  surface.submit(encode(frame), {
    width: 150,
    height: 90,
    scale: 2,
    left: 10,
    right: 130,
    bottom: 80,
  });
  const data = read(canvas);
  await completion(surface);
  surface.dispose();
  canvas.remove();
  return {
    mismatches: compare(data, 150, [
      [5, 5, [0, 0, 0, 0]],
      [135, 40, [0, 0, 0, 0]],
      [60, 85, [0, 0, 0, 0]],
      [20, 10, [0, 0, 255, 255]],
      // Below the blue square, so the frame is not upside down.
      [20, 70, [255, 0, 0, 128]],
      [100, 50, [255, 0, 0, 128]],
    ]),
  };
}

async function refusals(runtime, api) {
  const canvas = canvasOf(40, 40);
  const surface = await runtime.open(canvas, api);
  const target = { width: 40, height: 40, scale: 2, left: 0, right: 40, bottom: 40 };
  const path = new Path();
  path.moveTo(0, 0);
  path.lineTo(10, 10);
  path.lineTo(0, 10);
  path.close();
  const unsupported = {};
  try {
    surface.submit(
      encode(record(viewMetrics(20, 20), (c) => c.drawPath(path, fill(0xff000000)))),
      target,
    );
    unsupported.stage = 'accepted';
  } catch (error) {
    unsupported.stage = error.stage;
    unsupported.opcodes = error.unsupported?.opcodes;
    unsupported.message = error.message;
  }
  const green = record(viewMetrics(20, 20), () => {}, [], 0xff00ff00);
  surface.submit(encode(green), target);
  unsupported.afterwards = compare(read(canvas), 40, [[20, 20, [0, 255, 0, 255]]]).length
    ? 'missing'
    : 'drawn';
  const sizes = [];
  for (const size of [
    { width: surface.maxDimension + 1, height: 10, scale: 1, left: 0, right: 10, bottom: 10 },
    { width: 10, height: 10, scale: 1, left: 0, right: 0, bottom: 10 },
  ])
    try {
      surface.submit(encode(green), size);
      sizes.push('accepted');
    } catch (error) {
      sizes.push(error.stage);
    }
  await completion(surface);
  surface.dispose();
  canvas.remove();
  return { unsupported, sizes, maxDimension: surface.maxDimension };
}

/** Frames through `VelloDisplay`, with a loss part way and closing while frames are pending. */
async function lifetime(runtime, api) {
  const canvas = canvasOf(200, 100);
  const counts = {
    submitted: 0,
    retired: 0,
    gpuRetired: 0,
    discarded: 0,
    drained: 0,
    recovered: 0,
    returnedTwice: 0,
    busy: 0,
    failures: [],
  };
  const outstanding = new Set();
  class Lease {
    returned = false;
    transfer() {
      outstanding.add(this);
    }
    returnBy() {
      if (this.returned) counts.returnedTwice++;
      this.returned = true;
      outstanding.delete(this);
    }
  }
  const display = new VelloDisplay(
    {
      resourceSource: () => ({ kind: 'picture', frame: picture }),
      setResourceRetirementListener() {},
    },
    owner,
    api,
    async () => runtime,
    {},
    {
      failure: (stage, error) => counts.failures.push(`${stage}: ${error?.message ?? error}`),
      frame() {},
      refused() {},
      resources() {},
      recovered: () => counts.recovered++,
      lost: (reason) => (counts.lost = reason),
    },
  );
  display.observe((event) => {
    if (event.kind === 'submitted') counts.submitted++;
    if (event.kind !== 'retired') return;
    counts.retired++;
    if (event.result === 'gpu-retired') counts.gpuRetired++;
    else counts[event.result]++;
  });
  await display.open(canvas);
  let metrics = viewMetrics(100, 50);
  display.updateMetrics(metrics);
  const loseContext =
    api === 'webgl2' && canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    display.lose();
    setTimeout(() => loseContext.restoreContext(), 50);
  });
  canvas.addEventListener('webglcontextrestored', () => display.restore());
  const submit = (color) => {
    const result = display.submit(
      record(metrics, () => {}, [{ op: 'drawPicture', resource: pictureResource }], color),
      new Lease(),
    );
    if (result.status === 'rejected' && result.reason === 'busy') counts.busy++;
    return result;
  };
  for (let frame = 0; frame < 240; frame++) {
    display.pollCompletedFrames();
    if (frame === 60) {
      metrics = viewMetrics(120, 70);
      display.updateMetrics(metrics);
    }
    if (frame === 120) {
      if (loseContext) loseContext.loseContext();
      // device.destroy() would unmap the buffers Vello keeps mapped, which no real loss does.
      else await window.crashGpu();
    }
    if (display.canBuildFrame()) {
      const result = submit((0xff000000 | (frame * 997)) >>> 0);
      if (result.status === 'accepted' && frame > 200 && !counts.lastColor) {
        // The display draws right after a recovery: check one frame in its own task.
        const check = submit(0xff00ff00);
        if (check.status === 'accepted')
          counts.lastColor = compare(read(canvas), canvas.width, [[10, 10, [0, 255, 0, 255]]])
            .length
            ? 'wrong'
            : 'ok';
      }
    }
    await new Promise(requestAnimationFrame);
  }
  // Close with a frame the GPU has not finished.
  submit(0xff0000ff);
  counts.pendingAtClose = counts.submitted - counts.retired;
  display.dispose();
  canvas.remove();
  return { ...counts, outstanding: outstanding.size, generation: display.surfaceGeneration };
}

const results = {};
try {
  const root = new URL('/Urivf/engine/vello-web/dist/runtime/', location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await loadVello(root, manifest);
  for (const api of ['webgpu', 'webgl2']) {
    const result = (results[api] = {});
    result.pixels = await pixels(runtime, api);
    result.partial = await partial(runtime, api);
    Object.assign(result, await refusals(runtime, api));
    result.lifetime = await lifetime(runtime, api);
  }
  const [a, b] = [results.webgpu.pixels.data, results.webgl2.pixels.data];
  results.maxDifference = a.reduce(
    (max, value, index) => Math.max(max, Math.abs(value - b[index])),
    0,
  );
  for (const api of ['webgpu', 'webgl2']) delete results[api].pixels.data;
} catch (error) {
  results.error = `${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.velloResults = results;
