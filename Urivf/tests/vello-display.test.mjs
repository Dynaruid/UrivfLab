// SPDX-License-Identifier: BSD-3-Clause
// Submission lifetime of the Vello display, against a surface that records what it receives.
import assert from 'node:assert/strict';
import test from 'node:test';
import { freezeFrame, resourceKey } from '@urivf/core/ui/frame';
import { VelloDisplay } from '../sdk/dist/backends/browser/vello/display.js';

const owner = Object.freeze({ id: 'vello-display', generation: 1 });

function viewMetrics(width = 100, height = 50, extra = {}) {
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
    ...extra,
  });
}

let sequence = 0;
function frame(
  metrics,
  commands = [{ op: 'rect', rect: { x: 0, y: 0, width: 4, height: 4 }, color: -1 >>> 0 }],
) {
  return freezeFrame({ owner, sequence: ++sequence, metrics }, commands);
}

class VelloError extends Error {
  constructor(stage, message, rasters) {
    super(message);
    this.name = 'VelloError';
    this.stage = stage;
    if (rasters) this.rasters = rasters;
  }
}

class Lease {
  holder = 'caller';
  returned = undefined;
  transfer() {
    assert.equal(this.holder, 'caller', 'a lease is transferred once');
    this.holder = 'renderer';
  }
  returnBy(holder) {
    assert.equal(this.returned, undefined, 'a lease returns once');
    assert.equal(holder, this.holder, 'the holder returns the lease');
    this.returned = holder;
  }
}

/** A surface that takes frames and completes them when the test says so. */
class Surface {
  description = 'fake';
  maxDimension = 4096;
  submits = [];
  pictures = new Map();
  images = new Map();
  rasters = new Map();
  /** Wire identities of the paragraphs the frames draw, and the raster scale they need. */
  paragraphs = [];
  rasterScale = 2;
  done = [];
  lostReason = undefined;
  next = undefined;
  disposed = false;
  constructor(api) {
    this.api = api;
  }
  registerPicture(id, generation, bytes) {
    assert.ok(!this.pictures.has(id), 'a picture identity is registered once');
    this.pictures.set(id, { generation, bytes });
  }
  releasePicture(id) {
    this.pictures.delete(id);
  }
  registerImage(id, generation, width, height, pixels) {
    assert.ok(!this.images.has(id), 'an image identity is registered once');
    assert.equal(pixels.byteLength, width * height * 4);
    this.images.set(id, { generation, width, height });
  }
  releaseImage(id) {
    this.images.delete(id);
  }
  registerParagraph(id, raster) {
    this.rasters.set(id, raster);
  }
  releaseParagraph(id) {
    this.rasters.delete(id);
  }
  programs = new Map();
  registerProgram(id, program) {
    this.programs.set(id, program);
  }
  takeTextureStats() {
    return {
      images: this.images.size,
      imageBytes: 0,
      rasters: this.rasters.size,
      rasterBytes: 0,
      uploadedRasterBytes: 0,
    };
  }
  submit(bytes, target) {
    const result = this.stage(bytes, target);
    this.present();
    return result;
  }
  staged = undefined;
  /** Makes the next `present` fail with this error. */
  presentError = undefined;
  stage(bytes, target) {
    this.staged = undefined;
    // As the module does, a surface whose device is gone takes no frame.
    if (this.lostReason) throw new VelloError('surface-lost', this.lostReason);
    if (this.next) {
      const error = this.next;
      this.next = undefined;
      throw error;
    }
    // As the module does, a frame drawing a paragraph without its raster names it and stops.
    const missing = this.paragraphs.filter(
      (id) => this.rasters.get(id)?.scale !== this.rasterScale,
    );
    if (missing.length)
      throw new VelloError(
        'frame-rasters',
        `${missing.length} paragraphs need a raster`,
        missing.map((id) => ({ id, scale: this.rasterScale, phase: 0.25 })),
      );
    const sequence = new DataView(bytes.buffer, bytes.byteOffset).getFloat64(24, true);
    this.staged = { sequence, target };
    return { sequence, drawn: 1 };
  }
  present() {
    assert.ok(this.staged, 'a surface presents only a staged frame');
    const staged = this.staged;
    this.staged = undefined;
    if (this.presentError) {
      const error = this.presentError;
      this.presentError = undefined;
      throw error;
    }
    this.submits.push(staged);
  }
  discard() {
    this.staged = undefined;
  }
  complete() {
    this.done.push(...this.submits.map((submit) => submit.sequence));
  }
  poll() {
    return this.done.splice(0);
  }
  lost() {
    return this.lostReason;
  }
  takeFault() {}
  finish() {}
  dispose() {
    this.disposed = true;
  }
}

async function open(api = 'webgl2', options = {}, library = {}) {
  const surfaces = [];
  const report = { failures: [], refused: [], recovered: 0, lost: [], textures: [] };
  const source = library.resourceSource ?? (() => assert.fail('no resources'));
  // One supplier per kind, as the backend gives the display.
  const display = new VelloDisplay(
    {
      kindOf: (resource) => source(resource).kind,
      pictures: { frame: (resource) => source(resource).frame },
      images: { pixels: library.imagePixels ?? (() => assert.fail('no images')) },
      paragraphs: { raster: library.paragraphRaster ?? (() => assert.fail('no paragraphs')) },
      setRetirementListener: (listener) => (report.retire = listener),
    },
    owner,
    api,
    async () => ({
      async open(canvas, kind) {
        const surface = new Surface(kind);
        surface.canvas = canvas;
        surfaces.push(surface);
        return surface;
      },
    }),
    options,
    {
      failure: (stage, error) => report.failures.push([stage, String(error?.message ?? error)]),
      frame() {},
      refused: (unsupported) => report.refused.push(unsupported),
      resources() {},
      textures: (stats, rasterized) => report.textures.push([stats.rasters, rasterized]),
      recovered: () => report.recovered++,
      lost: (reason) => report.lost.push(reason),
    },
  );
  const events = [];
  display.observe((event) => events.push([event.kind, event.submission, event.result]));
  await display.open({});
  const metrics = viewMetrics();
  display.updateMetrics(metrics);
  return { display, surfaces, report, events, metrics };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('an accepted frame keeps its lease until the GPU completes it, once', async () => {
  const { display, surfaces, events, metrics } = await open();
  const lease = new Lease();
  const result = display.submit(frame(metrics), lease);
  assert.equal(result.status, 'accepted');
  assert.equal(lease.holder, 'renderer');
  const [surface] = surfaces;
  // Nothing completes before the surface says so.
  display.pollCompletedFrames();
  assert.equal(lease.returned, undefined);
  surface.complete();
  // A completion reported twice, or for a frame never submitted, retires nothing more.
  surface.done.push(surface.submits[0].sequence, 999);
  display.pollCompletedFrames();
  assert.equal(lease.returned, 'renderer');
  assert.deepEqual(events, [
    ['submitted', result.submission, undefined],
    ['retired', result.submission, 'gpu-retired'],
  ]);
  display.dispose();
});

test('a frame is checked before the surface sees it, and a refused lease stays with the caller', async () => {
  const { display, surfaces, metrics } = await open();
  const lease = new Lease();
  const stale = viewMetrics(100, 50, { viewportGeneration: 2 });
  assert.deepEqual(display.submit(frame(stale), lease), { status: 'rejected', reason: 'stale' });
  display.setVisible(false);
  assert.deepEqual(display.submit(frame(metrics), lease), { status: 'rejected', reason: 'busy' });
  display.setVisible(true);
  // Two frames in flight fill the display.
  display.submit(frame(metrics), new Lease());
  display.submit(frame(metrics), new Lease());
  assert.deepEqual(display.submit(frame(metrics), lease), { status: 'rejected', reason: 'busy' });
  surfaces[0].complete();
  display.pollCompletedFrames();
  // A view larger than the GPU accepts waits for a smaller one.
  surfaces[0].maxDimension = 150;
  assert.deepEqual(display.submit(frame(metrics), lease), {
    status: 'rejected',
    reason: 'oversize',
  });
  assert.equal(surfaces[0].submits.length, 2);
  assert.equal(lease.holder, 'caller');
  display.dispose();
});

test('a frame with commands the renderer cannot draw fails the view before the GPU', async () => {
  const { display, surfaces, report, metrics } = await open();
  const error = new VelloError('frame-unsupported', 'paragraph (9) is not drawn yet');
  error.unsupported = { count: 3, opcodes: [9, 21], pictures: [] };
  surfaces[0].next = error;
  const lease = new Lease();
  assert.throws(
    () => display.submit(frame(metrics), lease),
    (thrown) =>
      thrown.message.startsWith('vello-webgl2 cannot draw this frame: paragraph') &&
      thrown.cause === error,
  );
  assert.equal(lease.holder, 'caller');
  assert.deepEqual(report.refused, [error.unsupported]);
  // The display does not ask for the same frame again.
  assert.equal(display.canBuildFrame(), false);
  display.dispose();
});

test('a frame the GPU may hold is unknown, and its lease is not returned by the display', async () => {
  const { display, surfaces, metrics } = await open();
  surfaces[0].next = new VelloError('frame-fence', 'no fence');
  const lease = new Lease();
  const result = display.submit(frame(metrics), lease);
  assert.equal(result.status, 'unknown');
  assert.match(result.reason, /no fence/);
  assert.equal(lease.holder, 'caller');
  display.dispose();
  assert.equal(lease.returned, undefined);
});

test('a lost WebGPU device discards frames in flight and opens a new surface', async () => {
  const pictureFrame = freezeFrame({ owner, sequence: 1, metrics: viewMetrics() }, [
    { op: 'clear', color: 0xff000000 },
  ]);
  const resource = { id: 'picture', generation: 1 };
  const { display, surfaces, report, events, metrics } = await open(
    'webgpu',
    {},
    {
      resourceSource: () => ({ kind: 'picture', frame: pictureFrame }),
    },
  );
  const draw = [{ op: 'drawPicture', resource }];
  const first = new Lease();
  const accepted = display.submit(frame(metrics, draw), first);
  assert.equal(accepted.status, 'accepted');
  assert.equal(surfaces[0].pictures.size, 1);

  surfaces[0].lostReason = 'Destroyed: device destroyed';
  // The old surface still completes the frame it had; it must not reach the view.
  surfaces[0].complete();
  const second = new Lease();
  assert.deepEqual(display.submit(frame(metrics, draw), second), {
    status: 'rejected',
    reason: 'busy',
  });
  assert.equal(second.holder, 'caller');
  assert.equal(first.returned, 'renderer');
  await settle();
  assert.equal(report.recovered, 1);
  assert.equal(surfaces.length, 2);
  assert.ok(surfaces[0].disposed);
  display.pollCompletedFrames();
  assert.equal(display.surfaceGeneration, 2);

  // The new surface receives the picture again under a new identity.
  const third = new Lease();
  assert.equal(display.submit(frame(metrics, draw), third).status, 'accepted');
  assert.deepEqual([...surfaces[1].pictures.keys()], [2]);
  surfaces[1].complete();
  display.pollCompletedFrames();
  assert.equal(third.returned, 'renderer');
  assert.deepEqual(
    events.map(([kind, , result]) => result ?? kind),
    ['submitted', 'discarded', 'submitted', 'gpu-retired'],
  );
  display.dispose();
});

test('a surface lost again and again is given up instead of reopened in a loop', async () => {
  const { display, surfaces, report, metrics } = await open('webgpu');
  for (let attempt = 0; attempt < 5; attempt++) {
    const surface = surfaces.at(-1);
    surface.lostReason = 'lost';
    display.submit(frame(metrics), new Lease());
    await settle();
  }
  assert.equal(surfaces.length, 4);
  assert.equal(report.recovered, 3);
  assert.equal(report.lost.length, 1);
  assert.match(report.lost[0], /not opened again/);
  display.dispose();
});

test('a WebGL2 loss waits for the canvas to restore its context', async () => {
  const { display, surfaces, report, metrics } = await open('webgl2');
  const lease = new Lease();
  display.submit(frame(metrics), lease);
  display.lose();
  assert.equal(lease.returned, 'renderer');
  await settle();
  assert.equal(surfaces.length, 1);
  display.restore();
  await settle();
  assert.equal(surfaces.length, 2);
  assert.equal(report.recovered, 1);
  assert.equal(display.canBuildFrame(), true);
  display.dispose();
});

test('closing while a surface reopens drains every lease and drops the late surface', async () => {
  const { display, surfaces, metrics } = await open('webgpu');
  const leases = [new Lease(), new Lease()];
  for (const lease of leases) display.submit(frame(metrics), lease);
  surfaces[0].lostReason = 'lost';
  display.pollCompletedFrames();
  display.dispose();
  await settle();
  assert.deepEqual(
    leases.map((lease) => lease.returned),
    ['renderer', 'renderer'],
  );
  assert.equal(surfaces.length, 2);
  assert.ok(surfaces[1].disposed, 'a surface opened after closing is released');
});

test('a retained backing grows ahead of the view and keeps the frame in its corner', async () => {
  const { display, surfaces } = await open('webgl2', { retainedBackingPixelLimit: 1 << 20 });
  const draw = (width, height) => {
    const metrics = viewMetrics(width, height);
    display.updateMetrics(metrics);
    assert.equal(display.submit(frame(metrics), new Lease()).status, 'accepted');
    surfaces[0].complete();
    display.pollCompletedFrames();
    return surfaces[0].submits.at(-1).target;
  };
  assert.deepEqual(draw(100, 50), {
    width: 200,
    height: 100,
    scale: 2,
    left: 0,
    right: 200,
    bottom: 100,
  });
  // Growing reserves a quarter more; the frame covers only what the view needs.
  assert.deepEqual(draw(110, 50), {
    width: 250,
    height: 100,
    scale: 2,
    left: 0,
    right: 220,
    bottom: 100,
  });
  display.dispose();
});

test('a display stops listening for retired resources when it closes', async () => {
  const { display, report } = await open('webgpu');
  assert.equal(typeof report.retire, 'function');
  display.dispose();
  assert.equal(report.retire, undefined);
});

test('an image uploads once, as pixels, and its texture goes when the image retires', async () => {
  const resource = { id: 'image', generation: 1 };
  const reads = [];
  const { display, surfaces, report, metrics } = await open(
    'webgpu',
    {},
    {
      resourceSource: () => ({
        kind: 'image',
        width: 2,
        height: 1,
        encoding: 'encoded',
        byteLength: 9,
        read: () => assert.fail('encoded bytes are not pixels'),
      }),
      imagePixels: (image) => {
        reads.push(image);
        return { width: 2, height: 1, pixels: new Uint8Array(8) };
      },
    },
  );
  const draw = [{ op: 'image', resource, rect: { x: 0, y: 0, width: 2, height: 1 } }];
  for (let index = 0; index < 3; index++) {
    const lease = new Lease();
    assert.equal(display.submit(frame(metrics, draw), lease).status, 'accepted');
    surfaces[0].complete();
    display.pollCompletedFrames();
  }
  assert.deepEqual(reads, [resource]);
  assert.deepEqual([...surfaces[0].images], [[1, { generation: 1, width: 2, height: 1 }]]);
  report.retire(resourceKey(resource));
  assert.equal(surfaces[0].images.size, 0);
  display.dispose();
});

test('a paragraph is rasterized when a frame asks, then drawn from the kept raster', async () => {
  const resource = { id: 'text', generation: 1 };
  const rasters = [];
  const { display, surfaces, report, metrics } = await open(
    'webgl2',
    {},
    {
      resourceSource: () => ({ kind: 'paragraph', input: {}, fonts: [] }),
      paragraphRaster: (paragraph, scale, tile, phase) => {
        rasters.push([paragraph, scale, tile, phase]);
        return {
          left: -2,
          top: -1,
          tiles: [{ x: 0, y: 0, width: 1, height: 1 }],
          pixels: new Uint8Array(4),
        };
      },
    },
  );
  surfaces[0].paragraphs = [1];
  const draw = [{ op: 'paragraph', resource, x: 4, y: 8 }];
  const submit = () => {
    const lease = new Lease();
    assert.equal(display.submit(frame(metrics, draw), lease).status, 'accepted');
    surfaces[0].complete();
    display.pollCompletedFrames();
  };
  submit();
  assert.deepEqual(rasters, [[resource, 2, 2048, 0.25]]);
  assert.deepEqual(surfaces[0].rasters.get(1), {
    generation: 1,
    scale: 2,
    phase: 0.25,
    left: -2,
    top: -1,
    tiles: [{ x: 0, y: 0, width: 1, height: 1 }],
    pixels: new Uint8Array(4),
  });
  assert.equal(surfaces[0].submits.length, 1, 'the refused attempt reached no GPU');

  // Scrolling keeps the raster; only a new raster scale draws the paragraph again.
  submit();
  submit();
  assert.equal(rasters.length, 1);
  surfaces[0].rasterScale = 3;
  submit();
  assert.deepEqual(rasters.at(-1), [resource, 3, 2048, 0.25]);
  assert.deepEqual(
    report.textures.map(([, rasterized]) => rasterized),
    [1, 0, 0, 1],
  );

  report.retire(resourceKey(resource));
  assert.equal(surfaces[0].rasters.size, 0);
  display.dispose();
});

test('a frame whose rasters keep going missing fails instead of looping', async () => {
  const resource = { id: 'text', generation: 1 };
  let calls = 0;
  const { display, surfaces, report, metrics } = await open(
    'webgpu',
    {},
    {
      resourceSource: () => ({ kind: 'paragraph', input: {}, fonts: [] }),
      paragraphRaster: () => {
        calls++;
        return { left: 0, top: 0, tiles: [], pixels: new Uint8Array(0) };
      },
    },
  );
  surfaces[0].paragraphs = [1];
  // A surface that drops each raster at once never has the one the frame needs.
  surfaces[0].registerParagraph = () => {};
  assert.throws(
    () => display.submit(frame(metrics, [{ op: 'paragraph', resource, x: 0, y: 0 }]), new Lease()),
    /vello-webgpu cannot draw this frame: 1 paragraphs need a raster/,
  );
  assert.equal(calls, 2);
  assert.equal(report.failures.at(-1)[0], 'vello-frame');
  display.dispose();
});

test('a frame split for platform views draws each part on its own surface, all or none', async () => {
  const { display, surfaces, events, metrics } = await open();
  const rect = (x) => ({ op: 'rect', rect: { x, y: 0, width: 4, height: 4 }, color: -1 >>> 0 });
  const commands = [rect(0), rect(10), rect(20)];
  const canvas = { id: 'foreground' };
  const composition = {
    background: { start: 0, end: 1, prefix: [], restoreCount: 0 },
    layers: [{ canvas, range: { start: 2, end: 3, prefix: [], restoreCount: 0 } }],
  };
  // The foreground's surface opens on first use; the frame waits for it.
  const first = new Lease();
  assert.deepEqual(display.submit(frame(metrics, commands), first, undefined, composition), {
    status: 'rejected',
    reason: 'busy',
  });
  await settle();
  const [main, layer] = surfaces;
  assert.equal(layer.canvas, canvas);
  assert.ok(layer.programs.size > 0, 'the foreground holds the SDK effects');
  const accepted = display.submit(frame(metrics, commands), first, undefined, composition);
  assert.equal(accepted.status, 'accepted');
  assert.equal(main.submits.length, 1);
  assert.equal(layer.submits.length, 1);
  assert.equal(display.takeCompositionFailure(), undefined);
  // The frame retires once both surfaces are done with it.
  main.complete();
  display.pollCompletedFrames();
  assert.equal(first.returned, undefined);
  layer.complete();
  display.pollCompletedFrames();
  assert.equal(first.returned, 'renderer');

  // A part the foreground refuses reaches no surface, so the whole frame may draw instead.
  const refused = new VelloError('frame-unsupported', 'blend mode clear');
  refused.unsupported = { count: 1, opcodes: [11], pictures: [] };
  layer.next = refused;
  const second = new Lease();
  let thrown;
  try {
    display.submit(frame(metrics, commands), second, undefined, composition);
  } catch (error) {
    thrown = error;
  }
  assert.ok(display.compositionFailed(thrown), String(thrown));
  assert.equal(main.submits.length, 1, 'the background never drew');
  assert.equal(main.staged, undefined, 'nor stays staged');
  assert.equal(second.holder, 'caller');
  assert.ok(layer.disposed, 'the refusing foreground lets its surface go');
  assert.equal(display.submit(frame(metrics, commands), second).status, 'accepted');

  // A foreground that fails to draw after the background did keeps the frame accepted, and
  // the platform views hear why.
  const third = new Lease();
  assert.equal(
    display.submit(frame(metrics, commands), third, undefined, composition).status,
    'rejected',
  );
  await settle();
  const replacement = surfaces[2];
  replacement.presentError = new VelloError('surface-lost', 'context lost');
  assert.equal(
    display.submit(frame(metrics, commands), third, undefined, composition).status,
    'accepted',
  );
  assert.match(display.takeCompositionFailure(), /could not draw the frame: context lost/);
  assert.equal(display.takeCompositionFailure(), undefined);
  main.complete();
  display.pollCompletedFrames();
  assert.equal(third.returned, 'renderer');
  assert.deepEqual(
    events.filter(([kind]) => kind === 'retired').map(([, , result]) => result),
    ['gpu-retired', 'gpu-retired', 'gpu-retired'],
  );
  display.dispose();
});
