// SPDX-License-Identifier: BSD-3-Clause
// What the Vello profiles take from CanvasKit without any WebGL2: captures, image pixels and
// paragraph rasters, all drawn on CPU surfaces.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { freezeFrame } from '@urivf/core/ui/frame';
import { Canvas } from '@urivf/core/ui/canvas';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import { Rect } from '@urivf/core/ui/rect';

const asset = (name) =>
  fs.readFileSync(
    new URL('../sdk/tooling/cli/templates/urivf-app/assets/' + name, import.meta.url),
  );
const owner = Object.freeze({ id: 'resource-service', generation: 1 });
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

/** A library that may not open any drawing surface, as under WebGPU with WebGL2 blocked. */
async function open(t) {
  const ck = await CanvasKitInit();
  const resources = new ResourceRegistry();
  const library = new WebSkiaLibrary(
    ck,
    () => {
      throw new Error('a WebGL2 canvas was requested');
    },
    owner,
  );
  library.bind(resources);
  library.useCpuRasterization();
  t.after(() => resources.dispose());
  const font = library.registerFont('Noto Sans KR', asset('NotoSansKR.ttf'));
  return { ck, library, font };
}

const pixel = (bytes, width, x, y) =>
  Array.from(bytes.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));

test('a capture draws on the CPU without opening a WebGL2 context', async (t) => {
  const { library } = await open(t);
  const frame = freezeFrame({ owner, sequence: 1, metrics }, [
    { op: 'rect', rect: { x: 0, y: 0, width: 20, height: 20 }, color: 0xffff0000 },
    { op: 'rect', rect: { x: 20, y: 0, width: 20, height: 20 }, color: 0x800000ff },
  ]);
  const capture = { frame, retain: () => capture, onRetire: () => () => {}, dispose() {} };
  const image = library.rasterize(capture, 40, 20);
  t.after(() => image.retire());
  const bytes = await image.readBytes('rawRgba');
  assert.deepEqual(pixel(bytes, 40, 5, 5), [255, 0, 0, 255]);
  // Premultiplied half-transparent blue.
  assert.deepEqual(pixel(bytes, 40, 30, 10), [0, 0, 128, 128]);
  // The capture is an image resource whose pixels Vello can upload.
  const pixels = library.imagePixels(image.descriptor);
  assert.equal(pixels.width, 40);
  assert.deepEqual(pixel(pixels.pixels, 40, 30, 10), [0, 0, 128, 128]);
  assert.equal(library.resourceSource(image.descriptor).kind, 'image');
});

test('image pixels come premultiplied, and a source describes images decoded before any listener', async (t) => {
  const { library } = await open(t);
  const frame = library.createRgbaFrame(new Uint8Array([255, 0, 0, 128, 0, 255, 0, 255]), 2, 1);
  t.after(() => frame.retire());
  const { width, height, pixels } = library.imagePixels(frame.descriptor);
  assert.deepEqual([width, height], [2, 1]);
  assert.deepEqual(Array.from(pixels), [128, 0, 0, 128, 0, 255, 0, 255]);
  const source = library.resourceSource(frame.descriptor);
  assert.equal(source.encoding, 'rgba8888-premul-srgb');
  assert.deepEqual(Array.from(source.read()), Array.from(pixels));
});

test('a paragraph raster holds all its ink, in tiles, at the scale and phase asked', async (t) => {
  const { library, font } = await open(t);
  const layout = library.layout({
    text: '한글과 English, 混合 줄바꿈을 확인하는 문단입니다. Wrapped across lines.',
    width: 120,
    font,
    fontSize: 14,
    locale: 'ko',
    direction: 'ltr',
    scale: 1,
  });
  assert.ok(layout.lines.length > 2, 'the paragraph wraps');
  const whole = library.paragraphRaster(layout.resource, 2, 4096);
  assert.equal(whole.tiles.length, 1);
  const [{ width, height }] = whole.tiles;
  assert.ok(width >= 240 && height >= layout.height * 2);
  // Raster pixel (0, 0) is a whole number of raster pixels from the paragraph origin.
  assert.equal(Number.isInteger(whole.left * 2), true);
  assert.equal(Number.isInteger(whole.top * 2), true);
  // The margin holds the glyphs' overhang: the border rows and columns stay transparent.
  const alphaAt = (x, y) => whole.pixels[(y * width + x) * 4 + 3];
  for (let x = 0; x < width; x++) assert.equal(alphaAt(x, 0) | alphaAt(x, height - 1), 0);
  for (let y = 0; y < height; y++) assert.equal(alphaAt(0, y) | alphaAt(width - 1, y), 0);
  assert.ok(whole.pixels.some((value, index) => index % 4 === 3 && value === 255));

  // Tiles cut the same pixels into pieces no larger than asked, row-major within each tile.
  const tiled = library.paragraphRaster(layout.resource, 2, 64);
  assert.ok(tiled.tiles.length > 4);
  let at = 0;
  for (const tile of tiled.tiles) {
    assert.ok(tile.width <= 64 && tile.height <= 64);
    for (let row = 0; row < tile.height; row++)
      for (let column = 0; column < tile.width; column++, at += 4) {
        const from = ((tile.y + row) * width + tile.x + column) * 4;
        if (tiled.pixels[at + 3] !== whole.pixels[from + 3])
          assert.fail(`tile pixel ${tile.x + column}, ${tile.y + row} differs`);
      }
  }
  assert.equal(at, tiled.pixels.byteLength);
  assert.equal(tiled.width, width);
  assert.equal(tiled.tile, 64);

  // A long paragraph draws only the cells a visible part touches, or the cells asked for,
  // with the same pixels the whole raster holds there.
  const sameAsWhole = (part) => {
    let offset = 0;
    for (const tile of part.tiles)
      for (let row = 0; row < tile.height; row++)
        for (let column = 0; column < tile.width; column++, offset += 4) {
          const from = ((tile.y + row) * width + tile.x + column) * 4;
          if (part.pixels[offset + 3] !== whole.pixels[from + 3])
            assert.fail(`cell pixel ${tile.x + column}, ${tile.y + row} differs`);
        }
    assert.equal(offset, part.pixels.byteLength);
  };
  const top = library.paragraphRaster(layout.resource, 2, 64, 0, {
    visible: { left: 0, top: 0, right: 10, bottom: 10 },
  });
  assert.deepEqual(
    top.tiles.map(({ x, y }) => [x, y]),
    [[0, 0]],
  );
  sameAsWhole(top);
  const asked = library.paragraphRaster(layout.resource, 2, 64, 0, {
    cells: [
      [1, 1],
      [0, 1],
    ],
  });
  assert.deepEqual(
    asked.tiles.map(({ x, y }) => [x, y]),
    [
      [64, 64],
      [0, 64],
    ],
  );
  sameAsWhole(asked);
  assert.throws(
    () => library.paragraphRaster(layout.resource, 2, 64, 0, { cells: [[99, 0]] }),
    RangeError,
  );
  // One that fits a tile is drawn whole whatever part shows.
  const short = library.paragraphRaster(layout.resource, 2, 4096, 0, {
    visible: { left: 0, top: 0, right: 1, bottom: 1 },
  });
  assert.deepEqual(short.pixels, whole.pixels);

  // A phase moves the glyphs right within the raster, and pixel 0 stays where it says.
  const phased = library.paragraphRaster(layout.resource, 2, 4096, 0.5);
  assert.equal(phased.left, whole.left - 0.25);
  assert.notDeepEqual(phased.pixels, whole.pixels);
  assert.throws(() => library.paragraphRaster(layout.resource, 2, 4096, 1), RangeError);
});

test('a paragraph laid out without a width limit rasterizes to its lines', async (t) => {
  const { library, font } = await open(t);
  const layout = library.layout({
    text: '제한 없는 폭',
    width: Infinity,
    font,
    fontSize: 14,
    locale: 'ko',
    direction: 'ltr',
    scale: 1,
  });
  const raster = library.paragraphRaster(layout.resource, 1, 4096);
  assert.ok(raster.tiles[0].width < layout.longestLine + 40);
});

test('a platform-view raster on the CPU refuses a WebGL2 effect instead of drawing a stand-in', async (t) => {
  const { library } = await open(t);
  const probe = JSON.parse(
    fs.readFileSync(new URL('./effects/probe/effect.json', import.meta.url), 'utf8'),
  );
  const canvas = new Canvas();
  canvas.drawRect(Rect.fromLTWH(0, 0, 20, 20), new Paint({ color: 0xffff0000 }));
  const plain = canvas.commands.length;
  canvas.saveBackdropFilter(
    new Paint({
      imageFilter: ImageFilter.webGL2Backdrop(probe, {
        bounds: Rect.fromLTWH(0, 0, 20, 20),
        parameters: new Uint8Array(48),
      }),
    }),
  );
  canvas.restore();
  const frame = freezeFrame({ owner, sequence: 2, metrics }, canvas.commands);
  const bounds = { x: 0, y: 0, width: 40, height: 20 };
  const range = (end) => ({ start: 0, end, prefix: [], restoreCount: 0 });
  // A range CPU replay draws as the GPU would comes back as pixels.
  const pixels = library.rasterPlatformView(frame, range(plain), bounds);
  assert.deepEqual(pixel(pixels, 40, 5, 5), [255, 0, 0, 255]);
  assert.throws(
    () => library.rasterPlatformView(frame, range(frame.commands.length), bounds),
    /WebGL2 backdrop effect cannot be drawn by CPU replay/,
  );
});
