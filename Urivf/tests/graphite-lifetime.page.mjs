// SPDX-License-Identifier: BSD-3-Clause
// Page half of graphite-lifetime.browser.mjs. Publishes its findings on `window.lifetimeResults`.
//
// Two views of one page draw through the SDK's display on the Graphite runtime, each with an
// image its own store holds and a picture. The page counts what must happen exactly once: the
// device of the page, the return of each frame's lease, and the release of every Skia object.
import { freezeFrame } from '@urivf/core/ui/frame';
import { loadGraphite } from '@urivf/graphite-web/loader';
import { EngineDisplay } from '/Urivf/sdk/dist/backends/browser/engine/display.js';
import { EngineViewResources } from '/Urivf/sdk/dist/backends/browser/engine/resources.js';
import { graphite } from '/Urivf/sdk/dist/backends/browser/graphite/backend.js';

const gpu = (window.lifetimeGpu = { devices: 0, textures: 0, destroyed: 0 });
{
  const { requestDevice } = GPUAdapter.prototype;
  GPUAdapter.prototype.requestDevice = function (...values) {
    gpu.devices++;
    return requestDevice.apply(this, values);
  };
  const { createTexture } = GPUDevice.prototype;
  GPUDevice.prototype.createTexture = function (...values) {
    gpu.textures++;
    return createTexture.apply(this, values);
  };
  const { destroy } = GPUTexture.prototype;
  GPUTexture.prototype.destroy = function () {
    gpu.destroyed++;
    return destroy.call(this);
  };
}

const frames = () => new Promise(requestAnimationFrame);
let sequence = 0;

function metricsOf(width, height) {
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

function read(canvas) {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d');
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, copy.width, copy.height).data;
}

/** The samples of `canvas` that are not what `expected` says, each `[x, y, rgba]`. */
function mismatches(canvas, expected) {
  const data = read(canvas);
  const wrong = [];
  for (const [x, y, color] of expected) {
    const at = (y * canvas.width + x) * 4;
    const actual = Array.from(data.subarray(at, at + 4));
    if (actual.some((value, index) => Math.abs(value - color[index]) > 2))
      wrong.push({ x, y, expected: color, actual });
  }
  return wrong;
}

const rect = (x, y, width, height, color) => ({ op: 'rect', rect: { x, y, width, height }, color });
const pictureResource = Object.freeze({ id: 'picture', generation: 1 });
const magenta = [255, 0, 255, 255],
  yellow = [255, 255, 0, 255],
  nothing = [0, 0, 0, 0];

/** A view: a canvas, the store of its images and the display that draws its frames. */
async function openView(runtime, name) {
  const owner = Object.freeze({ id: 'lifetime-' + name, generation: 1 });
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100px;height:50px';
  document.body.append(canvas);
  const held = { leases: 0, returned: 0, twice: 0, ids: 0 };
  const registry = {
    allocateId: (prefix) => ({ id: `${name}-${prefix}:${++held.ids}`, generation: 1 }),
    isRetained: () => false,
    acquire() {
      held.leases++;
      let returned = false;
      return {
        returnBy() {
          if (returned) held.twice++;
          else held.returned++;
          returned = true;
        },
      };
    },
  };
  const resources = new EngineViewResources(graphite, owner, () =>
    runtime.openResources(graphite.textInkOwner),
  );
  resources.bind(registry);
  // Two pixels of magenta, kept by the view: every surface the view has draws them.
  const kept = resources.createRgbaFrame(
    new Uint8Array(16).map((_, index) => magenta[index % 4]),
    2,
    2,
  );
  // The picture of every frame: a yellow square.
  const picture = freezeFrame({ owner, sequence: ++sequence, metrics: metricsOf(100, 50) }, [
    rect(40, 20, 10, 10, 0xffffff00),
  ]);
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
    lost: [],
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
  const display = new EngineDisplay(
    graphite,
    {
      kindOf: (resource) =>
        resources.has(resource)
          ? 'image'
          : resource.id === pictureResource.id
            ? 'picture'
            : (() => {
                throw new Error('unknown resource ' + resource.id);
              })(),
      pictures: { frame: () => picture },
      images: {
        source: (resource) => resources.source(resource),
        setCaptureTarget: (target) => resources.setCaptureTarget(target),
      },
      paragraphs: {
        source() {
          throw new Error('no paragraphs');
        },
      },
      setRetirementListener: (listener) => resources.setRetirementListener(listener),
    },
    owner,
    'webgpu',
    async () => runtime,
    {},
    {
      failure: (stage, error) => counts.failures.push(`${stage}: ${error?.message ?? error}`),
      frame() {},
      refused: (refusal) => counts.failures.push('refused: ' + JSON.stringify(refusal)),
      resources() {},
      textures() {},
      recovered: () => counts.recovered++,
      lost: (reason) => counts.lost.push(reason),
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
  let metrics = metricsOf(100, 50);
  display.updateMetrics(metrics);
  const view = {
    name,
    canvas,
    display,
    counts,
    owner,
    resize(width, height) {
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
      metrics = metricsOf(width, height);
      display.updateMetrics(metrics);
    },
    /** A frame of `color` with the picture and the kept image over it. */
    submit(color, split) {
      const frame = freezeFrame({ owner, sequence: ++sequence, metrics }, [
        { op: 'clear', color },
        { op: 'drawPicture', resource: pictureResource },
        { op: 'image', resource: kept.descriptor, rect: { x: 60, y: 30, width: 20, height: 10 } },
      ]);
      const result = display.submit(frame, new Lease(), undefined, split);
      if (result.status === 'rejected' && result.reason === 'busy') counts.busy++;
      return result;
    },
    /**
     * Frames until the display takes one of `color`; what it then shows, in the same task.
     * With `settling`, frames until one shows what is expected: a browser whose GPU process
     * just came back copies nothing out of a canvas for some frames.
     */
    async shows(color, expected, settling = false) {
      let wrong = 'no frame was accepted';
      for (let attempt = 0; attempt < 1200; attempt++) {
        display.pollCompletedFrames();
        if (display.canBuildFrame() && view.submit(color).status === 'accepted') {
          wrong = mismatches(canvas, expected);
          if (!settling || !wrong.length) return wrong;
        }
        await frames();
      }
      return wrong;
    },
    /** Polls until the GPU gave back every frame the display holds. */
    async settle() {
      for (let attempt = 0; attempt < 600 && counts.retired < counts.submitted; attempt++) {
        display.pollCompletedFrames();
        await frames();
      }
    },
    close() {
      display.dispose();
      kept.retire();
      resources.dispose();
      canvas.remove();
      return {
        ...counts,
        outstanding: outstanding.size,
        leases: { ...held },
        generation: display.surfaceGeneration,
      };
    },
  };
  return view;
}

/** What a frame of `color` shows at scale 2: the color, the picture and the image. */
const scene = (color) => [
  [10, 10, color],
  [90, 50, yellow],
  [130, 70, magenta],
  [190, 90, color],
];

const results = {};
try {
  window.lifetimeStep = 'load';
  const root = new URL('/Urivf/engine/graphite-web/runtime/', location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await loadGraphite(root, manifest);
  const firstInstance = runtime.cpu();
  results.liveAtStart = firstInstance.live;

  // ---- Two views on one device.
  window.lifetimeStep = 'two views';
  const [a, b] = await Promise.all([openView(runtime, 'a'), openView(runtime, 'b')]);
  results.devicesForTwoViews = gpu.devices;
  results.description = a.display.description;
  const red = [255, 0, 0, 255],
    blue = [0, 0, 255, 255],
    green = [0, 255, 0, 255];
  for (let frame = 0; frame < 40; frame++) {
    for (const [view, color] of [
      [a, 0xffff0000],
      [b, 0xff0000ff],
    ]) {
      view.display.pollCompletedFrames();
      if (view.display.canBuildFrame()) view.submit(color);
    }
    await frames();
  }
  results.twoViews = {
    a: await a.shows(0xffff0000, scene(red)),
    b: await b.shows(0xff0000ff, scene(blue)),
  };

  // ---- A frame in two parts: the view's own canvas and one in front of a platform view.
  window.lifetimeStep = 'split';
  {
    const foreground = document.createElement('canvas');
    foreground.style.cssText = 'display:block;width:100px;height:50px';
    document.body.append(foreground);
    await a.settle();
    const before = { ...a.counts };
    const frame = freezeFrame(
      { owner: a.owner, sequence: ++sequence, metrics: metricsOf(100, 50) },
      [rect(0, 0, 20, 50, 0xffffff00), rect(30, 10, 20, 20, 0x80000000)],
    );
    const part = (start) => ({ start, end: start + 1, prefix: [], restoreCount: 0 });
    const lease = { returned: 0, transfer() {}, returnBy: () => lease.returned++ };
    let status;
    // The foreground's surface opens on first use; the frame waits for it.
    for (let attempt = 0; attempt < 240 && status !== 'accepted'; attempt++) {
      a.display.pollCompletedFrames();
      ({ status } = a.display.submit(frame, lease, undefined, {
        background: part(0),
        layers: [{ canvas: foreground, range: part(1) }],
      }));
      if (status !== 'accepted') await frames();
    }
    const halfBlack = [0, 0, 0, 128];
    results.split = {
      status,
      main: mismatches(a.canvas, [
        [10, 10, yellow],
        [70, 30, nothing],
        [130, 10, nothing],
      ]),
      foreground: mismatches(foreground, [
        [10, 10, nothing],
        [50, 10, nothing],
        [70, 30, halfBlack],
      ]),
      devices: gpu.devices,
    };
    await a.settle();
    results.split.retired = a.counts.retired - before.retired;
    results.split.leaseReturned = lease.returned;
    // The whole frame again: the foreground canvas is left to the display, which closes it.
    results.split.wholeAgain = await a.shows(0xffff0000, scene(red));
    foreground.remove();
  }

  // ---- A view resized between two frames.
  window.lifetimeStep = 'resize';
  b.resize(120, 70);
  results.resized = {
    shown: await b.shows(0xff00ff00, [
      [10, 10, green],
      [90, 50, yellow],
      [130, 70, magenta],
      [230, 130, green],
    ]),
    backing: [b.canvas.width, b.canvas.height],
  };

  // ---- The GPU process crashes with frames in flight: the device of both views is lost.
  window.lifetimeStep = 'loss';
  for (const view of [a, b]) view.submit(0xff123456);
  const beforeLoss = { a: { ...a.counts }, b: { ...b.counts }, devices: gpu.devices };
  await window.crashGpu();
  // The page learns of the loss some frames later; until then the views draw on as they were.
  for (let frame = 0; frame < 1200; frame++) {
    if ([a, b].every((view) => view.counts.recovered > beforeLoss[view.name].recovered)) break;
    for (const view of [a, b]) {
      view.display.pollCompletedFrames();
      if (view.display.canBuildFrame()) view.submit(0xff654321);
    }
    await frames();
  }
  results.afterLoss = {
    a: await a.shows(0xff00ff00, scene(green), true),
    b: await b.shows(
      0xffff0000,
      [
        [10, 10, red],
        [90, 50, yellow],
        [130, 70, magenta],
        [230, 130, red],
      ],
      true,
    ),
    recovered: [
      a.counts.recovered - beforeLoss.a.recovered,
      b.counts.recovered - beforeLoss.b.recovered,
    ],
    lost: [a.counts.lost, b.counts.lost],
    devices: gpu.devices - beforeLoss.devices,
    instances: [firstInstance.generation, runtime.cpu().generation],
    description: a.display.description,
  };
  await a.settle();
  await b.settle();
  // Every surface of the lost device is closed by now: its instance holds nothing.
  results.afterLoss.liveOnLostInstance = firstInstance.live;

  // ---- Close: one view right after a submit, the other with nothing in flight.
  window.lifetimeStep = 'close';
  await a.settle();
  const texturesBefore = { ...gpu };
  b.submit(0xff0000ff);
  results.pendingAtClose = b.counts.submitted - b.counts.retired;
  results.b = b.close();
  results.a = a.close();
  // No frame callback is needed for what closing gives back.
  results.liveAtEnd = runtime.cpu().live;
  results.texturesDestroyedAtClose = gpu.destroyed - texturesBefore.destroyed;
  await frames();
  await frames();
  results.gpu = { ...gpu };
} catch (error) {
  results.error = `${window.lifetimeStep}: ${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.lifetimeResults = results;
