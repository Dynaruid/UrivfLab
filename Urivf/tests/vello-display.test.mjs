// SPDX-License-Identifier: BSD-3-Clause
// Submission lifetime of the Vello display, against a surface that records what it receives.
import assert from 'node:assert/strict';
import test from 'node:test';
import { freezeFrame } from '@urivf/core/ui/frame';
import { VelloDisplay } from '../sdk/dist/backends/browser/vello-display.js';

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
  constructor(stage, message) {
    super(message);
    this.name = 'VelloError';
    this.stage = stage;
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
  submit(bytes, target) {
    // As the module does, a surface whose device is gone takes no frame.
    if (this.lostReason) throw new VelloError('surface-lost', this.lostReason);
    if (this.next) {
      const error = this.next;
      this.next = undefined;
      throw error;
    }
    const sequence = new DataView(bytes.buffer, bytes.byteOffset).getFloat64(24, true);
    this.submits.push({ sequence, target });
    return { sequence, drawn: 1 };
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
  const report = { failures: [], refused: [], recovered: 0, lost: [] };
  const display = new VelloDisplay(
    {
      resourceSource: library.resourceSource ?? (() => assert.fail('no resources')),
      setResourceRetirementListener: (listener) => (report.retire = listener),
    },
    owner,
    api,
    async () => ({
      async open(_canvas, kind) {
        const surface = new Surface(kind);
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
