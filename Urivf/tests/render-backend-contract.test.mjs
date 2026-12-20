// SPDX-License-Identifier: BSD-3-Clause
// The renderer backend contract: the same cases against the Ganesh backend and the Vello
// backend that borrows its services from CanvasKit, then the Vello backend of a build that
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
  'vello-webgpu with borrowed services': async () =>
    velloBackend(
      'vello-webgpu',
      'webgpu',
      noVelloRuntime,
      borrowedServices(await canvasKitRuntime()),
    ),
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

test('Vello borrows four services, has no worker route and captures on the CPU', async (t) => {
  const create = backends['vello-webgpu with borrowed services'];
  const { backend, counts } = await open(t, create);
  assert.equal(backend.workerRoute, undefined);
  assert.equal(backend.dialogWindows, true);
  assert.deepEqual(backend.borrowedServices, [
    'text-fonts',
    'images',
    'pictures-captures',
    'path-queries',
  ]);
  // Captures must not open a WebGL2 context: under WebGPU the page may have none.
  const image = backend.pictures.rasterize(captureOf(red()), 40, 20);
  t.after(() => image.retire());
  const bytes = await image.readBytes('rawRgba');
  assert.deepEqual(Array.from(bytes.subarray(0, 4)), [255, 0, 0, 255]);
  assert.equal(counts.canvases, 0);

  // WebGL2 Vello cannot draw into the canvas of another window.
  const webgl2 = velloBackend(
    'vello-webgl2',
    'webgl2',
    noVelloRuntime,
    borrowedServices(await canvasKitRuntime()),
  );
  const { backend: inView } = await open(t, async () => webgl2);
  assert.equal(inView.dialogWindows, false);
});

test('Vello without CanvasKit records pictures and names the service a call needs', async (t) => {
  const { backend, counts } = await open(t, async () =>
    velloBackend('vello-webgpu', 'webgpu', noVelloRuntime),
  );
  assert.deepEqual(backend.borrowedServices, []);
  assert.deepEqual(backend.unavailableServices, webBackendServices);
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

  const fails = (service, call) =>
    assert.throws(call, (error) => {
      assert.ok(error instanceof WebBackendServiceError);
      assert.equal(error.service, service);
      assert.equal(error.profile, 'vello-webgpu');
      assert.match(error.message, new RegExp(`vello-webgpu has no ${service} service`));
      assert.match(error.message, /build does not supply/);
      return true;
    });
  fails('text-fonts', () => backend.text.layout({ text: 'a' }));
  fails('text-fonts', () => backend.fonts.registerFont('Family', new Uint8Array(4)));
  fails('text-fonts', () => backend.fonts.registerFallbackFont(undefined, new Uint8Array(4)));
  fails('text-fonts', () =>
    backend.images.decode({ id: 'font', kind: 'font', sha256: '' }, new Uint8Array(4)),
  );
  fails('images', () =>
    backend.images.decode({ id: 'image', kind: 'image', sha256: '' }, new Uint8Array(4)),
  );
  fails('images', () => backend.images.createRgbaFrame(new Uint8Array(4), 1, 1));
  fails('images', () => backend.images.instantiateCodec(new Uint8Array(4)));
  fails('pictures-captures', () => backend.pictures.rasterize(captureOf(red()), 40, 20));
  fails('pictures-captures', () =>
    backend.pictures.rasterPlatformView(red(), { start: 0, end: 1 }, { x: 0, y: 0 }),
  );
  fails('path-queries', () => backend.paths.contains({}, { x: 0, y: 0 }));
  assert.equal(counts.canvases, 0);
});
