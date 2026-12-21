// SPDX-License-Identifier: BSD-3-Clause
// The renderer backend contract: the same cases against the Ganesh backend and the Vello
// backend that borrows text and fonts from CanvasKit, then the Vello backend of a build that
// supplies no CanvasKit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { freezeFrame } from '@urivf/core/ui/frame';
import { ganeshBackend } from '../sdk/dist/backends/browser/ganesh/backend.js';
import {
  WebBackendServiceError,
  webBackendServices,
} from '../sdk/dist/backends/browser/render-backend.js';
import { velloBackend } from '../sdk/dist/backends/browser/vello/backend.js';
import { borrowedServices } from '../sdk/dist/backends/browser/vello/borrowed.js';
import { testImage, velloRuntime } from './vello-node-runtime.mjs';

const asset = (name) =>
  fs.readFileSync(
    new URL('../sdk/tooling/cli/templates/urivf-app/assets/' + name, import.meta.url),
  );
const owner = Object.freeze({ id: 'backend-contract', generation: 1 });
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
const root = new URL('https://app.example/runtime/');
const noVelloRuntime = async () => assert.fail('no display opens here');

/** A started CanvasKit, as the loader of a build hands it to a backend. */
async function canvasKitRuntime() {
  const ck = await CanvasKitInit();
  return {
    manifest: { initialMemoryBytes: 0 },
    open: (request) => ({
      library: new WebSkiaLibrary(ck, request.createCanvas, request.owner, {}),
      options: {},
    }),
  };
}

const backends = {
  'ganesh-webgl2': async () => ganeshBackend(await canvasKitRuntime(), root),
  'vello-webgpu with borrowed text': async () =>
    velloBackend('vello-webgpu', 'webgpu', noVelloRuntime, {
      runtime: await velloRuntime(),
      borrowed: borrowedServices(await canvasKitRuntime()),
    }),
};

/** Opens a backend and binds the registry of a view, as app start does. */
async function open(t, create, counts = { canvases: 0 }) {
  const backend = (await create())({
    owner,
    createCanvas() {
      counts.canvases++;
      throw new Error('a WebGL2 canvas was requested');
    },
  });
  const resources = new ResourceRegistry();
  backend.bind(resources);
  t.after(async () => {
    resources.dispose();
    await backend.dispose();
  });
  return { backend, counts };
}

const captureOf = (frame) => {
  const capture = { frame, retain: () => capture, onRetire: () => () => {}, dispose() {} };
  return capture;
};
const red = () =>
  freezeFrame({ owner, sequence: 1, metrics }, [
    { op: 'rect', rect: { x: 0, y: 0, width: 20, height: 20 }, color: 0xffff0000 },
  ]);

for (const [name, create] of Object.entries(backends)) {
  test(`${name}: fonts register and text lays out and answers queries`, async (t) => {
    const { backend } = await open(t, create);
    const font = backend.fonts.registerFont('Noto Sans KR', asset('NotoSansKR.ttf'));
    assert.equal(typeof font.id, 'string');
    const layout = backend.text.layout({
      text: '한글과 English를 섞은 문단',
      width: 80,
      font,
      fontSize: 14,
      locale: 'ko',
      direction: 'ltr',
      scale: 1,
    });
    assert.ok(layout.lines.length > 1, 'the paragraph wraps');
    assert.ok(backend.text.range(layout, 0, 2).length > 0);
    assert.equal(typeof backend.text.hit(layout, 1, 1).position, 'number');
    assert.equal(backend.diagnostics.text.failed, false);
    assert.ok(backend.diagnostics.text.paragraphs >= 1);
    assert.deepEqual(backend.diagnostics.owner, owner);
    // The missing-glyph listener is a property of the font service, kept as set.
    const listener = () => {};
    backend.fonts.onMissingGlyphs = listener;
    assert.equal(backend.fonts.onMissingGlyphs, listener);
    backend.fonts.onMissingGlyphs = undefined;
  });

  test(`${name}: images decode to premultiplied pixels`, async (t) => {
    const { backend } = await open(t, create);
    const frame = backend.images.createRgbaFrame(
      new Uint8Array([255, 0, 0, 128, 0, 255, 0, 255]),
      2,
      1,
    );
    t.after(() => frame.retire());
    const { width, height, pixels } = backend.images.imagePixels(frame.descriptor);
    assert.deepEqual([width, height], [2, 1]);
    assert.deepEqual(Array.from(pixels), [128, 0, 0, 128, 0, 255, 0, 255]);
  });

  test(`${name}: a recorded picture is kept until it retires, once per resource`, async (t) => {
    const { backend } = await open(t, create);
    const descriptor = { id: 'picture', generation: 1, kind: 'picture' };
    const picture = backend.pictures.framePictures.compile(captureOf(red()), descriptor);
    assert.throws(
      () => backend.pictures.framePictures.compile(captureOf(red()), descriptor),
      /Duplicate Web frame picture/,
    );
    picture.retire();
    picture.retire();
    backend.pictures.framePictures.compile(captureOf(red()), descriptor).retire();
    backend.pictures.retirePictures();
  });

  test(`${name}: a path answers hit tests`, async (t) => {
    const { backend } = await open(t, create);
    const { Path } = await import('@urivf/core/ui/path');
    const { Rect } = await import('@urivf/core/ui/rect');
    const path = new Path();
    path.addRect(Rect.fromLTWH(0, 0, 10, 10));
    const snapshot = path.snapshot();
    assert.equal(backend.paths.contains(snapshot, { x: 5, y: 5 }), true);
    assert.equal(backend.paths.contains(snapshot, { x: 15, y: 5 }), false);
  });

  test(`${name}: the lifetime members answer without a display`, async (t) => {
    const { backend } = await open(t, create);
    assert.equal(backend.capabilities.completion, 'gpu-retired');
    assert.equal(backend.capabilities.notifications, 'submitted-and-retired');
    backend.updateMetrics(metrics);
    backend.setVisible(false);
    backend.setVisible(true);
    assert.ok(['shared', 'compatible'].includes(backend.wasmMemory));
    assert.deepEqual(backend.unavailableServices, []);
  });
}

test('Ganesh has a worker route and draws captures on its own context', async (t) => {
  const { backend, counts } = await open(t, backends['ganesh-webgl2']);
  assert.equal(typeof backend.workerRoute, 'function');
  assert.equal(backend.dialogWindows, true);
  assert.deepEqual(backend.borrowedServices, []);
  // No CanvasKit surface is open in this process, so the capture asks for a WebGL2 canvas.
  assert.throws(() => backend.pictures.rasterize(captureOf(red()), 40, 20));
  assert.equal(counts.canvases, 1);
});

test('Vello borrows text and fonts alone, and captures without CanvasKit', async (t) => {
  const create = backends['vello-webgpu with borrowed text'];
  const { backend, counts } = await open(t, create);
  assert.equal(backend.workerRoute, undefined);
  assert.equal(backend.dialogWindows, true);
  assert.deepEqual(backend.borrowedServices, ['text-fonts']);

  // A capture is an image at once. It is drawn by the surface that first shows it, so
  // nothing asks for a canvas, and its bytes wait for that surface.
  const image = backend.pictures.rasterize(captureOf(red()), 40, 20);
  assert.deepEqual([image.width, image.height, image.descriptor.kind], [40, 20, 'image']);
  await assert.rejects(image.readBytes('rawRgba'), /surface of its view, not open/);
  const later = await backend.pictures.rasterizeAsync(captureOf(red()), 40, 20);
  for (const each of [image, later]) each.retire();
  assert.equal(counts.canvases, 0);

  // A font asset goes to CanvasKit and an image asset to the Vello module.
  const font = backend.images.decode(
    { id: 'font', kind: 'font', sha256: '', fontFamily: 'Noto Sans KR' },
    asset('NotoSansKR.ttf'),
  );
  const decoded = backend.images.decode(
    { id: 'image', kind: 'image', sha256: '' },
    testImage('quad.png'),
  );
  assert.deepEqual([font.descriptor.kind, decoded.descriptor.kind], ['font', 'image']);
  const { width, height } = backend.images.imagePixels(decoded.descriptor);
  assert.deepEqual([width, height], [8, 6]);
  decoded.retire();
  font.retire();

  // WebGL2 Vello cannot draw into the canvas of another window.
  const webgl2 = velloBackend('vello-webgl2', 'webgl2', noVelloRuntime, {
    runtime: await velloRuntime(),
    borrowed: borrowedServices(await canvasKitRuntime()),
  });
  const { backend: inView } = await open(t, async () => webgl2);
  assert.equal(inView.dialogWindows, false);
});

test('Vello without CanvasKit has every service but text and fonts', async (t) => {
  const { backend, counts } = await open(t, async () =>
    velloBackend('vello-webgpu', 'webgpu', noVelloRuntime, { runtime: await velloRuntime() }),
  );
  assert.deepEqual(backend.borrowedServices, []);
  assert.deepEqual(backend.unavailableServices, ['text-fonts']);
  assert.ok(webBackendServices.includes('text-fonts'));
  assert.equal(backend.workerRoute, undefined);
  assert.equal(backend.wasmMemory, 'compatible');
  assert.deepEqual(backend.diagnostics.owner, owner);
  assert.equal(backend.diagnostics.text.paragraphs, 0);
  backend.updateMetrics(metrics);
  backend.setVisible(true);

  // Shapes and recorded pictures need nothing from CanvasKit.
  const descriptor = { id: 'picture', generation: 1, kind: 'picture' };
  const picture = backend.pictures.framePictures.compile(captureOf(red()), descriptor);
  assert.equal(picture.bytes, 0);
  assert.throws(
    () => backend.pictures.framePictures.compile(captureOf(red()), descriptor),
    /Duplicate Web frame picture/,
  );
  picture.retire();
  picture.retire();
  backend.pictures.retirePictures();

  // Nor do images, captures and path queries: the Vello module has them.
  const frame = backend.images.createRgbaFrame(new Uint8Array([255, 0, 0, 128]), 1, 1);
  assert.deepEqual(
    Array.from(backend.images.imagePixels(frame.descriptor).pixels),
    [128, 0, 0, 128],
  );
  const codec = await backend.images.instantiateCodec(testImage('frames.gif'));
  assert.deepEqual([codec.frameCount, codec.repetitionCount], [3, 2]);
  const animated = await codec.getNextFrame();
  assert.deepEqual([animated.width, animated.height, animated.duration], [8, 6, 100]);
  const decoded = backend.images.decode(
    { id: 'image', kind: 'image', sha256: '' },
    testImage('quad.jpg'),
  );
  const capture = backend.pictures.rasterize(captureOf(red()), 40, 20);
  assert.deepEqual([capture.width, capture.height], [40, 20]);
  const { Path } = await import('@urivf/core/ui/path');
  const { Rect } = await import('@urivf/core/ui/rect');
  const path = new Path();
  path.addOval(Rect.fromLTWH(0, 0, 10, 10));
  assert.equal(backend.paths.contains(path.snapshot(), { x: 5, y: 5 }), true);
  assert.equal(backend.paths.contains(path.snapshot(), { x: 0.5, y: 0.5 }), false);
  codec.dispose();
  for (const each of [frame, animated, decoded, capture]) each.retire();

  // The foreground of a native platform view needs pixels within its frame, which a GPU
  // that is read back later cannot give; the build names that, not a missing CanvasKit.
  assert.throws(
    () => backend.pictures.rasterPlatformView(red(), { start: 0, end: 1 }, { x: 0, y: 0 }),
    (error) =>
      !(error instanceof WebBackendServiceError) &&
      /vello-webgpu has no pixels for the foreground of a native platform view/.test(error.message),
  );

  const fails = (call) =>
    assert.throws(call, (error) => {
      assert.ok(error instanceof WebBackendServiceError);
      assert.equal(error.service, 'text-fonts');
      assert.equal(error.profile, 'vello-webgpu');
      assert.match(error.message, /vello-webgpu has no text-fonts service/);
      assert.match(error.message, /build does not supply/);
      return true;
    });
  fails(() => backend.text.layout({ text: 'a' }));
  fails(() => backend.fonts.registerFont('Family', new Uint8Array(4)));
  fails(() => backend.fonts.registerFallbackFont(undefined, new Uint8Array(4)));
  fails(() => backend.images.decode({ id: 'font', kind: 'font', sha256: '' }, new Uint8Array(4)));
  assert.equal(counts.canvases, 0);
});
