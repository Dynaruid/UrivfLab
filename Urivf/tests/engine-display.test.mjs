// SPDX-License-Identifier: BSD-3-Clause
// Submission lifetime of the display of a Wasm renderer, against a surface that records what it
// receives.
import assert from 'node:assert/strict';
import test from 'node:test';
import { freezeFrame, resourceKey } from '@urivf/core/ui/frame';
import { EngineDisplay } from '../sdk/dist/backends/browser/engine/display.js';
import { engines, engineTest as each } from './engine-node-runtime.mjs';

/** The module is played by a class of this file, so nothing has to be built. */
const engineTest = (name, body) => each(name, body, { startsModule: false });
const owner = Object.freeze({ id: 'engine-display', generation: 1 });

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

/** What a loader throws, under its own name. */
class ModuleError extends Error {
  constructor(stage, message, name = 'PalettevError') {
    super(message);
    this.name = name;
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
  images = new Map();
  /** Paragraph layouts by wire identity, as the surface took them from the view's store. */
  paragraphs = new Map();
  /** How often a frame was staged, accepted or not. */
  stages = 0;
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
  registerStoredImage(id, generation, resources, stored) {
    assert.ok(!this.images.has(id), 'an image identity is registered once');
    this.images.set(id, { generation, resources, stored });
  }
  renders = [];
  renderImage(id, generation, bytes, width, height) {
    assert.ok(!this.images.has(id), 'an image identity is registered once');
    if (this.lostReason) throw new ModuleError('surface-lost', this.lostReason);
    if (this.next) {
      const error = this.next;
      this.next = undefined;
      throw error;
    }
    this.renders.push({
      id,
      held: [...this.pictures.keys(), ...this.images.keys()],
      paragraphs: [...this.paragraphs.keys()],
    });
    this.images.set(id, { generation, width, height, bytes: bytes.byteLength });
    return { sequence: 0, drawn: 1 };
  }
  /** Reads the GPU has not answered yet. */
  reads = [];
  readImage(id) {
    assert.ok(this.images.has(id), 'only a held image is read');
    return new Promise((resolve, reject) => this.reads.push({ id, resolve, reject }));
  }
  releaseImage(id) {
    this.images.delete(id);
  }
  registerStoredParagraph(id, generation, resources, stored) {
    assert.ok(!this.paragraphs.has(id), 'a paragraph identity is registered once');
    this.paragraphs.set(id, { generation, resources, stored });
  }
  releaseParagraph(id) {
    this.paragraphs.delete(id);
  }
  programs = new Map();
  registerProgram(id, program) {
    this.programs.set(id, program);
  }
  takeTextureStats() {
    return {
      images: this.images.size,
      imageBytes: 0,
      paragraphs: this.paragraphs.size,
      glyphPictures: 0,
      glyphPictureBytes: 0,
      glyphAtlasBytes: 0,
      shapePictures: 0,
      shapePictureBytes: 0,
      shapePicturesDrawn: 0,
      shapePicturesMade: 0,
      shapesBlurred: 0,
      uploads: 0,
      uploadBytes: 0,
      keptPictures: 0,
      keptPictureBytes: 0,
      keptPicturesDrawn: 0,
      keptPicturesMade: 0,
      keptPicturesShifted: 0,
      clipsShifted: 0,
      framePictures: [],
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
    this.stages++;
    // As the module does, a surface whose device is gone takes no frame.
    if (this.lostReason) throw new ModuleError('surface-lost', this.lostReason);
    if (this.next) {
      const error = this.next;
      this.next = undefined;
      throw error;
    }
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
  discarded = 0;
  discard() {
    this.discarded++;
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
  dispose() {
    this.disposed = true;
  }
}

const lastApi = ({ profiles }) => Object.keys(profiles).at(-1);
const lastProfile = ({ profiles }) => Object.values(profiles).at(-1);
/** Every GPU API of a renderer opens the same display; the last is WebGL2 where it draws with it. */
async function open(renderer, api = lastApi(renderer), options = {}, library = {}) {
  const surfaces = [];
  const report = {
    failures: [],
    refused: [],
    recovered: 0,
    lost: [],
    textures: [],
    pipelines: [],
  };
  const source = library.resourceSource ?? (() => assert.fail('no resources'));
  // One supplier per kind, as the backend gives the display.
  const display = new EngineDisplay(
    renderer.engine,
    {
      kindOf: (resource) => source(resource).kind,
      pictures: { frame: (resource) => source(resource).frame },
      images: {
        source: library.imageSource ?? (() => assert.fail('no images')),
        setCaptureTarget: (target) => (report.captures = target),
      },
      paragraphs: { source: library.paragraphSource ?? (() => assert.fail('no paragraphs')) },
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
      textures: (stats) => report.textures.push(stats.paragraphs),
      pipelines: (counts) => report.pipelines.push(counts),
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

engineTest(
  'an accepted frame keeps its lease until the GPU completes it, once',
  async (_, renderer) => {
    const { display, surfaces, events, metrics } = await open(renderer);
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
  },
);

engineTest(
  'a frame is checked before the surface sees it, and a refused lease stays with the caller',
  async (_, renderer) => {
    const { display, surfaces, metrics } = await open(renderer);
    const lease = new Lease();
    const stale = viewMetrics(100, 50, { viewportGeneration: 2 });
    assert.deepEqual(display.submit(frame(stale), lease), { status: 'rejected', reason: 'stale' });
    display.setVisible(false);
    assert.deepEqual(display.submit(frame(metrics), lease), { status: 'rejected', reason: 'busy' });
    display.setVisible(true);
    // Two frames in flight fill the display, or three where completion is reported late.
    const late = renderer.engine.lateCompletion?.includes(lastApi(renderer)) ? 1 : 0;
    for (let i = 0; i < 2 + late; i++) display.submit(frame(metrics), new Lease());
    assert.deepEqual(display.submit(frame(metrics), lease), { status: 'rejected', reason: 'busy' });
    surfaces[0].complete();
    display.pollCompletedFrames();
    // A view larger than the GPU accepts waits for a smaller one.
    surfaces[0].maxDimension = 150;
    assert.deepEqual(display.submit(frame(metrics), lease), {
      status: 'rejected',
      reason: 'oversize',
    });
    assert.equal(surfaces[0].submits.length, 2 + late);
    assert.equal(lease.holder, 'caller');
    display.dispose();
  },
);

engineTest('a frame waits while the pipelines it draws with are compiled', async (_, renderer) => {
  const { display, surfaces, report, metrics } = await open(renderer);
  const [surface] = surfaces;
  const lease = new Lease();
  const busy = { status: 'rejected', reason: 'busy' };
  let compiling = true;
  surface.compiling = () => compiling;
  // The page goes on building its widgets while they are compiled.
  assert.equal(display.canBuildFrame(), true);
  // The frame is staged, which tells the surface what effects it runs, and is not presented:
  // the staged plan is dropped, and the lease stays with the caller.
  const first = frame(metrics);
  assert.deepEqual(display.submit(first, lease), busy);
  assert.equal(surface.stages, 1);
  assert.equal(surface.discarded, 1);
  assert.equal(surface.submits.length, 0);
  assert.equal(lease.holder, 'caller');
  // The same frame comes again on every tick and is not staged for that.
  assert.deepEqual(display.submit(first, lease), busy);
  assert.deepEqual(display.submit(first, lease), busy);
  assert.equal(surface.stages, 1);
  // A newer frame may run other effects, so it is staged once as well.
  const second = frame(metrics);
  assert.deepEqual(display.submit(second, lease), busy);
  assert.deepEqual(display.submit(second, lease), busy);
  assert.equal(surface.stages, 2);
  assert.equal(surface.discarded, 2);
  assert.deepEqual(report.pipelines, []);
  // It is drawn when the pipelines are done, and the counts are reported with it.
  compiling = false;
  const counts = { declared: 96, ahead: 12, late: 0, unseen: 0 };
  surface.pipelineCounts = () => counts;
  assert.equal(display.submit(second, lease).status, 'accepted');
  assert.equal(surface.stages, 3);
  assert.equal(surface.submits.length, 1);
  assert.deepEqual(report.pipelines, [counts]);
  assert.deepEqual(report.failures, []);
  display.dispose();
});

engineTest(
  'a late report of completion lets a third frame through only while the oldest is young',
  async (_, renderer) => {
    const late = renderer.engine.lateCompletion ?? [];
    for (const api of Object.keys(renderer.profiles)) {
      let now = 1000;
      const { display, surfaces, metrics } = await open(renderer, api, { now: () => now });
      // The frame clock asks every 6 ms, as a 165 Hz display does, and a frame takes 4 ms.
      const tick = (time) => ((now = time), display.pollCompletedFrames());
      for (let time = 1000; time <= 1036; time += 6) tick(time);
      const submit = (time) => ((now = time), display.submit(frame(metrics), new Lease()).status);
      const [surface] = surfaces;
      assert.equal(submit(1040), 'accepted');
      tick(1042);
      assert.equal(submit(1046), 'accepted');
      tick(1048);
      // The first frame is 8 ms old: its report is late, not the GPU.
      assert.equal(display.canBuildFrame(), late.includes(api), api);
      if (late.includes(api)) {
        // Built while there was room, the frame is taken although the first is now 12 ms old.
        assert.equal(submit(1052), 'accepted');
        tick(1054);
        assert.equal(display.canBuildFrame(), false, 'three frames fill the display');
        surface.done.push(surface.submits[0].sequence);
        tick(1060);
        // Two wait again, and the older of them for more than two intervals: the GPU is behind.
        assert.equal(display.canBuildFrame(), false);
        surface.done.push(surface.submits[1].sequence);
        tick(1066);
        assert.equal(display.canBuildFrame(), true);
      } else assert.equal(submit(1052), 'rejected');
      display.dispose();
    }
  },
);

engineTest(
  'a frame with commands the renderer cannot draw fails the view before the GPU',
  async (_, renderer) => {
    const { display, surfaces, report, metrics } = await open(renderer);
    const error = new ModuleError('frame-unsupported', 'paragraph (9) is not drawn yet');
    error.unsupported = { count: 3, opcodes: [9, 21], pictures: [] };
    surfaces[0].next = error;
    const lease = new Lease();
    assert.throws(
      () => display.submit(frame(metrics), lease),
      (thrown) =>
        thrown.message.startsWith(lastProfile(renderer) + ' cannot draw this frame: paragraph') &&
        thrown.cause === error,
    );
    assert.equal(lease.holder, 'caller');
    assert.deepEqual(report.refused, [error.unsupported]);
    // The display does not ask for the same frame again.
    assert.equal(display.canBuildFrame(), false);
    display.dispose();
  },
);

engineTest(
  'a frame the GPU may hold is unknown, and its lease is not returned by the display',
  async (_, renderer) => {
    const { display, surfaces, metrics } = await open(renderer);
    // Only a trap leaves the frame's state unknown: every other stage fails before the GPU.
    surfaces[0].next = new ModuleError('panic', 'unreachable');
    const lease = new Lease();
    const result = display.submit(frame(metrics), lease);
    assert.equal(result.status, 'unknown');
    assert.match(result.reason, /unreachable/);
    assert.equal(lease.holder, 'caller');
    display.dispose();
    assert.equal(lease.returned, undefined);
  },
);

engineTest(
  'a lost WebGPU device discards frames in flight and opens a new surface',
  async (_, renderer) => {
    const pictureFrame = freezeFrame({ owner, sequence: 1, metrics: viewMetrics() }, [
      { op: 'clear', color: 0xff000000 },
    ]);
    const resource = { id: 'picture', generation: 1 };
    const { display, surfaces, report, events, metrics } = await open(
      renderer,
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
  },
);

engineTest(
  'a surface lost again and again is given up instead of reopened in a loop',
  async (_, renderer) => {
    const { display, surfaces, report, metrics } = await open(renderer, 'webgpu');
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
  },
);

test('a WebGL2 loss waits for the canvas to restore its context', async () => {
  const renderer = engines.find(({ profiles }) => profiles.webgl2);
  const { display, surfaces, report, metrics } = await open(renderer, undefined);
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

engineTest(
  'closing while a surface reopens drains every lease and drops the late surface',
  async (_, renderer) => {
    const { display, surfaces, metrics } = await open(renderer, 'webgpu');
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
  },
);

engineTest(
  'a retained backing grows ahead of the view and keeps the frame in its corner',
  async (_, renderer) => {
    const { display, surfaces } = await open(renderer, undefined, {
      retainedBackingPixelLimit: 1 << 20,
    });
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
  },
);

engineTest(
  'a display stops listening for retired resources and captures when it closes',
  async (_, renderer) => {
    const { display, report } = await open(renderer, 'webgpu');
    assert.equal(typeof report.retire, 'function');
    assert.equal(typeof report.captures.read, 'function');
    display.dispose();
    assert.equal(report.retire, undefined);
    assert.equal(report.captures, undefined);
  },
);

engineTest(
  'an image is taken from the store once, and its texture goes when the image retires',
  async (_, renderer) => {
    const resource = { id: 'image', generation: 1 };
    const store = { name: 'the store of the view' };
    const asked = [];
    const { display, surfaces, report, metrics } = await open(
      renderer,
      'webgpu',
      {},
      {
        resourceSource: () => ({ kind: 'image' }),
        imageSource: (image) => {
          asked.push(image);
          return { kind: 'stored', resources: store, stored: 7, bytes: 8 };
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
    // The same identity and generation on the same surface is used again, not uploaded again.
    assert.deepEqual(asked, [resource]);
    assert.deepEqual(
      [...surfaces[0].images],
      [[1, { generation: 1, resources: store, stored: 7 }]],
    );

    // The surface that follows a loss takes the pixels from the store again.
    surfaces[0].lostReason = 'device destroyed';
    display.submit(frame(metrics, draw), new Lease());
    await settle();
    assert.equal(display.submit(frame(metrics, draw), new Lease()).status, 'accepted');
    assert.deepEqual(
      [...surfaces[1].images.values()],
      [{ generation: 1, resources: store, stored: 7 }],
    );
    assert.equal(asked.length, 2);

    report.retire(resourceKey(resource));
    assert.equal(surfaces[1].images.size, 0);
    display.dispose();
  },
);

/** A capture whose recording draws a picture and a paragraph. */
function captureLibrary() {
  const metrics = viewMetrics();
  const picture = { id: 'picture', generation: 1 },
    text = { id: 'text', generation: 1 },
    capture = { id: 'capture', generation: 1 };
  const inner = freezeFrame({ owner, sequence: 1, metrics }, [{ op: 'clear', color: 0xff000000 }]);
  const recording = freezeFrame({ owner, sequence: 2, metrics }, [
    { op: 'drawPicture', resource: picture },
    { op: 'paragraph', resource: text, x: 0, y: 0 },
  ]);
  const store = { name: 'the store of the view' },
    sources = [];
  return {
    capture,
    store,
    sources,
    draw: [{ op: 'image', resource: capture, rect: { x: 0, y: 0, width: 30, height: 20 } }],
    library: {
      resourceSource: (resource) =>
        resource.id === 'picture'
          ? { kind: 'picture', frame: inner }
          : { kind: resource.id === 'text' ? 'paragraph' : 'image' },
      imageSource: () => ({ kind: 'capture', frame: recording, width: 30, height: 20 }),
      paragraphSource: (paragraph) => {
        sources.push(paragraph.id);
        return { resources: store, stored: 7 };
      },
    },
  };
}

engineTest(
  'a capture is drawn from its recording by each surface that shows it, once',
  async (_, renderer) => {
    const { capture, store, sources, draw, library } = captureLibrary();
    const { display, surfaces, report, metrics } = await open(renderer, 'webgpu', {}, library);
    // The recording's picture is identity 1, its paragraph 2 and the capture itself 3.
    const submit = (surface) => {
      assert.equal(display.submit(frame(metrics, draw), new Lease()).status, 'accepted');
      surface.complete();
      display.pollCompletedFrames();
    };
    submit(surfaces[0]);
    submit(surfaces[0]);
    // What the recording draws reached the surface first: its picture, and its paragraph as the
    // layout the view's store holds. Later frames draw the kept texture by identity.
    assert.deepEqual(surfaces[0].renders, [{ id: 3, held: [1], paragraphs: [2] }]);
    assert.deepEqual(sources, ['text']);
    assert.deepEqual(surfaces[0].paragraphs.get(2), { generation: 1, resources: store, stored: 7 });
    assert.deepEqual(surfaces[0].images.get(3).width, 30);

    // Another device cannot use the texture: the next surface draws the recording again.
    surfaces[0].lostReason = 'device destroyed';
    display.submit(frame(metrics, draw), new Lease());
    await settle();
    // Identities are never used twice: the picture is 4 now, the paragraph 5, the capture 6.
    submit(surfaces[1]);
    assert.deepEqual(surfaces[1].renders, [{ id: 6, held: [4], paragraphs: [5] }]);
    assert.equal(sources.length, 2);

    // So does the surface of a platform-view foreground, which has a device of its own.
    const canvas = { id: 'foreground' };
    const composition = {
      background: { start: 0, end: 0, prefix: [], restoreCount: 0 },
      layers: [{ canvas, range: { start: 0, end: 1, prefix: [], restoreCount: 0 } }],
    };
    display.submit(frame(metrics, draw), new Lease(), undefined, composition);
    await settle();
    const layer = surfaces[2];
    assert.equal(
      display.submit(frame(metrics, draw), new Lease(), undefined, composition).status,
      'accepted',
    );
    assert.deepEqual(layer.renders, [{ id: 6, held: [4], paragraphs: [5] }]);
    assert.equal(surfaces[1].renders.length, 1, "the display's own surface kept its texture");

    // Retiring the capture frees its texture on every surface that drew it.
    report.retire(resourceKey(capture));
    assert.equal(surfaces[1].images.size, 0);
    assert.equal(layer.images.size, 0);
    display.dispose();
  },
);

engineTest(
  'a capture is drawn or read when asked, without failing the display',
  async (_, renderer) => {
    const { capture, draw, library } = captureLibrary();
    const { display, surfaces, report, metrics } = await open(renderer, undefined, {}, library);
    const [surface] = surfaces;

    // Drawing ahead of any frame reports a recording the renderer cannot draw to the caller.
    const refused = new ModuleError('frame-unsupported', 'runtime shader without a GPU program');
    surface.next = refused;
    assert.throws(
      () => report.captures.draw(capture),
      (error) => error === refused,
    );
    assert.equal(display.canBuildFrame(), true, 'the view goes on');
    assert.equal(surface.images.size, 0, 'nothing of the capture is held');
    report.captures.draw(capture);
    assert.equal(surface.renders.length, 1);

    // A read copies the texture back; nothing is drawn again, and frames use the same texture.
    const read = report.captures.read(capture);
    assert.deepEqual(
      surface.reads.map(({ id }) => id),
      [3],
    );
    surface.reads[0].resolve(new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual(Array.from(await read), [1, 2, 3, 4]);
    assert.equal(display.submit(frame(metrics, draw), new Lease()).status, 'accepted');
    assert.equal(surface.renders.length, 1);

    // A read the GPU has not answered is rejected by a loss, once, and by closing.
    const lost = report.captures.read(capture);
    if (renderer.profiles.webgl2) display.lose();
    else {
      // No canvas event tells of a lost WebGPU device; the next poll finds it.
      surface.lostReason = 'Destroyed: device destroyed';
      display.pollCompletedFrames();
    }
    await assert.rejects(lost, /lost before the capture was read/);
    surface.reads[1].resolve(new Uint8Array(4));
    if (renderer.profiles.webgl2) {
      // Until the canvas restores its context a draw waits for the next surface and a read
      // says so. A WebGPU display opens the next one by itself.
      report.captures.draw(capture);
      await assert.rejects(report.captures.read(capture), /no surface to read the capture from/);
      display.restore();
    }
    await settle();
    const closing = report.captures.read(capture);
    assert.equal(surfaces[1].renders.length, 1, 'the new surface drew the capture for the read');
    display.dispose();
    await assert.rejects(closing, /closed before the capture was read/);
  },
);

engineTest(
  'capture map failures respect device loss observed at the next poll',
  async (_, renderer) => {
    const { capture, library } = captureLibrary();
    const { display, surfaces, report } = await open(renderer, 'webgpu', {}, library);
    const [surface] = surfaces;
    const error = new ModuleError('image-read', 'buffer mapping failed');
    const ordinary = report.captures.read(capture);
    surface.reads[0].reject(error);
    await Promise.resolve();
    display.pollCompletedFrames();
    await assert.rejects(ordinary, (reason) => reason === error);
    const lost = report.captures.read(capture);
    surface.reads[1].reject(error);
    await Promise.resolve();
    surface.lostReason = 'device lost';
    display.pollCompletedFrames();
    await assert.rejects(lost, /lost before the capture was read/);
    await settle();
    assert.equal(surfaces.length, 2);
    display.dispose();
  },
);

engineTest(
  'a paragraph reaches each surface once, as the layout its view holds',
  async (_, renderer) => {
    const resource = { id: 'text', generation: 1 };
    const store = { name: 'the store of the view' };
    let sources = 0;
    const { display, surfaces, report, metrics } = await open(
      renderer,
      undefined,
      {},
      {
        resourceSource: () => ({ kind: 'paragraph' }),
        paragraphSource: (paragraph) => {
          assert.deepEqual(paragraph, resource);
          sources++;
          return { resources: store, stored: 41 };
        },
      },
    );
    const submit = (surface, x, composition) => {
      const draw = [{ op: 'paragraph', resource, x, y: 8 }];
      const result = display.submit(frame(metrics, draw), new Lease(), undefined, composition);
      assert.equal(result.status, 'accepted');
      surface.complete();
      display.pollCompletedFrames();
    };
    submit(surfaces[0], 4);
    // The surface took the layout by identity: nothing was drawn into pixels and handed over.
    assert.deepEqual(surfaces[0].paragraphs.get(1), {
      generation: 1,
      resources: store,
      stored: 41,
    });
    assert.equal(surfaces[0].registerParagraph, undefined);

    // Moving or scrolling the paragraph registers nothing again, and each frame is staged once.
    submit(surfaces[0], 40);
    submit(surfaces[0], -400);
    assert.equal(sources, 1);
    assert.equal(surfaces[0].stages, 3);
    assert.deepEqual(report.textures, [1, 1, 1]);

    // The surface of a platform-view foreground has a device of its own and takes it as well.
    const canvas = { id: 'foreground' };
    const composition = {
      background: { start: 0, end: 0, prefix: [], restoreCount: 0 },
      layers: [{ canvas, range: { start: 0, end: 1, prefix: [], restoreCount: 0 } }],
    };
    display.submit(
      frame(metrics, [{ op: 'paragraph', resource, x: 0, y: 0 }]),
      new Lease(),
      undefined,
      composition,
    );
    await settle();
    const layer = surfaces[1];
    submit(surfaces[0], 0, composition);
    assert.deepEqual(layer.paragraphs.get(1), { generation: 1, resources: store, stored: 41 });
    assert.equal(sources, 2);

    // After a loss the next surface receives the layout the view still holds.
    surfaces[0].lostReason = 'context lost';
    display.submit(frame(metrics, [{ op: 'paragraph', resource, x: 0, y: 0 }]), new Lease());
    display.restore();
    await settle();
    const next = surfaces.at(-1);
    assert.notEqual(next, surfaces[0]);
    submit(next, 4);
    assert.deepEqual(
      [...next.paragraphs.values()],
      [{ generation: 1, resources: store, stored: 41 }],
    );
    assert.equal(sources, 3);

    // Retiring the paragraph releases it on every surface that holds it.
    report.retire(resourceKey(resource));
    assert.equal(next.paragraphs.size, 0);
    display.dispose();
  },
);

engineTest(
  'a frame whose glyphs the surface cannot draw fails once, without another attempt',
  async (_, renderer) => {
    const resource = { id: 'text', generation: 1 };
    const { display, surfaces, report, metrics } = await open(
      renderer,
      'webgpu',
      {},
      {
        resourceSource: () => ({ kind: 'paragraph' }),
        paragraphSource: () => ({ resources: {}, stored: 1 }),
      },
    );
    surfaces[0].next = new ModuleError('frame-glyphs', 'paragraph 1: a glyph has no outline');
    assert.throws(
      () =>
        display.submit(frame(metrics, [{ op: 'paragraph', resource, x: 0, y: 0 }]), new Lease()),
      (thrown) =>
        thrown.message.startsWith(
          renderer.profiles.webgpu + ' cannot draw this frame: paragraph 1: a glyph has no outline',
        ),
    );
    assert.equal(surfaces[0].stages, 1);
    assert.equal(surfaces[0].submits.length, 0, 'the frame reached no GPU');
    assert.equal(report.failures.at(-1)[0], renderer.engine.stages.frame);
    display.dispose();
  },
);

engineTest(
  'a frame split for platform views draws each part on its own surface, all or none',
  async (_, renderer) => {
    const { display, surfaces, metrics } = await open(renderer);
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

    display.dispose();
  },
);

engineTest(
  'a rejected foreground stage discards every plan without retrying as a whole frame',
  async (_, renderer) => {
    const { display, surfaces, metrics, report } = await open(renderer);
    const range = (start) => ({ start, end: start + 1, prefix: [], restoreCount: 0 });
    const commands = [0, 1, 2].map((x) => ({
      op: 'rect',
      rect: { x, y: 0, width: 1, height: 1 },
      color: 0xffffffff,
    }));
    const composition = {
      background: range(0),
      layers: [1, 2].map((id) => ({ canvas: { id }, range: range(id) })),
    };
    const first = new Lease();
    assert.equal(
      display.submit(frame(metrics, commands), first, undefined, composition).status,
      'rejected',
    );
    await settle();
    assert.equal(
      display.submit(frame(metrics, commands), first, undefined, composition).status,
      'accepted',
    );
    for (const surface of surfaces) surface.complete();
    display.pollCompletedFrames();
    assert.equal(first.returned, 'renderer');
    const refused = new ModuleError('frame-unsupported', 'effect without WGSL');
    refused.unsupported = {
      count: 1,
      opcodes: [15],
      pictures: [2],
      reasons: ['effect without WGSL'],
    };
    surfaces[2].next = refused;
    const second = new Lease();
    assert.throws(
      () => display.submit(frame(metrics, commands), second, undefined, composition),
      (error) =>
        !display.compositionFailed(error) &&
        error.cause === refused &&
        error.message.startsWith(lastProfile(renderer)) &&
        error.message.includes('effect without WGSL'),
    );
    assert.deepEqual(report.refused, [refused.unsupported]);
    for (const surface of surfaces) {
      assert.equal(surface.submits.length, 1);
      assert.equal(surface.discarded, 1);
      assert.equal(surface.staged, undefined);
      assert.equal(surface.disposed, false);
    }
    assert.equal(second.holder, 'caller');
    display.dispose();
  },
);

engineTest('a lost foreground after present keeps the submitted lease', async (_, renderer) => {
  const { display, surfaces, events, metrics } = await open(renderer);
  const commands = [0, 1].map((x) => ({
    op: 'rect',
    rect: { x, y: 0, width: 1, height: 1 },
    color: 0xffffffff,
  }));
  const composition = {
    background: { start: 0, end: 1, prefix: [], restoreCount: 0 },
    layers: [{ canvas: {}, range: { start: 1, end: 2, prefix: [], restoreCount: 0 } }],
  };
  const [main] = surfaces;
  // A foreground that fails to draw after the background did keeps the frame accepted, and
  // the platform views hear why.
  const lease = new Lease();
  assert.equal(
    display.submit(frame(metrics, commands), lease, undefined, composition).status,
    'rejected',
  );
  await settle();
  const foreground = surfaces[1];
  foreground.presentError = new ModuleError('surface-lost', 'context lost');
  assert.equal(
    display.submit(frame(metrics, commands), lease, undefined, composition).status,
    'accepted',
  );
  assert.match(display.takeCompositionFailure(), /could not draw the frame: context lost/);
  assert.equal(display.takeCompositionFailure(), undefined);
  main.complete();
  display.pollCompletedFrames();
  assert.equal(lease.returned, 'renderer');
  assert.deepEqual(
    events.filter(([kind]) => kind === 'retired').map(([, , result]) => result),
    ['gpu-retired'],
  );
  display.dispose();
});

engineTest(
  'a foreground let go with a frame in flight stays until the GPU completes the frame',
  async (_, renderer) => {
    const { display, surfaces, metrics } = await open(renderer);
    const rect = (x) => ({ op: 'rect', rect: { x, y: 0, width: 4, height: 4 }, color: -1 >>> 0 });
    const commands = [rect(0), rect(10)];
    const canvas = { id: 'foreground' };
    const composition = {
      background: { start: 0, end: 1, prefix: [], restoreCount: 0 },
      layers: [{ canvas, range: { start: 1, end: 2, prefix: [], restoreCount: 0 } }],
    };
    display.submit(frame(metrics, commands), new Lease(), undefined, composition);
    await settle();
    const [main, layer] = surfaces;
    const lease = new Lease();
    assert.equal(
      display.submit(frame(metrics, commands), lease, undefined, composition).status,
      'accepted',
    );
    // Nothing waits for the GPU: the surface is kept and asked until it reports the frame.
    display.releaseCanvas(canvas);
    assert.ok(!layer.disposed, 'the surface outlives its canvas while its frame is in flight');
    main.complete();
    display.pollCompletedFrames();
    assert.equal(lease.returned, undefined, 'the lease waits for the foreground the frame drew on');
    assert.ok(!layer.disposed);
    layer.complete();
    display.pollCompletedFrames();
    assert.equal(lease.returned, 'renderer');
    assert.ok(layer.disposed, 'the surface goes once its frame is complete');

    // A foreground with nothing in flight goes at once, and one lost while it retires gives
    // its frame up instead of holding the lease.
    const again = new Lease();
    display.submit(frame(metrics, commands), again, undefined, composition);
    await settle();
    const replacement = surfaces[2];
    assert.equal(
      display.submit(frame(metrics, commands), again, undefined, composition).status,
      'accepted',
    );
    display.releaseCanvas(canvas);
    replacement.lostReason = 'context lost';
    main.complete();
    display.pollCompletedFrames();
    assert.ok(replacement.disposed);
    assert.equal(again.returned, 'renderer');
    display.dispose();
  },
);
