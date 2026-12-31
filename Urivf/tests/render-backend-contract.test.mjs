// SPDX-License-Identifier: BSD-3-Clause
// The renderer backend contract: the same cases against the Ganesh backend and the backends of the
// Wasm modules, which have every service of their own and start no CanvasKit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { freezeFrame } from '@urivf/core/ui/frame';
import { ganeshBackend } from '../sdk/dist/backends/browser/ganesh/backend.js';
import { engines, engineTest, testImage } from './engine-node-runtime.mjs';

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
  ...Object.fromEntries(
    engines.map(({ profiles, runtime, backend }) => [
      profiles.webgpu,
      async () => backend({ runtime: await runtime() }),
    ]),
  ),
};
const missing = Object.fromEntries(engines.map(({ profiles, skip }) => [profiles.webgpu, skip]));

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
  const contract = (what, body) => test(`${name}: ${what}`, { skip: missing[name] ?? false }, body);
  contract('fonts register and text lays out and answers queries', async (t) => {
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

  contract('images decode to premultiplied pixels', async (t) => {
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

  contract('a recorded picture is kept until it retires, once per resource', async (t) => {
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

  contract('a path answers hit tests', async (t) => {
    const { backend } = await open(t, create);
    const { Path } = await import('@urivf/core/ui/path');
    const { Rect } = await import('@urivf/core/ui/rect');
    const path = new Path();
    path.addRect(Rect.fromLTWH(0, 0, 10, 10));
    const snapshot = path.snapshot();
    assert.equal(backend.paths.contains(snapshot, { x: 5, y: 5 }), true);
    assert.equal(backend.paths.contains(snapshot, { x: 15, y: 5 }), false);
  });

  contract('the lifetime members answer without a display', async (t) => {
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

engineTest('has every service of its own and asks for no canvas', async (t, renderer) => {
  const { backend, counts } = await open(t, backends[renderer.profiles.webgpu]);
  assert.equal(backend.workerRoute, undefined);
  assert.equal(backend.dialogWindows, true);
  assert.deepEqual(backend.borrowedServices, []);
  assert.deepEqual(backend.unavailableServices, []);
  assert.equal(backend.wasmMemory, 'compatible');
  assert.deepEqual(backend.diagnostics.owner, owner);
  assert.equal(backend.diagnostics.text.paragraphs, 0);

  // A capture is an image at once. It is drawn by the surface that first shows it, so
  // nothing asks for a canvas, and its bytes wait for that surface.
  const image = backend.pictures.rasterize(captureOf(red()), 40, 20);
  assert.deepEqual([image.width, image.height, image.descriptor.kind], [40, 20, 'image']);
  await assert.rejects(image.readBytes('rawRgba'), /surface of its view, not open/);
  const later = await backend.pictures.rasterizeAsync(captureOf(red()), 40, 20);
  for (const each of [image, later]) each.retire();

  // A recorded picture keeps its frame and no native object.
  const descriptor = { id: 'picture', generation: 1, kind: 'picture' };
  const picture = backend.pictures.framePictures.compile(captureOf(red()), descriptor);
  assert.equal(picture.bytes, 0);
  picture.retire();
  backend.pictures.retirePictures();

  // A font asset and an image asset both go to the store of the module. A font named
  // by no family takes the name its file gives, and a fallback family is kept once.
  const font = backend.images.decode(
    { id: 'font', kind: 'font', sha256: '', fontFamily: 'Noto Sans KR' },
    asset('NotoSansKR.ttf'),
  );
  const unnamed = backend.images.decode(
    { id: 'unnamed', kind: 'font', sha256: '' },
    asset('NotoSansKR.ttf'),
  );
  assert.equal(backend.fonts.registerFallbackFont('Fallback', asset('NotoSansKR.ttf')), true);
  assert.equal(backend.fonts.registerFallbackFont('Fallback', asset('NotoSansKR.ttf')), false);
  const decoded = backend.images.decode(
    { id: 'image', kind: 'image', sha256: '' },
    testImage('quad.png'),
  );
  assert.deepEqual([font.descriptor.kind, decoded.descriptor.kind], ['font', 'image']);
  const { width, height } = backend.images.imagePixels(decoded.descriptor);
  assert.deepEqual([width, height], [8, 6]);
  assert.throws(
    () => backend.images.decode({ id: 'bad', kind: 'font', sha256: '' }, new Uint8Array(64)),
    (error) => error.name === renderer.errorName && error.stage === 'text-font',
  );
  const codec = await backend.images.instantiateCodec(testImage('frames.gif'));
  assert.deepEqual([codec.frameCount, codec.repetitionCount], [3, 2]);
  const animated = await codec.getNextFrame();
  assert.deepEqual([animated.width, animated.height, animated.duration], [8, 6, 100]);
  codec.dispose();
  for (const each of [animated, decoded, unnamed, font]) each.retire();

  // The foreground of a native platform view is drawn by the surface of the view's display,
  // and none is open here.
  assert.throws(
    () => backend.pictures.rasterPlatformView(red(), { start: 0, end: 1 }, { x: 0, y: 0 }),
    /draws a native foreground on the GPU surface of its view, not open/,
  );
  assert.equal(counts.canvases, 0);

  if (!renderer.profiles.webgl2) return;
  // WebGL2 palettev cannot draw into the canvas of another window.
  const webgl2 = renderer.backend({ runtime: await renderer.runtime() }, 'webgl2');
  const { backend: inView } = await open(t, async () => webgl2);
  assert.equal(inView.dialogWindows, false);
});

engineTest('a view whose runtime did not start says so in each service', async (t, renderer) => {
  const { backend, counts } = await open(t, async () => renderer.backend());
  // Nothing is borrowed and nothing waits for CanvasKit: the display reports the runtime.
  assert.deepEqual(backend.borrowedServices, []);
  assert.deepEqual(backend.unavailableServices, []);
  assert.equal(backend.diagnostics.text.paragraphs, 0);
  const fails = (call) =>
    assert.throws(call, (error) =>
      error.message.includes(`The ${renderer.engine.name} runtime did not start`),
    );
  fails(() => backend.fonts.registerFont('Family', asset('NotoSansKR.ttf')));
  fails(() => backend.fonts.registerFallbackFont(undefined, asset('NotoSansKR.ttf')));
  fails(() =>
    backend.images.decode({ id: 'font', kind: 'font', sha256: '' }, asset('NotoSansKR.ttf')),
  );
  fails(() => backend.images.createRgbaFrame(new Uint8Array(4), 1, 1));
  const { Path } = await import('@urivf/core/ui/path');
  const { Rect } = await import('@urivf/core/ui/rect');
  const path = new Path();
  path.addRect(Rect.fromLTWH(0, 0, 10, 10));
  fails(() => backend.paths.contains(path.snapshot(), { x: 5, y: 5 }));
  // Shapes and recorded pictures need nothing of the module.
  const descriptor = { id: 'picture', generation: 1, kind: 'picture' };
  backend.pictures.framePictures.compile(captureOf(red()), descriptor).retire();
  assert.equal(counts.canvases, 0);
});
