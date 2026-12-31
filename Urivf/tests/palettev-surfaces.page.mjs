// SPDX-License-Identifier: BSD-3-Clause
// Page half of palettev-surfaces.browser.mjs. Publishes its findings on `window.engineResults`.
import { builtinEffectPrograms } from '@urivf/core/internal/ui/builtin-effects';
import { passthrough } from '@urivf/core/internal/ui/skia-shaders';
import { Canvas } from '@urivf/core/ui/canvas';
import { ColorFilter } from '@urivf/core/ui/color-filter';
import { freezeFrame } from '@urivf/core/ui/frame';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { MaskFilter } from '@urivf/core/ui/mask-filter';
import { Offset } from '@urivf/core/ui/offset';
import { Paint } from '@urivf/core/ui/paint';
import { Rect } from '@urivf/core/ui/rect';
import { Path } from '@urivf/core/ui/path';
import { Gradient, ImageShader, RuntimeShader } from '@urivf/core/ui/shader';
import { loadPalettev } from '@urivf/palettev-web/loader';
import { loadGraphite } from '@urivf/graphite-web/loader';
import { EngineDisplay } from '/Urivf/sdk/dist/backends/browser/engine/display.js';
import { openBrowserImage } from '/Urivf/sdk/dist/backends/browser/engine/image-decoders.js';
import { EngineViewResources } from '/Urivf/sdk/dist/backends/browser/engine/resources.js';
import { EngineTextService } from '/Urivf/sdk/dist/backends/browser/engine/text.js';
import { palettev } from '/Urivf/sdk/dist/backends/browser/palettev/backend.js';
import { graphite } from '/Urivf/sdk/dist/backends/browser/graphite/backend.js';

// The memory of each module, taken as it is instantiated, for what text keeps in it. Graphite
// runs more than one: Skia, once for each device and once without one, whose memory is
// exported under a shortened name, and the image codecs, which wasm-bindgen binds.
const wasmMemories = [];
for (const name of ['instantiate', 'instantiateStreaming']) {
  const original = WebAssembly[name];
  WebAssembly[name] = async (...parameters) => {
    const result = await original.apply(WebAssembly, parameters);
    const exports = (result.instance ?? result).exports ?? {};
    for (const value of Object.values(exports))
      if (value instanceof WebAssembly.Memory)
        wasmMemories.push({ bound: Object.hasOwn(exports, '__wbindgen_malloc'), memory: value });
    return result;
  };
}
/** The bytes of every module's memory now, by what the module is. */
function memoryBytes() {
  const bytes = {};
  for (const { bound, memory } of wasmMemories) {
    const kind = renderer === 'graphite' ? (bound ? 'codec' : 'skia') : renderer;
    (bytes[kind] ??= []).push(memory.buffer.byteLength);
  }
  return bytes;
}

const renderer = new URL(location.href).searchParams.get('renderer') ?? 'palettev';
/** The renderers that ship as Wasm modules, by the `renderer` of the page's address. */
const { engine, load, folder, apis } = {
  palettev: {
    engine: palettev,
    load: loadPalettev,
    folder: '/Urivf/engine/palettev-web/dist/runtime/',
    apis: ['webgpu', 'webgl2'],
  },
  graphite: {
    engine: graphite,
    load: loadGraphite,
    folder: '/Urivf/engine/graphite-web/runtime/',
    apis: ['webgpu'],
  },
}[renderer];
const owner = Object.freeze({ id: 'engine-surfaces', generation: 1 });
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
const encode = (frame) => encodeFrame(frame, resolve, { format: 'web', sksl: engine.sksl });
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
  const surface = await runtime.open(canvas, api, owner);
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
  // What the surface says it opened: the API asked for and the one wgpu's adapter draws with.
  const adapter = { api: surface.api, backend: surface.backend, description: surface.description };
  surface.dispose();
  canvas.remove();
  return {
    error: error && `${error.stage}: ${error.message}`,
    adapter,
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

/** Shapes of one color: fills, strokes, holes, thin lines and edges, whole-pixel clips. */
const solidScene = (metrics) =>
  record(
    metrics,
    (c) => {
      const path = (paint, points, options = {}) => {
        const outline = new Path();
        if (options.fillType) outline.fillType = options.fillType;
        for (const polygon of points) {
          polygon.forEach(([x, y], index) => (index ? outline.lineTo(x, y) : outline.moveTo(x, y)));
          outline.close();
        }
        c.drawPath(outline, paint);
      };
      const box = (left, top, right, bottom) => [
        [left, top],
        [right, top],
        [right, bottom],
        [left, bottom],
      ];
      c.drawRect(Rect.fromLTWH(0, 0, 20, 10), fill(0xffff0000));
      c.save();
      c.translate(30, 0);
      c.drawRect(Rect.fromLTWH(0, 0, 10, 10), fill(0xff00ff00));
      c.restore();
      c.drawRect(Rect.fromLTWH(0, 20, 20, 20), fill(0x800000ff));
      // One device pixel high, and an edge in the middle of one.
      c.drawRect(Rect.fromLTWH(0, 12, 20, 0.5), fill(0xff000000));
      c.drawRect(Rect.fromLTWH(0, 14.25, 20, 2), fill(0xff000000));
      c.save();
      c.clipRect(Rect.fromLTWH(24, 14, 6, 20));
      c.drawRect(Rect.fromLTWH(20, 14, 20, 4), fill(0xff000000));
      c.restore();
      path(fill(0xffff00ff), [box(22, 20, 36, 34), box(26, 24, 32, 30)], { fillType: 'evenOdd' });
      c.drawRect(
        Rect.fromLTWH(52, 2, 6, 6),
        new Paint({ color: 0xff000000, style: 'stroke', strokeWidth: 2 }),
      );
      // Half a unit wide and eight times as wide across: four units, not the mean of both scales.
      c.save();
      c.translate(52, 12);
      c.scale(8, 1);
      c.drawLine(
        new Offset(0.5, 0),
        new Offset(0.5, 6),
        new Paint({ color: 0xff000000, style: 'stroke', strokeWidth: 0.5 }),
      );
      c.restore();
      c.drawCircle(new Offset(44, 12), 3, fill(0xff0000ff));
      const slope = (x, y) => [
        [x, y],
        [x + 14, y],
        [x, y + 5],
      ];
      path(new Paint({ color: 0xff000000, isAntiAlias: false }), [slope(22, 35)]);
      path(fill(0xff000000), [slope(40, 33)]);
    },
    [{ op: 'drawPicture', resource: pictureResource }],
    0xffffffff,
  );

async function solidShapes(runtime, api) {
  const canvas = canvasOf(120, 80);
  const surface = await runtime.open(canvas, api, owner);
  surface.registerPicture(1, 1, encode(picture));
  const metrics = viewMetrics(60, 40);
  const target = { width: 120, height: 80, scale: 2, left: 0, right: 120, bottom: 80 };
  const draw = (frame) => {
    const result = surface.submit(encode(frame), target);
    return { result, data: read(canvas) };
  };
  const white = [255, 255, 255, 255],
    black = [0, 0, 0, 255];
  const first = draw(solidScene(metrics));
  const differing = (data) => data.reduce((n, value, at) => n + (value !== first.data[at]), 0);
  /** Pixels of a device rectangle that are neither white nor black. */
  const between = ([left, top, right, bottom]) => {
    let found = 0;
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const value = first.data[(y * 120 + x) * 4];
        if (value > 2 && value < 253) found++;
      }
    return found;
  };
  const out = {
    adapter: { api: surface.api, backend: surface.backend, description: surface.description },
    drawn: first.result.drawn,
    passes: first.result.passes,
    data: first.data,
    mismatches: compare(first.data, 120, [
      [10, 10, [255, 0, 0, 255]],
      [70, 10, [0, 255, 0, 255]],
      [90, 10, white],
      [20, 60, [127, 127, 255, 255]],
      [90, 50, [255, 255, 0, 255]],
      [110, 70, white],
      // The thin line, and nothing above or below it.
      [10, 24, black],
      [10, 23, white],
      [10, 25, white],
      // The clip holds on both sides.
      [50, 30, black],
      [46, 30, white],
      [62, 30, white],
      // The ring and its hole.
      [48, 44, [255, 0, 255, 255]],
      [58, 54, white],
      // The stroked square and what it surrounds.
      [104, 10, black],
      [110, 10, white],
      // The stretched line is four units wide.
      [108, 30, black],
      [115, 30, black],
      [106, 30, white],
      [117, 30, white],
      [88, 24, [0, 0, 255, 255]],
      [82, 18, white],
    ]),
    /** An edge in the middle of a pixel row, and the full row beside it. */
    edge: [28, 30, 32].map((y) => first.data[(y * 120 + 10) * 4]),
    /** Pixels between the colors along a slope drawn without and with anti-aliasing. */
    slopes: [between([44, 70, 74, 80]), between([80, 66, 110, 80])],
  };
  // Nothing of one frame is left in the next: the same frame twice, a clear alone, a clear
  // with alpha, and a frame that draws nothing.
  out.repeated = differing(draw(solidScene(metrics)).data);
  out.plain = {};
  for (const [name, color, expected] of [
    ['clear', 0xff102030, [16, 32, 48, 255]],
    ['translucent', 0x80ff0000, [255, 0, 0, 128]],
    ['nothing', undefined, [0, 0, 0, 0]],
  ]) {
    const { result, data } = draw(record(metrics, () => {}, [], color));
    out.plain[name] = [
      result.passes,
      compare(data, 120, [
        [0, 0, expected],
        [60, 40, expected],
        [119, 79, expected],
      ]),
    ];
  }
  out.after = differing(draw(solidScene(metrics)).data);
  await completion(surface);
  out.fault = surface.takeFault();
  surface.dispose();
  canvas.remove();
  return out;
}

/** A recording of solid shapes drawn into a texture of its own and read back from the GPU. */
async function readBack(runtime, api) {
  const canvas = canvasOf(40, 40);
  const surface = await runtime.open(canvas, api, owner);
  // 30 pixels are 120 bytes, which the GPU pads to 256 a row.
  const frame = record(viewMetrics(30, 20), (c) => {
    c.drawRect(Rect.fromLTWH(0, 0, 10, 10), fill(0xffff0000));
    c.drawRect(Rect.fromLTWH(20, 10, 10, 10), fill(0x800000ff));
  });
  const { drawn, passes } = surface.renderImage(9, 1, encode(frame), 30, 20);
  const out = { drawn, passes, images: surface.takeTextureStats().images };
  const read = surface.readImage(9);
  let bytes;
  const settled = read.then((value) => (bytes = value));
  // WebGL2 settles the read from a poll.
  for (let turn = 0; turn < 300 && !bytes; turn++) {
    surface.poll();
    await new Promise(requestAnimationFrame);
  }
  if (bytes) {
    await settled;
    out.length = bytes.length;
    out.mismatches = compare(bytes, 30, [
      [5, 5, [255, 0, 0, 255]],
      [5, 15, [0, 0, 0, 0]],
      [25, 5, [0, 0, 0, 0]],
      // Premultiplied.
      [25, 15, [0, 0, 128, 128]],
    ]);
  }
  surface.releaseImage(9);
  out.released = surface.takeTextureStats().images;
  out.fault = surface.takeFault();
  surface.dispose();
  canvas.remove();
  return out;
}

/**
 * Regions of a frame drawn and returned in one task, as the host of a native view needs them.
 * Each must be the pixels `readImage` gives for the same recording, wherever it lies in the
 * frame, and the canvas must keep the frame it shows.
 */
async function drawnNow(runtime, api, fonts) {
  const canvas = canvasOf(80, 40);
  const surface = await runtime.open(canvas, api, owner);
  const resources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  const { text, input, close } = textOf(resources, fonts);
  const layout = text.layout(input('한글 glyph', 80));
  const source = text.source(layout.resource);
  surface.registerStoredParagraph(2, 1, source.resources, source.stored);
  const out = { differ: {}, ink: {} };
  // Shapes with every alpha, a layer with a blur of its own and glyphs: one pass and several.
  const draw = (c) => {
    for (let step = 0; step < 16; step++)
      c.drawRect(
        Rect.fromLTWH(step * 5, 0, 5, 30),
        fill(step * 17 * 0x1000000 + (250 - step * 9) * 0x10000 + step * 13),
      );
    c.drawRect(
      Rect.fromLTWH(20, 34, 30, 12),
      new Paint({ color: 0xff00aa55, maskFilter: MaskFilter.blur('normal', 3) }),
    );
  };
  const metrics = viewMetrics(90, 80);
  const whole = encodeFrame(
    record(metrics, draw, [{ op: 'paragraph', resource: layout.resource, x: 4, y: 50 }]),
    () => ({ id: 2, generation: 1 }),
    { format: 'web', sksl: engine.sksl },
  );
  surface.renderImage(9, 1, whole, 90, 80);
  const settled = async (id) => {
    let bytes;
    surface.readImage(id).then((value) => (bytes = value));
    for (let turn = 0; turn < 300 && !bytes; turn++) {
      surface.poll();
      await new Promise(requestAnimationFrame);
    }
    return bytes;
  };
  const expected = await settled(9);
  surface.releaseImage(9);

  const target = { width: 80, height: 40, scale: 2, left: 0, right: 80, bottom: 40 };
  const kept = encode(
    record(
      viewMetrics(40, 20),
      (c) => c.drawRect(Rect.fromLTWH(5, 5, 20, 10), fill(0xffff0000)),
      [],
      0xff00ff00,
    ),
  );
  surface.submit(kept, target);
  await completion(surface);
  surface.submit(kept, target);
  // Row lengths that a GPU copy pads, a size that changes and one that stays.
  const regions = {
    whole: [0, 0, 90, 80],
    offset: [7, 20, 61, 43],
    'the same size elsewhere': [2, 35, 61, 43],
    'across a glyph': [20, 30, 61, 43],
    pixel: [40, 10, 1, 1],
    'whole again': [0, 0, 90, 80],
  };
  for (const [name, [x, y, width, height]] of Object.entries(regions)) {
    const bytes = surface.drawNow(whole, { x, y, width, height, scale: 1 });
    let differ = bytes.length === width * height * 4 ? 0 : 255;
    let ink = 0;
    for (let row = 0; row < height; row++)
      for (let at = 0; at < width * 4; at++) {
        const value = bytes[row * width * 4 + at];
        differ = Math.max(differ, Math.abs(value - expected[((y + row) * 90 + x) * 4 + at]));
        if (at % 4 === 3 && value) ink++;
      }
    out.differ[name] = differ;
    out.ink[name] = ink;
  }
  out.canvas = compare(read(canvas), 80, [
    [30, 20, [255, 0, 0, 255]],
    [70, 30, [0, 255, 0, 255]],
  ]);
  // At the scale of the frame: a unit is two pixels, the region still counts pixels.
  const scaled = surface.drawNow(
    encode(record(metrics, (c) => c.drawRect(Rect.fromLTWH(10, 10, 5, 5), fill(0x800000ff)))),
    { x: 18, y: 18, width: 14, height: 14, scale: 2 },
  );
  out.scaled = compare(scaled, 14, [
    [1, 1, [0, 0, 0, 0]],
    [2, 2, [0, 0, 128, 128]],
    [11, 11, [0, 0, 128, 128]],
    [12, 12, [0, 0, 0, 0]],
  ]);
  // An empty range is clear, with nothing of the drawing before it.
  const empty = surface.drawNow(encode(record(metrics, () => {})), {
    x: 18,
    y: 18,
    width: 14,
    height: 14,
    scale: 2,
  });
  out.empty = empty.every((value) => value === 0);
  out.refused = {};
  for (const [name, region] of Object.entries({
    size: { x: 0, y: 0, width: 0, height: 4, scale: 1 },
    scale: { x: 0, y: 0, width: 4, height: 4, scale: 0 },
  }))
    try {
      surface.drawNow(whole, region);
      out.refused[name] = 'accepted';
    } catch (error) {
      out.refused[name] = error.stage;
    }
  // The canvas draws on after it.
  surface.submit(kept, target);
  out.after = compare(read(canvas), 80, [[30, 20, [255, 0, 0, 255]]]);
  await completion(surface);
  out.images = surface.takeTextureStats().images;
  out.fault = surface.takeFault();
  close();
  resources.dispose();
  surface.dispose();
  canvas.remove();
  return out;
}

/** Frames that need what the renderer lacks: each is refused and leaves the canvas as it was. */
async function undrawn(runtime, api) {
  const canvas = canvasOf(80, 40);
  const surface = await runtime.open(canvas, api, owner);
  const metrics = viewMetrics(40, 20);
  const target = { width: 80, height: 40, scale: 2, left: 0, right: 80, bottom: 40 };
  surface.registerImage(3, 1, 2, 2, solid(2, 2, [255, 0, 0, 255]));
  const box = Rect.fromLTWH(5, 5, 20, 10);
  const red = fill(0xffff0000);
  const tiled = (tileMode) => (c) =>
    c.drawRect(
      box,
      new Paint({
        shader: Gradient.linear(
          new Offset(5, 5),
          new Offset(15, 5),
          [0xffff0000, 0xff0000ff],
          null,
          tileMode,
        ),
      }),
    );
  const mirrored = new ImageShader(
    { id: 'image', generation: 1 },
    'mirror',
    'clamp',
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  );
  const cases = {
    'repeated gradient': tiled('repeated'),
    'mirrored gradient': tiled('mirror'),
    'mirrored image': (c) => c.drawRect(box, new Paint({ shader: mirrored })),
  };
  const encoded = (frame) =>
    encodeFrame(frame, () => ({ id: 3, generation: 1 }), { format: 'web', sksl: engine.sksl });
  const kept = record(metrics, (c) => c.drawRect(box, red), [], 0xff00ff00);
  const expected = [
    [30, 20, [255, 0, 0, 255]],
    [70, 30, [0, 255, 0, 255]],
  ];
  const out = { reasons: {}, changed: [] };
  for (const [name, draw] of Object.entries(cases)) {
    surface.submit(encoded(kept), target);
    await completion(surface);
    // A canvas is empty once its frame is shown, so the frame before is drawn in this task.
    surface.submit(encoded(kept), target);
    try {
      surface.submit(encoded(record(metrics, draw, [], 0xff0000ff)), target);
      out.reasons[name] = 'accepted';
    } catch (error) {
      const { count, opcodes, pictures, reasons } = error.unsupported ?? {};
      out.reasons[name] = [error.stage, reasons, opcodes];
      if (count !== reasons?.length || pictures.length)
        out.changed.push([name, count, opcodes, pictures]);
    }
    const pixels = compare(read(canvas), 80, expected);
    if (pixels.length) out.changed.push([name, pixels]);
    // Only the frame before the refused one completes.
    const done = await completion(surface);
    if (done.length !== 1) out.changed.push([name, 'completions', done.length]);
  }
  out.fault = surface.takeFault();
  surface.dispose();
  canvas.remove();
  return out;
}

/**
 * What the layers of blurred shapes make on a WebGPU device: textures in the first frame and
 * none in the next, which must show nothing of what was in them, and none left some frames
 * after the last blur.
 */
async function layerTextures(runtime, api) {
  const made = [];
  let destroyed = 0;
  const device = globalThis.GPUDevice?.prototype;
  const create = device?.createTexture;
  if (create)
    device.createTexture = function (descriptor) {
      const texture = create.call(this, descriptor);
      if (!descriptor.label && descriptor.format === 'rgba8unorm') {
        const destroy = texture.destroy;
        texture.destroy = function () {
          destroyed++;
          return destroy.call(this);
        };
        made.push(texture);
      }
      return texture;
    };
  const metrics = viewMetrics(60, 40);
  const target = { width: 120, height: 80, scale: 2, left: 0, right: 120, bottom: 80 };
  const open = async () => {
    const canvas = canvasOf(120, 80);
    const surface = await runtime.open(canvas, api, owner);
    return {
      draw(frame) {
        const before = made.length;
        surface.submit(encode(frame), target);
        return { data: read(canvas), made: made.length - before };
      },
      async close() {
        await completion(surface);
        const fault = surface.takeFault();
        surface.dispose();
        canvas.remove();
        return fault;
      },
    };
  };
  const shadow = (c, left, top, color) =>
    c.drawRect(
      Rect.fromLTWH(left, top, 16, 12),
      new Paint({ color, maskFilter: MaskFilter.blur('normal', 2) }),
    );
  const blurs = record(
    metrics,
    (c) => {
      shadow(c, 8, 6, 0xffff0000);
      shadow(c, 36, 6, 0xff00ff00);
      shadow(c, 8, 24, 0xff0000ff);
    },
    [],
    0xffffffff,
  );
  // The same sizes elsewhere, translucent: what an earlier layer left would show through.
  const others = record(
    metrics,
    (c) => {
      shadow(c, 36, 24, 0x40000000);
      shadow(c, 8, 6, 0x40000000);
    },
    [],
    0xffffffff,
  );
  try {
    const surface = await open();
    const first = surface.draw(blurs);
    const again = surface.draw(blurs);
    const reused = surface.draw(others);
    const kept = made.length - destroyed;
    for (let frame = 0; frame < 6; frame++) surface.draw(record(metrics, () => {}, [], 0xffffffff));
    const left = made.length - destroyed;
    const fault = await surface.close();
    const fresh = await open();
    const expected = fresh.draw(others).data;
    await fresh.close();
    const differing = (a, b) => a.reduce((n, value, at) => n + (value !== b[at]), 0);
    return {
      made: [first.made, again.made, reused.made],
      kept,
      left,
      afterClose: made.length - destroyed,
      repeated: differing(again.data, first.data),
      stale: differing(reused.data, expected),
      ink: count(expected, 120, [0, 0, 120, 80], (r) => r < 250),
      fault,
    };
  } finally {
    if (create) device.createTexture = create;
  }
}

/** The frame covers part of a larger backing; the rest stays transparent. */
async function partial(runtime, api) {
  const canvas = canvasOf(150, 90);
  const surface = await runtime.open(canvas, api, owner);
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

async function refusals(runtime, api, probe) {
  const canvas = canvasOf(40, 40);
  const surface = await runtime.open(canvas, api, owner);
  const target = { width: 40, height: 40, scale: 2, left: 0, right: 40, bottom: 40 };
  const unsupported = {};
  try {
    // What needs a program the renderer lacks fails before submission.
    surface.submit(
      encode(
        record(viewMetrics(20, 20), (c) => drawUndrawable(c, probe, Rect.fromLTWH(0, 0, 5, 5))),
      ),
      target,
    );
    unsupported.stage = 'accepted';
  } catch (error) {
    unsupported.stage = error.stage;
    unsupported.opcodes = error.unsupported?.opcodes;
    unsupported.reasons = error.unsupported?.reasons;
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

/** A paint with SkSL and no other program. */
let white;

/** Draws what the renderer refuses for want of the program it needs. */
function drawUndrawable(c, probe, bounds) {
  if (engine === graphite) {
    // Graphite runs SkSL. An effect written for WebGL2 alone is what it has no program for.
    const parameters = new Uint8Array(48);
    c.saveLayer(
      null,
      new Paint({ imageFilter: ImageFilter.webGL2Backdrop(probe.webgl2, { bounds, parameters }) }),
    );
    c.drawRect(bounds, fill(0xffff0000));
    c.restore();
    return;
  }
  const shader = new RuntimeShader(white, []);
  c.drawRect(bounds, new Paint({ shader }));
}

/** Quadrants of `colors` (RGBA, straight alpha 255), each `half` pixels square. */
function quadrants(half, colors) {
  const size = half * 2;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      pixels.set(colors[(y >= half ? 2 : 0) + (x >= half ? 1 : 0)], (y * size + x) * 4);
  return pixels;
}

const solid = (width, height, color) =>
  new Uint8Array(width * height * 4).map((_, index) => color[index % 4]);

const fontFiles = {
  Roboto: '/sample/urivf-testbed-app-3/assets/fonts/Roboto-regular.ttf',
  'Noto Sans KR': '/Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf',
  'Noto Sans Hebrew': '/Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansHebrew.ttf',
  'Noto Color Emoji': '/Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoColorEmoji.ttf',
};

/** The fixed fonts every text of this page is laid out with. */
async function loadFonts() {
  const fonts = {};
  for (const [family, url] of Object.entries(fontFiles))
    fonts[family] = new Uint8Array(await (await fetch(url)).arrayBuffer());
  return fonts;
}

/**
 * The text of a view on `resources`, as the palettev backend opens it: Parley lays paragraphs
 * out in the view's store with the fixed fonts, Roboto first.
 */
function textOf(resources, fonts) {
  const registry = new ResourceRegistry();
  const text = new EngineTextService(engine, owner, resources.shared, (image) =>
    resources.storedImage(image),
  );
  text.bind(registry);
  const [font] = Object.entries(fonts).map(([family, bytes]) => text.registerFont(family, bytes));
  return {
    text,
    input: (content, width, options = {}) => ({
      text: content,
      width,
      font,
      fontSize: 16,
      color: 0xff000000,
      locale: 'en',
      direction: 'ltr',
      scale: 1,
      ...options,
    }),
    close() {
      registry.dispose();
      text.dispose();
    },
  };
}

/** An image texture and a paragraph layout, each given to the surface once and kept there. */
async function textures(runtime, api, fonts) {
  const canvas = canvasOf(80, 40);
  const surface = await runtime.open(canvas, api, owner);
  const target = { width: 80, height: 40, scale: 2, left: 0, right: 80, bottom: 40 };
  const red = [255, 0, 0, 255],
    green = [0, 255, 0, 255],
    blue = [0, 0, 255, 255],
    white = [255, 255, 255, 255];
  surface.registerImage(1, 1, 4, 4, quadrants(2, [red, green, blue, white]));
  const resources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  const { text, input, close } = textOf(resources, fonts);
  // A green letter on its own green background: the line box, whatever the glyph covers.
  const layout = text.layout(
    input('M', 20, { fontSize: 8, color: 0xff00ff00, style: { backgroundColor: 0xff00ff00 } }),
  );
  const image = { id: 'image', generation: 1 };
  const frame = freezeFrame({ owner, sequence: ++sequence, metrics: viewMetrics(40, 20) }, [
    { op: 'clear', color: 0xff000000 },
    { op: 'image', resource: image, rect: { x: 0, y: 0, width: 20, height: 20 } },
    { op: 'paragraph', resource: layout.resource, x: 24, y: 4 },
  ]);
  const bytes = encodeFrame(
    frame,
    (resource) => ({ id: resource.id === image.id ? 1 : 2, generation: 1 }),
    { format: 'web', sksl: engine.sksl },
  );
  const result = { registerParagraph: typeof surface.registerParagraph };
  const attempt = () => {
    try {
      surface.submit(bytes, target);
      return 'accepted';
    } catch (error) {
      return `${error.stage}: ${error.message}`;
    }
  };
  // A frame names the paragraph by identity; the surface has to hold its layout first.
  result.first = attempt();
  const source = text.source(layout.resource);
  surface.registerStoredParagraph(2, 1, source.resources, source.stored);
  result.drawn = surface.submit(bytes, target);
  const data = read(canvas);
  result.stats = surface.takeTextureStats();
  // The same frame again draws from what the surface keeps.
  surface.submit(bytes, target);
  result.again = surface.takeTextureStats();
  // The layout leaves the view's store; the surface draws on from its own reference.
  close();
  resources.dispose();
  result.afterStore = attempt();
  surface.releaseParagraph(2);
  result.released = attempt();
  await completion(surface);
  surface.dispose();
  canvas.remove();
  const { x, y, width, height } = layout.lines[0].bounds;
  result.box = [width, layout.lines[0].height];
  const left = (24 + x) * 2,
    top = (4 + y) * 2;
  result.mismatches = compare(data, 80, [
    [10, 10, red],
    [30, 10, green],
    [10, 30, blue],
    [30, 30, white],
    // The line box in device pixels: green inside its corners, the clear color around it.
    [Math.ceil(left) + 1, Math.ceil(top) + 1, green],
    [Math.floor(left + width * 2) - 2, Math.floor(top + height * 2) - 2, green],
    [Math.floor(left) - 2, Math.ceil(top) + 1, [0, 0, 0, 255]],
    [Math.ceil(left + width * 2) + 1, Math.ceil(top) + 1, [0, 0, 0, 255]],
    [Math.ceil(left) + 1, Math.ceil(top + height * 2) + 1, [0, 0, 0, 255]],
  ]);
  return result;
}

/** Pixels of `data` inside a device rectangle that `test` accepts. */
function count(data, stride, [left, top, right, bottom], test) {
  let found = 0;
  const height = data.length / 4 / stride;
  for (let y = Math.max(0, Math.floor(top)); y < Math.min(height, Math.ceil(bottom)); y++)
    for (let x = Math.max(0, Math.floor(left)); x < Math.min(stride, Math.ceil(right)); x++) {
      const at = (y * stride + x) * 4;
      if (test(data[at], data[at + 1], data[at + 2])) found++;
    }
  return found;
}
const dark = (r, g, b) => r + g + b < 384;
const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

/**
 * Paragraphs laid out with fixed fonts and drawn as glyphs: the same layout at two places and
 * at another width, ink where the layout says each grapheme is, Korean, English, right to
 * left and color emoji, backgrounds, decorations and shadows, and what a page of text costs.
 */
async function glyphs(runtime, api, fonts) {
  const result = {};
  const width = 480,
    height = 360;
  const canvas = canvasOf(width, height);
  const surface = await runtime.open(canvas, api, owner);
  const target = { width, height, scale: 2, left: 0, right: width, bottom: height };
  const metrics = viewMetrics(width / 2, height / 2);
  const resources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  const { text, input, close } = textOf(resources, fonts);
  const identities = new Map();
  const wire = (resource) => {
    if (!identities.has(resource.id)) identities.set(resource.id, identities.size + 1);
    return { id: identities.get(resource.id), generation: 1 };
  };
  const give = (layout) => {
    const { resources: store, stored } = text.source(layout.resource);
    surface.registerStoredParagraph(wire(layout.resource).id, 1, store, stored);
    return layout;
  };
  const encoded = (commands) =>
    encodeFrame(
      freezeFrame({ owner, sequence: ++sequence, metrics }, [
        { op: 'clear', color: 0xffffffff },
        ...commands,
      ]),
      wire,
      { format: 'web', sksl: engine.sksl },
    );
  const draw = (commands) => {
    const outcome = surface.submit(encoded(commands), target);
    return { outcome, data: read(canvas) };
  };
  const at = (layout, x, y) => ({ op: 'paragraph', resource: layout.resource, x, y });
  /** The device rectangle of a paragraph-local box of a paragraph drawn at (x, y). */
  const device = (x, y, box, pad = 0) => [
    (x + box.x) * 2 - pad,
    (y + box.y) * 2 - pad,
    (x + box.x + box.width) * 2 + pad,
    (y + box.y + box.height) * 2 + pad,
  ];
  const everywhere = [0, 0, width, height];

  // The same layout at two places of one frame: the same pixels, a whole number of device
  // pixels apart, and ink in the box of every grapheme the layout reports.
  const content = '한글과 palettev glyph';
  const wide = give(text.layout(input(content, 200)));
  const twice = draw([at(wide, 10, 8), at(wide, 10, 68)]);
  result.outcome = [twice.outcome.paragraphs, twice.outcome.glyphs];
  result.lines = wide.lines.length;
  let difference = 0;
  for (let y = 0; y < 120; y++)
    for (let x = 0; x < width * 4; x++)
      difference = Math.max(
        difference,
        Math.abs(twice.data[y * width * 4 + x] - twice.data[(y + 120) * width * 4 + x]),
      );
  result.places = difference;
  result.empty = [];
  let inside = 0;
  for (let offset = 0; offset < content.length; offset++) {
    if (content[offset] === ' ') continue;
    const glyph = text.glyphAt(wide, offset);
    const ink = count(twice.data, width, device(10, 8, glyph.bounds, 1), dark);
    if (!ink) result.empty.push(offset);
    inside += ink;
  }
  result.ink = inside;
  // Nothing is drawn outside the two line boxes and their half-em margin.
  const box = wide.lines[0].bounds;
  result.stray =
    count(twice.data, width, everywhere, dark) -
    count(twice.data, width, device(10, 8, box, 16), dark) -
    count(twice.data, width, device(10, 68, box, 16), dark);

  // Another width breaks the same shaped text again: every line has ink, within the width.
  const narrow = give(text.layout(input(content, 64)));
  const broken = draw([at(narrow, 10, 8)]);
  result.narrow = {
    lines: narrow.lines.length,
    inked: narrow.lines.filter(
      (line) => count(broken.data, width, device(10, 8, line.bounds, 1), dark) > 0,
    ).length,
    beyond: count(broken.data, width, [(10 + 64) * 2 + 16, 0, width, height], dark),
    shaped: text.stats.shaping.builds,
  };
  // The cursor of each line start sits at the left edge of the ink of that line.
  result.cursors = narrow.lines.map((line) => {
    const hit = text.hit(narrow, line.bounds.x + 0.25, line.baseline - 1);
    return hit.position - line.start;
  });

  // Upright text stands on whole rows of the target, as Skia draws it: wherever the paragraph
  // is put, the flat top and foot of a letter fill their rows.
  const flat = give(text.layout(input('EHEH', 200, { fontSize: 24 })));
  result.rows = [8.1, 8.3, 8.4].map((y) => {
    const { data } = draw([at(flat, 10, y)]);
    const sums = [];
    for (let row = 0; row < height; row++) {
      let sum = 0;
      for (let x = 0; x < width; x++) sum += 255 - data[(row * width + x) * 4 + 1];
      sums.push(sum);
    }
    const first = sums.findIndex((sum) => sum > 0),
      last = sums.findLastIndex((sum) => sum > 0);
    return { first, last, top: sums[first] / sums[first + 1], foot: sums[last] / sums[last - 1] };
  });

  // A background, an underline and a shadow of colors of their own, around black glyphs.
  const styled = give(
    text.layout(
      input('Hg Hg', 200, {
        fontSize: 24,
        style: {
          backgroundColor: 0xff00ff00,
          decoration: 1,
          decorationColor: 0xffff0000,
          decorationThickness: 2,
          shadows: [{ color: 0xff0000ff, offset: { x: 0, y: 60 }, blurSigma: 0 }],
        },
      }),
    ),
  );
  const decorated = draw([at(styled, 10, 8)]);
  const line = styled.lines[0].bounds;
  const lineBox = device(10, 8, line);
  result.styled = {
    // Green fills the corners of the line box.
    background: compare(decorated.data, width, [
      [Math.ceil(lineBox[0]) + 1, Math.ceil(lineBox[1]) + 1, [0, 255, 0, 255]],
      [Math.floor(lineBox[2]) - 2, Math.ceil(lineBox[1]) + 1, [0, 255, 0, 255]],
      [Math.ceil(lineBox[0]) - 3, Math.ceil(lineBox[1]) + 1, [255, 255, 255, 255]],
    ]),
    glyphs: count(decorated.data, width, lineBox, dark) > 0,
    // The underline runs the width of the line, in its own color.
    underline:
      count(decorated.data, width, lineBox, (r, g, b) => r > 200 && g < 80 && b < 80) /
      (line.width * 2),
    // The shadow is the glyphs again, 60 units lower, in blue on the white page.
    shadow: count(
      decorated.data,
      width,
      device(10, 68, line),
      (r, g, b) => b > 200 && r < 80 && g < 80,
    ),
  };

  // Color emoji come from the bitmaps of the fallback font, and Hebrew from the right edge.
  const emoji = give(text.layout(input('\u{1f600}\u{1f44d}\u{1f3fd}', 200, { fontSize: 32 })));
  const hebrew = give(text.layout(input('שלום עולם', 120, { direction: 'rtl' })));
  const scripts = draw([at(emoji, 10, 8), at(hebrew, 10, 80)]);
  const pictures = surface.takeTextureStats();
  result.emoji = {
    unresolved: emoji.unresolvedGlyphs,
    // Each emoji is one picture the surface holds as a texture, drawn as one glyph.
    pictures: [pictures.glyphPictures, pictures.glyphPictureBytes > 0],
    glyphs: scripts.outcome.glyphs,
    colored: count(
      scripts.data,
      width,
      device(10, 8, emoji.lines[0].bounds),
      (r, g, b) => Math.max(r, g, b) - Math.min(r, g, b) > 60,
    ),
  };
  const hebrewLine = hebrew.lines[0].bounds;
  result.rtl = {
    right: hebrewLine.x + hebrewLine.width,
    ink: count(scripts.data, width, device(10, 80, hebrewLine, 1), dark),
    left: count(scripts.data, width, [0, 150, (10 + hebrewLine.x) * 2 - 8, 220], dark),
  };

  // Stroked glyphs are outlines: ink, and less of it than the filled glyphs.
  const big = { fontSize: 48 };
  const filled = give(text.layout(input('Bo', 200, big)));
  const stroke = new Paint({ color: 0xff000000, style: 'stroke', strokeWidth: 1 }).snapshot();
  const outlined = give(text.layout(input('Bo', 200, { ...big, style: { foreground: stroke } })));
  const strokes = draw([at(filled, 10, 8), at(outlined, 10, 90)]);
  result.stroke = [
    count(strokes.data, width, device(10, 90, outlined.lines[0].bounds, 2), dark),
    count(strokes.data, width, device(10, 8, filled.lines[0].bounds, 2), dark),
  ];

  // A paint glyphs cannot take is refused by name before the GPU, and the next frame draws.
  // palettev blends glyphs as a paint says, but for the modes that change the target between
  // the glyphs too.
  const blended = (blendMode) =>
    give(
      text.layout(
        input('refused', 200, { style: { foreground: new Paint({ blendMode }).snapshot() } }),
      ),
    );
  result.refused = ['multiply', 'srcIn'].map((blendMode) => {
    try {
      surface.submit(encoded([at(blended(blendMode), 10, 8)]), target);
      return ['accepted'];
    } catch (error) {
      return [error.stage, error.unsupported?.reasons];
    }
  });

  // A page of small text, first drawn, drawn again, then scrolled by parts of a pixel.
  const page = give(
    text.layout(
      input(
        Array(12)
          .fill(
            '다람쥐 헌 쳇바퀴에 타고파. The quick brown fox jumps over the lazy dog 0123456789.',
          )
          .join(' '),
        220,
        { fontSize: 11 },
      ),
    ),
  );
  const wait = async () => {
    for (let turn = 0; turn < 2000; turn++) {
      if (surface.poll().length) return;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  // Other letters at another size: what a text new to a surface that drew others costs.
  const fresh = give(
    text.layout(
      input(
        Array(12)
          .fill('키스의 고유조건은 입술끼리 만나야 한다. Sphinx of black quartz, judge my vow!')
          .join(' '),
        220,
        { fontSize: 12 },
      ),
    ),
  );
  const timed = async (y, layout = page) => {
    const bytes = encoded([at(layout, 10, y)]);
    const start = performance.now();
    const outcome = surface.submit(bytes, target);
    const submitted = performance.now() - start;
    await wait();
    return { outcome, submitted, finished: performance.now() - start };
  };
  {
    const memory = memoryBytes();
    const first = await timed(4);
    const repeats = [],
      scrolls = [];
    for (let frame = 0; frame < 40; frame++) repeats.push(await timed(4));
    for (let frame = 0; frame < 40; frame++) scrolls.push(await timed(4 - frame * 0.3));
    const second = await timed(4, fresh);
    // Read in the task that drew it: a canvas is empty once its frame is shown.
    const { data } = draw([at(page, 10, 4)]);
    await wait();
    result.page = {
      lines: page.lines.length,
      ink: count(data, width, everywhere, dark),
      glyphs: first.outcome.glyphs,
      first: [first.submitted, first.finished],
      fresh: [second.outcome.glyphs, second.submitted, second.finished],
      repeat: [
        median(repeats.map((each) => each.submitted)),
        median(repeats.map((each) => each.finished)),
      ],
      scroll: [
        median(scrolls.map((each) => each.submitted)),
        median(scrolls.map((each) => each.finished)),
      ],
      memory,
      // Of each module there was at the start, in the same order.
      grown: Object.fromEntries(
        Object.entries(memoryBytes()).map(([kind, now]) => [
          kind,
          (memory[kind] ?? []).map((before, index) => now[index] - before),
        ]),
      ),
    };
  }
  result.fault = surface.takeFault();
  result.textStats = resources.shared().textStats();
  close();
  resources.dispose();
  surface.dispose();
  canvas.remove();
  return result;
}

/**
 * Text at many sizes, more glyphs than a surface keeps at once, scrolled through frame after
 * frame: what the surface draws between and after them is what a surface that has drawn nothing
 * else draws. A glyph that was dropped, or the place of one given to another, shows as a
 * difference of most of a color's range; the edge of a large glyph may differ by one step, where
 * Skia draws it from the mask it kept of an earlier place a part of a pixel away.
 */
async function atlas(runtime, api, fonts) {
  const width = 480,
    height = 360;
  const target = { width, height, scale: 2, left: 0, right: width, bottom: height };
  const metrics = viewMetrics(width / 2, height / 2);
  const resources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  const { text, input, close } = textOf(resources, fonts);
  const content =
    '다람쥐 헌 쳇바퀴에 타고파. 키스의 고유조건은 입술끼리 만나야 하고 특별한 기술은 필요치 ' +
    '않다. 동틀 녘 햇빛 포근한 꿈결 속 붉은 팥죽을 쑤었네. 추운 겨울밤 얼음판 위 썰매를 탔다. ' +
    'Sphinx of black quartz, judge my vow! THE QUICK BROWN FOX 0123456789.';
  const layouts = [];
  for (let size = 10; size <= 100; size += 2)
    layouts.push(text.layout(input(content, 230, { fontSize: size })));
  const indices = new Map(layouts.map((layout, index) => [layout.resource.id, index]));
  const wire = (resource) => ({ id: indices.get(resource.id) + 1, generation: 1 });
  const opened = async () => {
    const canvas = canvasOf(width, height);
    const surface = await runtime.open(canvas, api, owner);
    const given = new Set();
    return {
      surface,
      /** Draws the paragraphs `[index, y]` and returns the pixels when `kept`. */
      async draw(parts, kept = false) {
        for (const [index] of parts) {
          if (given.has(index)) continue;
          given.add(index);
          const { resources: store, stored } = text.source(layouts[index].resource);
          surface.registerStoredParagraph(index + 1, 1, store, stored);
        }
        const frame = freezeFrame({ owner, sequence: ++sequence, metrics }, [
          { op: 'clear', color: 0xffffffff },
          ...parts.map(([index, y]) => ({
            op: 'paragraph',
            resource: layouts[index].resource,
            x: 5,
            y,
          })),
        ]);
        surface.submit(encodeFrame(frame, wire, { format: 'web', sksl: engine.sksl }), target);
        // Read in the task that drew it: a canvas is empty once its frame is shown.
        const data = kept ? read(canvas) : undefined;
        for (let turn = 0; turn < 2000 && !surface.poll().length; turn++)
          await new Promise((resolve) => setTimeout(resolve, 0));
        return data;
      },
      close() {
        surface.dispose();
        canvas.remove();
      },
    };
  };
  const long = await opened();
  let frames = 0;
  const checks = [];
  /**
   * What `run` asks of the queues of WebGPU: buffers written and command buffers submitted.
   * A surface submits a frame the way it was opened to (`web.rs`, `open`), which shows in
   * these and not in the pixels a desktop GPU draws.
   */
  const asked = async (run) => {
    const counts = { writes: 0, submits: 0 };
    const queue = globalThis.GPUQueue?.prototype;
    const { writeBuffer, submit } = queue ?? {};
    if (queue) {
      queue.writeBuffer = function (...given) {
        counts.writes++;
        return writeBuffer.apply(this, given);
      };
      queue.submit = function (...given) {
        counts.submits++;
        return submit.apply(this, given);
      };
    }
    try {
      return [await run(), counts];
    } finally {
      if (queue) Object.assign(queue, { writeBuffer, submit });
    }
  };
  const check = async (parts) => {
    const [kept, longAsked] = await asked(() => long.draw(parts, true));
    const fresh = await opened();
    const [data, freshAsked] = await asked(() => fresh.draw(parts, true));
    fresh.close();
    let differing = 0,
      most = 0;
    for (let at = 0; at < data.length; at++) {
      const difference = Math.abs(data[at] - kept[at]);
      if (difference) differing++;
      most = Math.max(most, difference);
    }
    checks.push({
      frames,
      ink: count(kept, width, [0, 0, width, height], dark),
      differing,
      most,
      asked: [longAsked, freshAsked],
    });
  };
  // Small and middle sizes together, off the pixel grid, as a page of an application is.
  const page = [
    [1, 3.3],
    [9, 96.6],
  ];
  for (const [index, layout] of layouts.entries()) {
    const last = layout.lines.at(-1).bounds;
    // Every line of the paragraph passes through the surface, a screen a frame.
    for (let y = 0; y < last.y + last.height; y += 170) {
      await long.draw([[index, -y - 0.3 * (frames % 3)]]);
      frames++;
    }
    if (index % 9 === 8) await check(page);
  }
  await check(page);
  // Sizes between those, of the ones palettev keeps masks of: with them the glyphs outgrow the
  // atlas of one canvas, and the surface goes on with another (`GpuPasses::renew`). Four
  // screens of a paragraph pass in a frame.
  const sizes = layouts.length;
  for (let size = 30.5; size < 46; size += 0.5)
    if (size % 2) layouts.push(text.layout(input(content, 230, { fontSize: size })));
  for (const [index, layout] of layouts.entries()) indices.set(layout.resource.id, index);
  let atlasBytes = long.surface.takeTextureStats().glyphAtlasBytes;
  // Skia tells no size of its glyph textures: whether it renewed them is not known.
  let renewed = atlasBytes === undefined ? undefined : 0;
  for (let index = sizes; index < layouts.length; index++) {
    const last = layouts[index].lines.at(-1).bounds;
    for (let y = 0; y < last.y + last.height; y += 680) {
      await long.draw([0, 170, 340, 510].map((below) => [index, -y - below]));
      frames++;
      const bytes = long.surface.takeTextureStats().glyphAtlasBytes;
      if (bytes < atlasBytes) renewed++;
      else if (bytes === undefined) renewed = undefined;
      atlasBytes = bytes;
    }
  }
  await check(page);
  // The sizes drawn first, whose glyphs made way for the later ones, and the last.
  await check([
    [0, 4],
    [sizes - 1, 60],
  ]);
  const fault = long.surface.takeFault();
  long.close();
  close();
  resources.dispose();
  return { sizes, frames, checks, fault, renewed };
}

/** A registry and recordings that count what captures keep of them. */
function captureOwners() {
  const held = { leases: 0, returned: 0, retained: 0, disposed: 0, twice: 0, ids: 0 };
  const registry = {
    allocateId: (prefix) => ({ id: `${prefix}:${++held.ids}`, generation: 1 }),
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
  const captureOf = (frame) => ({
    frame,
    retain() {
      held.retained++;
      let disposed = false;
      return {
        frame,
        dispose() {
          if (disposed) held.twice++;
          else held.disposed++;
          disposed = true;
        },
      };
    },
    dispose() {},
  });
  return { held, registry, captureOf };
}

const fetched = async (name) =>
  new Uint8Array(await (await fetch('/Urivf/tests/images/' + name)).arrayBuffer());

/**
 * Each test image through the browser's decoder and through the module's codec: the two must
 * agree on everything the header says and, within what two JPEG decoders differ by, on pixels.
 */
async function codecs(runtime) {
  const browser = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  const module = new EngineViewResources(
    engine,
    owner,
    () => runtime.openResources(engine.textInkOwner),
    {
      browserDecoders: false,
    },
  );
  const store = runtime.openResources(engine.textInkOwner);
  const result = {};
  for (const name of [
    'quad.png',
    'quad.jpg',
    'quad.webp',
    'frames.gif',
    'once.gif',
    'frames.webp',
    'turned.jpg',
    'cut.png',
  ]) {
    const bytes = await fetched(name);
    const entry = (result[name] = {});
    const header = store.openCodec(bytes);
    const frames = await openBrowserImage(bytes, header);
    entry.browser = frames !== undefined;
    frames?.close();
    header.dispose();
    const decode = async (resources) => {
      const codec = await resources.instantiateCodec(bytes, { targetWidth: 4, targetHeight: 3 });
      const decoded = { frames: [codec.frameCount, codec.repetitionCount], durations: [] };
      const pixels = [];
      try {
        // One frame more than the animation holds: the first follows the last.
        for (let index = 0; index <= codec.frameCount; index++) {
          const frame = await codec.getNextFrame();
          decoded.size = [frame.width, frame.height];
          decoded.durations.push(frame.duration);
          pixels.push(...resources.imagePixels(frame.descriptor).pixels);
          frame.retire();
        }
      } catch (error) {
        decoded.error = error.stage ?? error.message;
      }
      codec.dispose();
      return { decoded, pixels };
    };
    const [a, b] = [await decode(browser), await decode(module)];
    entry.decoded = a.decoded;
    entry.same = JSON.stringify(a.decoded) === JSON.stringify(b.decoded);
    entry.difference = a.pixels.reduce(
      (max, value, index) => Math.max(max, Math.abs(value - b.pixels[index])),
      a.pixels.length === b.pixels.length ? 0 : 255,
    );
  }
  // Cancelled while the browser decodes: the request rejects and nothing is kept.
  const codec = await browser.instantiateCodec(await fetched('frames.gif'));
  const cancelled = codec.getNextFrame();
  codec.dispose();
  result.cancelled = await cancelled.then(
    () => 'resolved',
    () => 'rejected',
  );
  result.held = [browser.stats, module.stats];
  for (const each of [browser, module, store]) each.dispose();
  return result;
}

/**
 * A capture through `EngineDisplay`: drawn by the surface that first shows it, kept as a
 * texture, read back only when its bytes are asked for, and drawn again on the surface of a
 * platform-view foreground.
 */
async function captures(runtime, api, fonts, probe) {
  const result = { failures: [], uploads: [], sources: 0 };
  const { held, registry, captureOf } = captureOwners();
  const resources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  resources.bind(registry);
  const red = [255, 0, 0, 255],
    green = [0, 255, 0, 255],
    blue = [0, 0, 255, 255],
    yellow = [255, 255, 0, 255],
    white = [255, 255, 255, 255],
    nothing = [0, 0, 0, 0];
  const nested = record(viewMetrics(30, 20), (c) =>
    c.drawRect(Rect.fromLTWH(20, 12, 6, 6), fill(0xffffff00)),
  );
  // A 6-unit green letter on its own green background, laid out once in the view's store.
  const { text, input, close: closeText } = textOf(resources, fonts);
  const paragraph = text.layout(
    input('M', 20, { fontSize: 6, color: 0xff00ff00, style: { backgroundColor: 0xff00ff00 } }),
  ).resource;
  const display = new EngineDisplay(
    engine,
    {
      kindOf: (resource) =>
        resources.has(resource)
          ? 'image'
          : resource.id === pictureResource.id
            ? 'picture'
            : text.kindOf(resource),
      pictures: { frame: () => nested },
      images: {
        source: (resource) => resources.source(resource),
        setCaptureTarget: (target) => resources.setCaptureTarget(target),
      },
      paragraphs: {
        source(resource) {
          result.sources++;
          return text.source(resource);
        },
      },
      setRetirementListener: (listener) => resources.setRetirementListener(listener),
    },
    owner,
    api,
    async () => runtime,
    {},
    {
      failure: (stage, error) => result.failures.push(`${stage}: ${error?.message ?? error}`),
      frame() {},
      refused() {},
      resources: (bytes, uploaded) => result.uploads.push(uploaded),
      textures() {},
      pipelines() {},
      recovered() {},
      lost: (reason) => result.failures.push('lost: ' + reason),
    },
  );
  const canvas = canvasOf(160, 100);
  await display.open(canvas);
  let metrics = viewMetrics(80, 50);
  display.updateMetrics(metrics);
  const lease = { transfer() {}, returnBy() {} };
  const submit = async (commands, composition) => {
    let status;
    for (let attempt = 0; attempt < 120 && status !== 'accepted'; attempt++) {
      display.pollCompletedFrames();
      if (display.canBuildFrame())
        ({ status } = display.submit(
          freezeFrame({ owner, sequence: ++sequence, metrics }, commands),
          lease,
          undefined,
          composition,
        ));
      if (status !== 'accepted') await new Promise(requestAnimationFrame);
    }
    return status;
  };

  // An image decoded from a file, kept in the view's store and drawn by the recording.
  const codec = await resources.instantiateCodec(await fetched('quad.png'));
  const stored = await codec.getNextFrame();
  codec.dispose();
  // 30 pixels a row are 120 bytes, which the GPU pads to 256 when it copies them back.
  const recording = record(
    viewMetrics(30, 20),
    (c) => {
      c.drawRect(Rect.fromLTWH(0, 0, 15, 10), fill(0xffff0000));
      c.drawRect(Rect.fromLTWH(15, 0, 15, 5), fill(0x800000ff));
      c.saveLayer(null, new Paint({ imageFilter: ImageFilter.dilate({ radiusX: 2, radiusY: 1 }) }));
      c.drawRect(Rect.fromLTWH(24, 8, 1, 1), fill(0xff00ffff));
      c.restore();
    },
    [
      { op: 'image', resource: stored.descriptor, rect: { x: 0, y: 10, width: 8, height: 6 } },
      { op: 'drawPicture', resource: pictureResource },
      { op: 'paragraph', resource: paragraph, x: 10, y: 12 },
    ],
  );
  // Premultiplied RGBA of the capture, top row first.
  const expected = [
    [5, 5, red],
    [20, 2, [0, 0, 128, 128]],
    [20, 8, nothing],
    [22, 7, [0, 255, 255, 255]],
    [26, 9, [0, 255, 255, 255]],
    [27, 9, nothing],
    [1, 11, red],
    [6, 11, green],
    [1, 14, blue],
    [6, 14, [128, 128, 128, 128]],
    [22, 14, yellow],
    [12, 14, green],
    [28, 18, nothing],
    [29, 0, [0, 0, 128, 128]],
    [0, 19, nothing],
  ];
  // The capture at (10, 5) of a white view, two device pixels a unit.
  const shown = (left, top) =>
    expected.map(([x, y, [r, g, b, a]]) => [
      (left + x) * 2 + 1,
      (top + y) * 2 + 1,
      [r + 255 - a, g + 255 - a, b + 255 - a, 255],
    ]);
  const drawing = (image, x = 10, y = 5) => [
    { op: 'clear', color: 0xffffffff },
    { op: 'image', resource: image.descriptor, rect: { x, y, width: 30, height: 20 } },
  ];

  // The handle exists at once: nothing was drawn, and the recording is held.
  const image = resources.rasterize(captureOf(recording), 30, 20);
  result.deferred = { ...held, images: resources.stats.images, sources: result.sources };
  result.status = await submit(drawing(image));
  result.shown = compare(read(canvas), 160, shown(10, 5));
  // Later frames draw the texture the surface kept: nothing is uploaded or drawn again.
  await submit(drawing(image));
  await submit(drawing(image, 12, 6));
  result.moved = compare(read(canvas), 160, shown(12, 6));

  // Bytes are read back when asked for, and only then.
  const raw = await image.readBytes('rawRgba');
  result.rawLength = raw.length;
  result.raw = compare(raw, 30, expected);
  const straight = await image.readBytes('rawStraightRgba');
  result.straight = compare(straight, 30, [
    [20, 2, [0, 0, 255, 128]],
    [6, 14, [255, 255, 255, 128]],
    [20, 8, nothing],
  ]);
  const png = await image.readBytes('png');
  result.pngSignature = Array.from(png.subarray(0, 4));
  const reader = await resources.instantiateCodec(png);
  const decoded = await reader.getNextFrame();
  reader.dispose();
  const again = resources.imagePixels(decoded.descriptor);
  result.png = [
    again.width,
    again.height,
    again.pixels.reduce((max, value, index) => Math.max(max, Math.abs(value - raw[index])), 0),
  ];
  decoded.retire();

  // The asynchronous API draws before it resolves, so a recording that cannot be drawn
  // rejects there; the view goes on and the request keeps nothing.
  const later = await resources.rasterizeAsync(captureOf(recording), 30, 20);
  result.laterRaw = compare(await later.readBytes('rawRgba'), 30, expected);
  const unsupported = record(viewMetrics(30, 20), (c) =>
    drawUndrawable(c, probe, Rect.fromLTWH(0, 0, 4, 4)),
  );
  const before = { ...held };
  result.refused = await resources.rasterizeAsync(captureOf(unsupported), 30, 20).then(
    () => 'resolved',
    (error) => error.stage,
  );
  result.refusedKept = [
    held.leases - before.leases - (held.returned - before.returned),
    held.retained - before.retained - (held.disposed - before.disposed),
    display.canBuildFrame(),
  ];

  // A platform-view foreground has a device of its own, so its surface draws the recording
  // again; the display's own surface keeps its texture.
  const foreground = canvasOf(160, 100);
  const part = (start) => ({ start, end: start + 1, prefix: [], restoreCount: 0 });
  result.foregroundStatus = await submit(drawing(image), {
    background: part(0),
    layers: [{ canvas: foreground, range: part(1) }],
  });
  result.foreground = [
    ...compare(
      read(foreground),
      160,
      // A canvas reads back with straight alpha.
      expected.map(([x, y, [r, g, b, a]]) => [
        (10 + x) * 2 + 1,
        (5 + y) * 2 + 1,
        a ? [(r * 255) / a, (g * 255) / a, (b * 255) / a, a] : nothing,
      ]),
    ),
    ...compare(read(canvas), 160, [[41, 21, white]]),
  ];
  display.releaseCanvas(foreground);

  // The foreground of a native view goes to its host before the frame is submitted, so a
  // resource only that frame names reaches the surface here.
  const fresh = resources.rasterize(captureOf(recording), 30, 20);
  const native = resources.rasterPlatformView(
    freezeFrame({ owner, sequence: ++sequence, metrics }, drawing(fresh)),
    part(1),
    { x: 18, y: 8, width: 64, height: 44 },
  );
  result.native = [
    native.length,
    ...compare(native, 64, [
      ...expected.map(([x, y, color]) => [2 + x * 2 + 1, 2 + y * 2 + 1, color]),
      [0, 0, nothing],
      [63, 43, nothing],
    ]),
  ];
  result.nativeStatus = await submit(drawing(fresh));
  result.nativeShown = compare(read(canvas), 160, shown(10, 5));

  // A resized view draws the same texture into its new backing.
  metrics = viewMetrics(100, 60);
  display.updateMetrics(metrics);
  result.resizedStatus = await submit(drawing(image));
  result.resized = [canvas.width, canvas.height, ...compare(read(canvas), 200, shown(10, 5))];
  result.paragraph = [result.sources, text.stats.shaping.builds, text.stats.paragraphs];

  // Closing with a read in flight rejects it; every reference then goes once.
  const closing = image.readBytes('rawRgba');
  display.dispose();
  result.closing = await closing.then(
    () => 'resolved',
    (error) => error.message,
  );
  result.afterClose = await image.readBytes('rawRgba').then(
    () => 'resolved',
    (error) => error.message,
  );
  for (const each of [image, later, fresh, stored]) {
    each.retire();
    each.retire();
  }
  result.held = { ...held, ...resources.stats };
  closeText();
  resources.dispose();
  canvas.remove();
  foreground.remove();
  return result;
}

/**
 * Frames through `EngineDisplay`, with a loss part way and closing while frames are pending.
 * They draw a picture, a capture and a paragraph.
 */
async function lifetime(runtime, api, fonts) {
  const canvas = canvasOf(200, 100);
  // A capture drawn by every frame, whose recording draws an image the view's store holds:
  // the surface that follows the loss takes the pixels from the store and draws the
  // recording again.
  const { held, registry, captureOf } = captureOwners();
  const resources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  resources.bind(registry);
  const magenta = [255, 0, 255, 255];
  // A paragraph every frame draws: black letters on blue, laid out once. The surface that
  // follows the loss takes the same layout from the store.
  const { text, input, close: closeText } = textOf(resources, fonts);
  const words = text.layout(
    input('Mg', 60, { fontSize: 20, style: { backgroundColor: 0xff0000ff } }),
  );
  const kept = resources.createRgbaFrame(solid(2, 2, magenta), 2, 2);
  const capture = resources.rasterize(
    captureOf(
      freezeFrame({ owner, sequence: ++sequence, metrics: viewMetrics(20, 10) }, [
        { op: 'image', resource: kept.descriptor, rect: { x: 0, y: 0, width: 20, height: 10 } },
      ]),
    ),
    20,
    10,
  );
  const first = (read) =>
    read.then(
      (bytes) => Array.from(bytes.subarray(0, 4)).join(),
      (error) => 'rejected: ' + error.message,
    );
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
  const display = new EngineDisplay(
    engine,
    {
      kindOf: (resource) =>
        resources.has(resource)
          ? 'image'
          : resource.id === pictureResource.id
            ? 'picture'
            : text.kindOf(resource),
      pictures: { frame: () => picture },
      images: {
        source: (resource) => resources.source(resource),
        setCaptureTarget: (target) => resources.setCaptureTarget(target),
      },
      paragraphs: {
        source(resource) {
          counts.paragraphSources = (counts.paragraphSources ?? 0) + 1;
          return text.source(resource);
        },
      },
      setRetirementListener: (listener) => resources.setRetirementListener(listener),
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
      textures() {},
      pipelines() {},
      recovered: () => counts.recovered++,
      lost: (reason) => (counts.lost = reason),
    },
  );
  display.observe((event) => {
    if (event.kind === 'submitted') {
      counts.submitted++;
      // The backend that draws the first surface, to compare with the one after the loss.
      counts.opened ??= display.description;
    }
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
      record(
        metrics,
        () => {},
        [
          { op: 'drawPicture', resource: pictureResource },
          {
            op: 'image',
            resource: capture.descriptor,
            rect: { x: 60, y: 30, width: 20, height: 10 },
          },
          { op: 'paragraph', resource: words.resource, x: 10, y: 36 },
        ],
        color,
      ),
      new Lease(),
    );
    if (result.status === 'rejected' && result.reason === 'busy') counts.busy++;
    return result;
  };
  // A busy computer may take longer than the last frames to give the GPU back.
  for (let frame = 0; frame < 240 || (!counts.lastColor && frame < 1200); frame++) {
    display.pollCompletedFrames();
    if (frame === 60) {
      metrics = viewMetrics(120, 70);
      display.updateMetrics(metrics);
    }
    if (frame === 100)
      void first(capture.readBytes('rawRgba')).then((read) => (counts.read = read));
    if (frame === 120) {
      // A read the GPU has not answered when the device goes must still settle.
      void first(capture.readBytes('rawRgba')).then((read) => (counts.readAtLoss = read));
      if (loseContext) loseContext.loseContext();
      // device.destroy() would unmap the buffers palettev keeps mapped, which no real loss does.
      else await window.crashGpu();
    }
    if (display.canBuildFrame()) {
      const result = submit((0xff000000 | (frame * 997)) >>> 0);
      if (result.status === 'accepted' && frame > 200 && !counts.lastColor) {
        // The display draws right after a recovery: check one frame in its own task.
        const check = submit(0xff00ff00);
        if (check.status === 'accepted') {
          const data = read(canvas);
          counts.lastColor = compare(data, canvas.width, [
            [10, 10, [0, 255, 0, 255]],
            [90, 50, [255, 255, 0, 255]],
            [130, 70, magenta],
          ]).length
            ? 'wrong'
            : 'ok';
          // The paragraph after the loss: its blue line box, and black glyphs inside it.
          {
            const { x, y, width, height } = words.lines[0].bounds;
            const box = [(10 + x) * 2, (36 + y) * 2, (10 + x + width) * 2, (36 + y + height) * 2];
            counts.lastText = [
              compare(data, canvas.width, [
                [Math.ceil(box[0]) + 1, Math.ceil(box[1]) + 1, [0, 0, 255, 255]],
              ]).length,
              count(data, canvas.width, box, (r, g, b) => r + g + b < 120) > 0,
            ];
          }
        }
      }
    }
    await new Promise(requestAnimationFrame);
  }
  counts.readAfter = await first(capture.readBytes('rawRgba'));
  // Close with a frame the GPU has not finished, and a capture read it has not answered.
  submit(0xff0000ff);
  counts.pendingAtClose = counts.submitted - counts.retired;
  counts.reopened = display.description;
  const closing = first(capture.readBytes('rawRgba'));
  display.dispose();
  counts.readAtClose = await closing;
  capture.retire();
  kept.retire();
  counts.capture = { ...held, ...resources.stats };
  // One layout served both surfaces: the text was shaped and broken into lines once.
  counts.text = [text.stats.shaping.builds, text.stats.paragraphs];
  closeText();
  resources.dispose();
  canvas.remove();
  return { ...counts, outstanding: outstanding.size, generation: display.surfaceGeneration };
}

// Exercise the effect path with no GLSL and no SkSL.
function wgslOnly({ webgl2, skia, ...asset }) {
  return { ...asset, bindings: webgl2.bindings };
}

async function filterPixels(runtime, api, probe, quadrants) {
  const canvas = canvasOf(7, 7);
  const surface = await runtime.open(canvas, api, owner);
  const programs = programTable(surface);
  const metrics = { ...viewMetrics(7, 7), physicalWidth: 7, physicalHeight: 7, scale: 1 };
  const target = { width: 7, height: 7, scale: 1, left: 0, right: 7, bottom: 7 };
  const bounds = Rect.fromLTWH(0, 0, 7, 7);
  const center = Rect.fromLTWH(3, 3, 1, 1);
  const radii = { radiusX: 2, radiusY: 1 };
  const grow = ImageFilter.dilate(radii);
  const shrink = ImageFilter.erode(radii);
  const red = [255, 0, 0, 255];
  const clear = [0, 0, 0, 0];
  const dot = new Uint8Array(7 * 7 * 4);
  dot.set(red, 24 * 4);
  surface.registerImage(1, 1, 7, 7, dot);
  const image = (c) => c.image({ id: 'dot', generation: 1 }, bounds);
  const layer =
    (imageFilter, draw, area = null, color = 0xff000000) =>
    (c) => {
      c.saveLayer(area, new Paint({ imageFilter, color }));
      draw(c);
      c.restore();
    };
  const encodeDraw = (draw) =>
    encodeFrame(
      record(metrics, draw),
      (resource) => (resource.id === 'top' ? { id: 3, generation: 1 } : resolve()),
      { format: 'web', sksl: engine.sksl, programs },
    );
  const out = { mismatches: [], counts: {}, refused: [], readbacks: 0 };
  const grid = (pixel) =>
    Array.from({ length: 49 }, (_, n) => {
      const x = n % 7,
        y = Math.floor(n / 7);
      return [x, y, pixel(x, y)];
    });
  const original = grid((x, y) => (x === 3 && y === 3 ? red : clear));
  const expanded = grid((x, y) => (Math.abs(x - 3) <= 2 && Math.abs(y - 3) <= 1 ? red : clear));
  // Count GPU readbacks only in ordinary frame submission, excluding the test's canvas copy.
  const [prototype, method] =
    api === 'webgpu'
      ? [GPUCommandEncoder.prototype, 'copyTextureToBuffer']
      : [WebGL2RenderingContext.prototype, 'readPixels'];
  const originalRead = prototype[method];
  function check(name, draw, samples, placement = target) {
    const bytes = encodeDraw(draw);
    prototype[method] = function (...args) {
      out.readbacks++;
      return originalRead.apply(this, args);
    };
    try {
      out.counts[name] = surface.submit(bytes, placement).effects.builtins;
    } finally {
      prototype[method] = originalRead;
    }
    const mismatches = compare(read(canvas), 7, samples);
    if (mismatches.length) out.mismatches.push({ name, mismatches });
  }
  try {
    const green = [0, 255, 0, 255];
    const blue = [0, 0, 255, 255];
    const resource = { id: 'dot', generation: 1 };
    const matrix = ColorFilter.matrix(swapRedGreen);
    const top = new Uint8Array(7 * 7 * 4);
    top.set([64, 32, 16, 128], (7 + 2) * 4);
    surface.registerImage(3, 1, 7, 7, top);
    check(
      'imageGamma',
      (c) =>
        c.addCommands([
          {
            op: 'drawImageRect',
            resource: { id: 'top', generation: 1 },
            src: bounds,
            dst: bounds,
            paint: new Paint({ colorFilter: ColorFilter.linearToSrgbGamma() }).snapshot(),
          },
        ]),
      [
        [2, 1, [188, 137, 99, 128]],
        [2, 5, clear],
        [0, 0, clear],
      ],
    );
    // The matrix leaves the default black paint unchanged. It must operate on texels.
    check(
      'image',
      (c) =>
        c.addCommands([
          {
            op: 'drawImageRect',
            resource,
            src: bounds,
            dst: bounds,
            paint: new Paint({ colorFilter: matrix }).snapshot(),
          },
        ]),
      [
        [3, 3, green],
        [0, 0, clear],
      ],
    );
    check(
      'nine',
      (c) =>
        c.addCommands([
          {
            op: 'drawImageNine',
            resource,
            center,
            dst: bounds,
            paint: new Paint({
              color: 0x80000000,
              colorFilter: ColorFilter.mode(0xff0000ff, 'srcIn'),
            }).snapshot(),
          },
        ]),
      [
        [3, 3, [0, 0, 255, 128]],
        [2, 3, clear],
        [0, 0, clear],
      ],
    );
    check(
      'imageShader',
      (c) => {
        const shader = new ImageShader(
          resource,
          'clamp',
          'clamp',
          [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        );
        c.drawRect(bounds, new Paint({ shader, colorFilter: matrix, invertColors: true }));
      },
      [
        [3, 3, [255, 0, 255, 255]],
        [1, 2, clear],
      ],
    );
    check(
      'tintedCopy',
      (c) => {
        c.drawRect(bounds, fill(0xff0000ff));
        c.addCommands([
          {
            op: 'drawImageRect',
            resource,
            src: bounds,
            dst: bounds,
            paint: new Paint({
              blendMode: 'src',
              colorFilter: ColorFilter.mode(0xff00ff00, 'screen'),
            }).snapshot(),
          },
        ]);
      },
      [
        [3, 3, [255, 255, 0, 255]],
        [0, 0, green],
      ],
    );
    check(
      'rotation',
      (c) => {
        c.save();
        c.translate(7, 0);
        c.rotate(Math.PI / 2);
        c.drawRect(bounds, new Paint({ shader: new RuntimeShader(wgslOnly(quadrants), [3, 3]) }));
        c.restore();
      },
      [
        [5, 1, red],
        [5, 5, [255, 255, 0, 255]],
        [1, 1, blue],
        [1, 5, [0, 255, 255, 255]],
      ],
    );
    check(
      'diagonal',
      (c) => {
        c.save();
        c.translate(3.5, 3.5);
        c.rotate(Math.PI / 4);
        c.translate(-3.5, -3.5);
        c.drawRect(
          bounds,
          new Paint({ shader: new RuntimeShader(wgslOnly(quadrants), [3.5, 3.5]) }),
        );
        c.restore();
      },
      [
        [3, 1, red],
        [5, 3, [255, 255, 0, 255]],
        [1, 3, blue],
        [3, 5, [0, 255, 255, 255]],
        [0, 0, clear],
      ],
    );
    for (const fillType of ['nonZero', 'evenOdd']) {
      check(
        fillType,
        (c) => {
          c.drawRect(bounds, fill(0xffff0000));
          const path = new Path();
          path.fillType = fillType;
          path.addRect(Rect.fromLTWH(1, 1, 3, 4));
          path.addRect(Rect.fromLTWH(3, 1, 3, 4));
          c.save();
          c.clipPath(path, { clipOp: 'difference' });
          c.drawRect(bounds, fill(0xff0000ff));
          c.restore();
          c.drawRect(Rect.fromLTWH(2, 2, 1, 1), fill(0xff00ff00));
        },
        [
          [0, 0, blue],
          [1, 3, red],
          [2, 2, green],
          [3, 3, fillType === 'nonZero' ? red : blue],
          [5, 2, red],
          [5, 6, blue],
        ],
      );
    }
    const quarterRed = [255, 0, 0, 64];
    for (const [blendMode, expected] of [
      ['clear', clear],
      ['src', clear],
      ['srcIn', [0, 0, 255, 32]],
      ['dstIn', [255, 0, 0, 32]],
      ['srcOut', [0, 0, 255, 96]],
      ['dstATop', [64, 0, 191, 128]],
      ['modulate', [255, 0, 0, 32]],
    ]) {
      check(
        blendMode,
        (c) => {
          c.drawRect(bounds, fill(0x40ff0000));
          const color =
            blendMode === 'src' ? 0 : blendMode === 'modulate' ? 0x80ff00ff : 0x800000ff;
          c.drawRect(Rect.fromLTWH(1, 2, 4, 3), new Paint({ blendMode, color }));
        },
        grid((x, y) => (x >= 1 && x < 5 && y >= 2 && y < 5 ? expected : quarterRed)),
      );
    }
    check(
      'lateClear',
      (c) => {
        c.drawRect(bounds, fill(0xffff0000));
        c.save();
        c.clipRect(Rect.fromLTWH(0, 2, 4, 2));
        c.addCommands([{ op: 'clear', color: 0x800000ff }]);
        c.restore();
      },
      [
        [1, 1, red],
        [1, 2, [0, 0, 255, 128]],
        [5, 2, red],
      ],
    );
    check(
      'pathBackdrop',
      (c) => {
        c.saveLayer(null, new Paint({ color: 0x80000000 }));
        c.drawRect(bounds, fill(0xffff0000));
        c.save();
        const cut = new Path();
        cut.moveTo(0, 0);
        cut.lineTo(6, 0);
        cut.lineTo(0, 6);
        cut.close();
        c.clipPath(cut, { clipOp: 'difference' });
        c.drawRect(bounds, new Paint({ blendMode: 'clear' }));
        c.saveBackdropFilter(new Paint({ imageFilter: ImageFilter.dilate({ radiusX: 2 }) }));
        c.restore();
        c.restore();
        c.restore();
      },
      [
        [1, 1, [255, 0, 0, 128]],
        [5, 1, [255, 0, 0, 128]],
        [6, 6, clear],
      ],
    );
    check(
      'stroke',
      (c) => {
        c.drawRect(bounds, fill(0xffff0000));
        c.drawRect(
          Rect.fromLTWH(1.5, 1.5, 4, 4),
          new Paint({ style: 'stroke', strokeWidth: 1, blendMode: 'src', color: 0 }),
        );
      },
      [
        [0, 0, red],
        [1, 3, clear],
        [3, 3, red],
        [5, 4, clear],
      ],
    );
    check(
      'fractional',
      (c) => {
        c.drawRect(bounds, fill(0xffff0000));
        c.save();
        c.clipRect(Rect.fromLTWH(0, 0, 4, 7));
        c.drawRect(Rect.fromLTWH(1.5, 1, 5, 4), new Paint({ blendMode: 'src', color: 0x800000ff }));
        c.restore();
      },
      [
        [0, 2, red],
        [1, 2, [170, 0, 85, 192]],
        [2, 2, [0, 0, 255, 128]],
        [4, 2, red],
      ],
    );
    check(
      'restore',
      (c) => {
        c.drawRect(bounds, fill(0xffff0000));
        c.saveLayer(Rect.fromLTWH(2, 2, 3, 3), new Paint({ blendMode: 'src' }));
        c.drawRect(center, fill(0xff0000ff));
        c.restore();
      },
      // To Skia the bounds of a layer are a hint, so the mode reaches past them, as with Ganesh.
      [
        [1, 1, engine === palettev ? red : clear],
        [2, 2, clear],
        [3, 3, blue],
        [4, 4, clear],
        [5, 5, engine === palettev ? red : clear],
      ],
    );
    check('dilate', layer(grow, image), expanded);
    check('erode', layer(ImageFilter.compose({ outer: shrink, inner: grow }), image), original);
    check('identity', layer(ImageFilter.erode(), image), original);
    check(
      'edge',
      layer(shrink, (c) => c.drawRect(bounds, fill(0xffff0000))),
      grid((x, y) => (x >= 2 && x <= 4 && y >= 1 && y <= 5 ? red : clear)),
    );
    check(
      'channels',
      layer(ImageFilter.dilate({ radiusX: 1 }), (c) => {
        c.drawRect(center, fill(0x80ff0000));
        c.drawRect(Rect.fromLTWH(4, 3, 1, 1), fill(0xff0000ff));
      }),
      [
        [2, 3, [255, 0, 0, 128]],
        [3, 3, [128, 0, 255, 255]],
        [5, 3, [0, 0, 255, 255]],
      ],
    );
    check(
      'bounds',
      layer(grow, (c) => c.drawRect(center, fill(0xffff0000)), center),
      expanded,
    );
    check(
      'dpr',
      layer(ImageFilter.dilate({ radiusX: 1, radiusY: 0.5 }), (c) =>
        c.drawRect(Rect.fromLTWH(1.5, 1.5, 0.5, 0.5), fill(0xffff0000)),
      ),
      expanded,
      { ...target, scale: 2 },
    );
    // The sample is outside the clip. Only the output inside the clip is composited.
    for (const backdrop of [false, true]) {
      check(
        backdrop ? 'backdrop' : 'clipped',
        (c) => {
          const draw = (c) => c.drawRect(center, fill(0x80ff0000));
          if (backdrop) draw(c);
          c.save();
          c.clipRect(Rect.fromLTWH(5, 3, 1, 1));
          if (backdrop) {
            c.saveBackdropFilter(new Paint({ imageFilter: grow }));
            c.restore();
          } else layer(grow, draw, null, 0x80000000)(c);
          c.restore();
        },
        grid((x, y) =>
          y === 3 && ((backdrop && x === 3) || x === 5) ? [255, 0, 0, backdrop ? 128 : 64] : clear,
        ),
      );
    }
    const half = (c) => c.drawRect(center, fill(0x80804020));
    check('linearToSrgb', layer(ColorFilter.linearToSrgbGamma(), half), [
      [3, 3, [188, 137, 99, 128]],
      [0, 0, clear],
    ]);
    check('srgbToLinear', layer(ColorFilter.srgbToLinearGamma(), half), [
      [3, 3, [55, 14, 4, 128]],
      [0, 0, clear],
    ]);
    check(
      'compose',
      layer(
        ImageFilter.compose({
          outer: ColorFilter.matrix(swapRedGreen),
          inner: ColorFilter.mode(0x80ff0000, 'srcOver'),
        }),
        (c) => c.drawRect(center, fill(0x800000ff)),
      ),
      [
        [3, 3, [0, 170, 85, 192]],
        [0, 0, [0, 255, 0, 128]],
      ],
    );
    check(
      'wgsl',
      layer(
        ImageFilter.shader({ effect: wgslOnly(probe), uniforms: [0, 1, 1, 0, 1] }, { bounds }),
        image,
      ),
      [
        [3, 3, [0, 0, 255, 255]],
        [0, 0, clear],
      ],
    );

    const builtin = JSON.parse(builtinEffectPrograms.find(([id]) => id === 6)[1]);
    out.invalid = [];
    for (const change of [{ sampler: true }, { parameters: 16 }, { entryPoint: 'missing' }]) {
      try {
        surface.registerProgram(100, { ...builtin, wgsl: { ...builtin.wgsl, ...change } });
        out.invalid.push('accepted');
      } catch (error) {
        out.invalid.push(error.stage);
      }
    }
    // Skia filters with every blend mode and runs the SkSL of an app itself.
    const palettevRefuses = [
      ColorFilter.mode(0xff00ff00, 'src'),
      ImageFilter.shader({ source: passthrough, uniforms: [] }, { bounds }),
    ];
    for (const filter of [
      ...(engine === palettev ? palettevRefuses : []),
      ImageFilter.webGL2Backdrop(probe.webgl2, { bounds, parameters: new Uint8Array(48) }),
    ]) {
      surface.stage(encodeDraw(image), target);
      try {
        surface.stage(encodeDraw(layer(filter, image)), target);
        out.refused.push('accepted');
      } catch (error) {
        out.refused.push([error.stage, error.unsupported?.reasons]);
      }
      try {
        surface.present();
        out.refused.push('stale present');
      } catch (error) {
        if (error.stage !== 'frame-scene') throw error;
      }
    }
    // The picture path must survive the rejection of a nested legacy program.
    surface.registerPicture(
      2,
      1,
      encodeDraw(
        layer(
          ImageFilter.webGL2Backdrop(probe.webgl2, { bounds, parameters: new Uint8Array(48) }),
          image,
        ),
      ),
    );
    try {
      surface.stage(
        encodeFrame(
          record(metrics, () => {}, [{ op: 'drawPicture', resource: pictureResource }]),
          () => ({ id: 2, generation: 1 }),
          { format: 'web', sksl: engine.sksl, programs },
        ),
        target,
      );
    } catch (error) {
      out.picture = [
        error.stage,
        error.unsupported?.pictures,
        error.unsupported?.opcodes,
        error.unsupported?.reasons,
      ];
    }
    out.previous = compare(read(canvas), 7, [[3, 3, [0, 0, 255, 255]]]);
    await completion(surface);
    out.fault = surface.takeFault();
    return out;
  } finally {
    surface.dispose();
    canvas.remove();
  }
}

/** Gives the surface the SDK's effects, and app effects as frames name them. */
function programTable(surface) {
  for (const [id, program] of builtinEffectPrograms)
    surface.registerProgram(id, JSON.parse(program));
  const ids = new Map();
  return (gpu) => {
    let id = ids.get(gpu);
    if (id === undefined) {
      id = 16 + ids.size;
      ids.set(gpu, id);
      surface.registerProgram(id, JSON.parse(gpu));
    }
    return id;
  };
}

// Swaps red and green.
const swapRedGreen = [0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

/**
 * Backdrop effects one after another, a blurred strip, a filtered layer and a translucent
 * layer holding a backdrop. Every region is asymmetric top to bottom, so a flipped input or
 * output shows. Then runtime shader paints, which run their WGSL counterpart as a generator,
 * and what a text magnifier and a variable blur need.
 */
async function effects(runtime, api, probe, quadrants) {
  const canvas = canvasOf(120, 80);
  const surface = await runtime.open(canvas, api, owner);
  const programs = programTable(surface);
  const swap = (bounds) =>
    new Paint({
      imageFilter: ImageFilter.webGL2Backdrop(probe, {
        bounds,
        // std140: the two columns of `channels`, which trade red and blue, then `gain`.
        parameters: new Uint8Array(new Float32Array([0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]).buffer),
      }),
    });
  const backdrops = record(
    viewMetrics(60, 40),
    (c) => {
      c.drawRect(Rect.fromLTWH(0, 0, 30, 20), fill(0xffff0000));
      c.drawRect(Rect.fromLTWH(0, 20, 30, 20), fill(0xff0000ff));
      c.drawRect(Rect.fromLTWH(30, 0, 30, 40), fill(0xff00ff00));
      // Red and blue trade places over the left half; the children draw after it.
      c.saveBackdropFilter(swap(Rect.fromLTWH(0, 0, 30, 40)));
      c.drawRect(Rect.fromLTWH(2, 2, 4, 4), fill(0xffffff00));
      c.restore();
      // Then red and green over the top right, which must not undo the first.
      c.save();
      c.clipRect(Rect.fromLTWH(30, 0, 30, 20));
      c.saveBackdropFilter(new Paint({ imageFilter: ColorFilter.matrix(swapRedGreen) }));
      c.restore();
      c.restore();
      // A bounded blur across the bottom edge between red and green.
      c.saveBackdropFilter(
        new Paint({
          imageFilter: ImageFilter.blur({
            sigmaX: 2,
            sigmaY: 2,
            bounds: Rect.fromLTWH(20, 30, 20, 10),
          }),
        }),
      );
      c.restore();
    },
    [],
    0xffffffff,
  );
  const opacity = record(
    viewMetrics(60, 40),
    (c) => {
      for (const left of [0, 30]) {
        c.save();
        c.clipRect(Rect.fromLTWH(left, 0, 30, 40));
        c.saveBackdropFilter(
          new Paint({
            color: 0x80000000,
            imageFilter:
              left === 0
                ? ImageFilter.blur({ sigmaX: 1, sigmaY: 1 })
                : ColorFilter.matrix(swapRedGreen),
          }),
        );
        if (left) {
          // The inner filter must read the green result of the outer matrix.
          c.saveBackdropFilter(swap(Rect.fromLTWH(left, 0, 30, 40)));
          c.restore();
        }
        c.drawRect(Rect.fromLTWH(left + 5, 5, 20, 10), fill(0xffffffff));
        c.restore();
        c.restore();
      }
    },
    [],
    0xffff0000,
  );
  const layers = record(
    viewMetrics(60, 40),
    (c) => {
      c.saveLayer(null, new Paint({ imageFilter: ColorFilter.matrix(swapRedGreen) }));
      c.drawRect(Rect.fromLTWH(0, 0, 20, 10), fill(0xffff0000));
      c.drawRect(Rect.fromLTWH(0, 10, 20, 10), fill(0xff0000ff));
      c.restore();
      c.saveLayer(null, fill(0x80000000));
      c.drawRect(Rect.fromLTWH(20, 0, 20, 20), fill(0xff0000ff));
      c.saveBackdropFilter(swap(Rect.fromLTWH(20, 0, 20, 10)));
      c.restore();
      c.restore();
    },
    [],
    0xffffffff,
  );
  // Paint the quadrants from WGSL and binding metadata alone.
  const shaderPaint = (color) =>
    new Paint({
      color,
      shader: new RuntimeShader(wgslOnly(quadrants), [30, 20]),
    });
  const shaders = record(
    viewMetrics(60, 40),
    (c) => {
      c.save();
      c.clipRect(Rect.fromLTWH(0, 0, 60, 30));
      c.translate(2, 0);
      c.drawRect(Rect.fromLTWH(8, 5, 40, 30), shaderPaint(0xff000000));
      c.restore();
      c.drawRect(Rect.fromLTWH(52, 5, 6, 30), shaderPaint(0x80000000));
    },
    [],
    0xffffffff,
  );
  const masked = (style, sigma, color = 0xff000000) =>
    new Paint({ color, maskFilter: MaskFilter.blur(style, sigma) });
  const lens = record(
    viewMetrics(60, 40),
    (c) => {
      c.drawRect(Rect.fromLTWH(0, 0, 30, 20), fill(0xffff0000));
      c.drawRect(Rect.fromLTWH(0, 20, 30, 20), fill(0xff0000ff));
      c.drawRect(Rect.fromLTWH(30, 0, 30, 40), fill(0xff00ff00));
      // A magnifier over the green: twice the size, its middle at the red and blue edge.
      c.save();
      c.clipRect(Rect.fromLTWH(40, 10, 10, 10));
      c.saveBackdropFilter(
        new Paint({
          imageFilter: ImageFilter.matrix([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 15, -25, 0, 1], {
            filterQuality: 'high',
          }),
        }),
      );
      c.drawRect(Rect.fromLTWH(41, 11, 2, 2), fill(0xffffff00));
      c.restore();
      c.restore();
      // Blur styles: outside the shape only, inside it only, and the shape with its blur.
      c.drawRect(Rect.fromLTWH(34, 28, 8, 8), masked('outer', 2));
      c.drawRect(Rect.fromLTWH(50, 28, 8, 8), masked('inner', 2));
      c.drawRect(Rect.fromLTWH(52, 1, 6, 6), masked('solid', 1, 0x80000000));
      // A ramp from sigma 3 to none whose two levels meet over flat red. It reads 80 by 73
      // pixels, so the quarter-size level is 20 by 19, stretched by a twenty-fifth along y
      // only: the shares of the two levels still add up to one at every pixel.
      c.saveBackdropFilter(
        new Paint({
          imageFilter: ImageFilter.variableBlur({
            bounds: Rect.fromLTWH(0, 4, 31, 23.5),
            startSigma: 3,
            endSigma: 0,
            quality: 'adaptive',
          }),
        }),
      );
      c.restore();
    },
    [],
    0xffffffff,
  );
  const target = { width: 120, height: 80, scale: 2, left: 0, right: 120, bottom: 80 };
  const out = {};
  for (const [name, frame, samples] of [
    [
      'backdrops',
      backdrops,
      [
        [30, 20, [0, 0, 255, 255]],
        [30, 60, [255, 0, 0, 255]],
        [6, 6, [255, 255, 0, 255]],
        [90, 20, [255, 0, 0, 255]],
        [90, 50, [0, 255, 0, 255]],
        // Outside the blur's bounds the edge stays sharp.
        [58, 50, [255, 0, 0, 255]],
        [62, 50, [0, 255, 0, 255]],
      ],
    ],
    [
      'opacity',
      opacity,
      [
        [30, 20, [255, 128, 128, 255]],
        [30, 60, [255, 0, 0, 255]],
        [90, 20, [255, 128, 128, 255]],
        [90, 60, [127, 128, 0, 255]],
      ],
    ],
    [
      'layers',
      layers,
      [
        [20, 10, [0, 255, 0, 255]],
        [20, 30, [0, 0, 255, 255]],
        // Half of the swapped red over white, then half of the untouched blue.
        [60, 10, [255, 127, 127, 255]],
        [60, 30, [127, 127, 255, 255]],
        [100, 10, [255, 255, 255, 255]],
      ],
    ],
    [
      'shaders',
      shaders,
      [
        // The quadrants split at local (30, 20), which the translation puts at canvas 32.
        [40, 20, [255, 0, 0, 255]],
        [62, 20, [255, 0, 0, 255]],
        [66, 20, [255, 255, 0, 255]],
        [40, 50, [0, 0, 255, 255]],
        [90, 50, [0, 255, 255, 255]],
        // Clipped away.
        [40, 66, [255, 255, 255, 255]],
        // Half of yellow over white.
        [110, 20, [255, 255, 128, 255]],
        [110, 60, [128, 255, 255, 255]],
      ],
    ],
    [
      'lens',
      lens,
      [
        // The lens shows red above blue, its child, and green around it.
        [90, 24, [255, 0, 0, 255]],
        [90, 36, [0, 0, 255, 255]],
        [83, 23, [255, 255, 0, 255]],
        [104, 30, [0, 255, 0, 255]],
        // Nothing of an outer blur inside its shape, nothing of an inner one outside.
        [76, 64, [0, 255, 0, 255]],
        [98, 64, [0, 255, 0, 255]],
        // Half of black over green, not darker where shape and blur overlap.
        [110, 8, [0, 128, 0, 255]],
        // Both levels of the ramp together leave flat red as it was, and its clear end sharp.
        [30, 16, [255, 0, 0, 255]],
        [30, 54, [0, 0, 255, 255]],
      ],
    ],
  ])
    try {
      const result = surface.submit(
        encodeFrame(frame, resolve, { format: 'web', sksl: engine.sksl, programs }),
        target,
      );
      const data = read(canvas);
      out[name] = {
        passes: result.passes,
        effects: result.effects,
        mismatches: compare(data, 120, samples),
        // Across the blurred edge: neither pure red nor pure green.
        blurred: Array.from(data.subarray((70 * 120 + 60) * 4, (70 * 120 + 60) * 4 + 4)),
        // Beside the outer blur's shape, in the middle of the inner one, on the ramp's edge.
        shaded: [
          [66, 64],
          [108, 64],
          [30, 39],
        ].map(([x, y]) => Array.from(data.subarray((y * 120 + x) * 4, (y * 120 + x) * 4 + 4))),
      };
    } catch (error) {
      out[name] = { error: `${error.stage}: ${error.message}` };
    }
  await completion(surface);
  out.fault = surface.takeFault();
  surface.dispose();
  canvas.remove();
  return out;
}

/**
 * Bars that blur what lies under them, as a Cupertino page has at its top and bottom, and a
 * translucent strip between them. Each draws its color and a title in a clip of its own, so
 * the later ones read the part of the frame the first read. `cut` is the same frame with an
 * empty group before the strip and the second bar: the planner follows no group's reach, so
 * it cuts the frame again for each. The pixels must be the same either way.
 */
async function bars(runtime, api) {
  const canvas = canvasOf(120, 80);
  const surface = await runtime.open(canvas, api, owner);
  const programs = programTable(surface);
  const target = { width: 120, height: 80, scale: 2, left: 0, right: 120, bottom: 80 };
  const blur = (bounds) => ImageFilter.blur({ sigmaX: 1.5, sigmaY: 1.5, bounds });
  const bar = (c, top) => {
    c.save();
    // The second bar is placed by a translation.
    c.translate(0, top);
    c.clipRect(Rect.fromLTWH(0, 0, 60, 8));
    c.saveBackdropFilter(new Paint({ imageFilter: blur() }));
    c.drawRect(Rect.fromLTWH(0, 0, 60, 8), fill(0x40ffffff));
    // A title in a clip inside the bar's, which is no rectangle.
    const title = new Path();
    for (const [x, y] of [
      [22, 2],
      [38, 2],
      [38, 6],
      [26, 6],
    ])
      title.lineTo(x, y);
    title.close();
    c.save();
    c.clipPath(title);
    c.drawPaint(fill(0xff000000));
    c.restore();
    c.restore();
    c.restore();
  };
  const frame = (between) =>
    record(
      viewMetrics(60, 40),
      (c) => {
        c.drawRect(Rect.fromLTWH(0, 0, 30, 20), fill(0xffff0000));
        c.drawRect(Rect.fromLTWH(30, 0, 30, 20), fill(0xff00ff00));
        c.drawRect(Rect.fromLTWH(0, 20, 30, 20), fill(0xff0000ff));
        c.drawRect(Rect.fromLTWH(30, 20, 30, 20), fill(0xffffff00));
        bar(c, 0);
        between(c);
        // Half of a blur over the edge between the upper and the lower colors.
        c.saveBackdropFilter(
          new Paint({ color: 0x80000000, imageFilter: blur(Rect.fromLTWH(0, 17, 60, 6)) }),
        );
        c.restore();
        between(c);
        bar(c, 32);
      },
      [],
      0xffffffff,
    );
  const out = { passes: [] };
  try {
    const draw = (between) => {
      const bytes = encodeFrame(frame(between), resolve, {
        format: 'web',
        sksl: engine.sksl,
        programs,
      });
      out.passes.push(surface.submit(bytes, target).passes);
      return read(canvas);
    };
    const shared = draw(() => {});
    const cut = draw((c) => {
      c.saveLayer(null, fill(0x80000000));
      c.restore();
    });
    out.differing = shared.reduce((count, value, at) => count + (value !== cut[at]), 0);
    out.mismatches = compare(shared, 120, [
      // A quarter of white over the blurred colors, away from their edges.
      [20, 8, [255, 64, 64, 255]],
      [100, 8, [64, 255, 64, 255]],
      [20, 72, [64, 64, 255, 255]],
      [100, 72, [255, 255, 64, 255]],
      [60, 8, [0, 0, 0, 255]],
      [60, 72, [0, 0, 0, 255]],
      // Between the bars and outside the strip nothing changed.
      [20, 24, [255, 0, 0, 255]],
      [100, 56, [255, 255, 0, 255]],
    ]);
    // In the strip, across the edge between red and blue, and in a bar across that between
    // blue and yellow.
    out.blurred = [
      [20, 39],
      [60, 78],
    ].map(([x, y]) => Array.from(shared.subarray((y * 120 + x) * 4, (y * 120 + x) * 4 + 4)));
  } catch (error) {
    out.error = `${error.stage}: ${error.message}`;
  }
  await completion(surface);
  out.fault = surface.takeFault();
  surface.dispose();
  canvas.remove();
  return out;
}

/**
 * Small blurred shapes, such as the shadows of thumbs and knobs. A surface blurs one the first
 * time, makes a picture of it when a later frame draws the same shape, and from then on puts the
 * picture in place. Every frame is also drawn by a surface that has kept nothing, and the two
 * must agree in every pixel.
 */
async function shadows(runtime, api) {
  // The textures of the pictures, which only WebGPU names.
  const textures = [];
  const device = api === 'webgpu' ? globalThis.GPUDevice?.prototype : undefined;
  const create = device?.createTexture;
  if (create)
    device.createTexture = function (descriptor) {
      const texture = create.call(this, descriptor);
      if (descriptor.label === 'Urivf palettev blurred shape') {
        const entry = { destroyed: 0, pixels: descriptor.size.width * descriptor.size.height };
        const destroy = texture.destroy;
        texture.destroy = function () {
          entry.destroyed++;
          return destroy.call(this);
        };
        textures.push(entry);
      }
      return texture;
    };
  const metrics = viewMetrics(200, 150);
  const sized = (width) => ({ width, height: 300, scale: 2, left: 0, right: 400, bottom: 300 });
  const soft = (color, sigma) => new Paint({ color, maskFilter: MaskFilter.blur('normal', sigma) });
  const ground = (c) => {
    c.drawRect(Rect.fromLTWH(0, 0, 100, 150), fill(0xffd0e0ff));
    c.drawRect(Rect.fromLTWH(100, 0, 100, 75), fill(0xffffe0c0));
  };
  // Six shapes, moved together by (dx, dy). `cut` narrows the clip around the last one, and
  // `blend` draws a mode that reads the target, for which palettev draws the scene in a layer.
  const knobs = ({
    dx = 0,
    dy = 0,
    cut = 0,
    grow = 0,
    color = 0x0f000000,
    sigma = 1.5,
    blend = false,
  } = {}) =>
    record(
      metrics,
      (c) => {
        ground(c);
        if (blend)
          c.drawRect(
            Rect.fromLTWH(20, 15, 150, 30),
            new Paint({ color: 0xff80c0ff, blendMode: 'multiply' }),
          );
        c.translate(dx, dy);
        // A thumb that begins a quarter of a unit past a pixel.
        c.drawCircle(new Offset(30.25, 30), 10 + grow, soft(0x40000000, 1.5));
        // The two shadows of a knob. The wide one is blurred at half and quarter its size.
        c.drawRRect(Rect.fromLTWH(60, 20.5, 31, 27), 13.5, soft(0x26000000, 4.5));
        c.drawRRect(Rect.fromLTWH(60, 23.5, 31, 27), 13.5, soft(color, 0.5));
        // On whole pixels.
        c.drawRect(Rect.fromLTWH(120, 20, 24, 16), soft(0x80ff0000, 2));
        // The round corner of a clip cuts the picture where it is put.
        c.save();
        c.clipRRect(Rect.fromLTWH(8, 70, 70, 70), 30);
        c.drawRect(Rect.fromLTWH(16, 78, 20, 20), soft(0xc0000080, 1.5));
        c.restore();
        c.save();
        c.clipRect(Rect.fromLTWH(100 + cut, 80, 90 - cut, 60));
        c.drawCircle(new Offset(150, 110), 9, soft(0x60000000, sigma));
        c.restore();
      },
      [],
      0xffffffff,
    );
  // `count` shapes of `side` units, each of its own color, eight to a row `step` units apart.
  const many = (count, side, step, sigma, from = 8) =>
    record(
      metrics,
      (c) => {
        ground(c);
        for (let index = 0; index < count; index++) {
          const [column, row] = [index % 8, Math.floor(index / 8)];
          c.drawRect(
            Rect.fromLTWH(from + column * step, from + row * step, side, side),
            soft(0x40000000 + index * 0x050301, sigma),
          );
        }
      },
      [],
      0xffffffff,
    );
  const counts = (surface) => {
    const stats = surface.takeTextureStats();
    return [stats.shapePicturesDrawn, stats.shapePicturesMade, stats.shapesBlurred];
  };
  const differing = (a, b) => a.reduce((count, value, at) => count + (value !== b[at]), 0);
  /** What a surface that has kept nothing draws. */
  const fresh = async (bytes, target) => {
    const canvas = canvasOf(target.width, 300);
    const surface = await runtime.open(canvas, api, owner);
    try {
      surface.submit(bytes, target);
      const data = read(canvas);
      const [drawn, made] = counts(surface);
      await completion(surface);
      if (drawn || made) throw Error('a new surface drew from a picture');
      return data;
    } finally {
      surface.dispose();
      canvas.remove();
    }
  };
  const out = { steps: {}, differing: {} };
  const canvas = canvasOf(400, 300);
  let surface;
  try {
    surface = await runtime.open(canvas, api, owner);
    let target = sized(400);
    const draw = async (name, frame) => {
      const bytes = encode(frame);
      const before = counts(surface);
      surface.submit(bytes, target);
      const data = read(canvas);
      out.steps[name] = counts(surface).map((count, index) => count - before[index]);
      const unlike = differing(data, await fresh(bytes, target));
      if (unlike) out.differing[name] = unlike;
      return data;
    };
    const first = await draw('first', knobs());
    await draw('second', knobs());
    await draw('third', knobs());
    // The blurs are there, and the corner of the clip took the corner of one.
    const at = (x, y) => Array.from(first.subarray((y * 400 + x) * 4, (y * 400 + x) * 4 + 4));
    out.ink = [at(60, 60), at(151, 68), at(52, 176), at(33, 157), at(300, 220)];
    await draw('whole pixels away', knobs({ dx: 3, dy: -2 }));
    await draw('part of a pixel away', knobs({ dx: 0.25, dy: 0.75 }));
    await draw('part of a pixel away again', knobs({ dx: 0.25, dy: 0.75 }));
    // What the target or a clip cuts is another picture, of the part that is left.
    await draw('past the edge', knobs({ dx: -16 }));
    await draw('past the edge again', knobs({ dx: -16 }));
    await draw('past the edge once more', knobs({ dx: -16 }));
    await draw('cut by a clip', knobs({ cut: 45 }));
    const changed = { grow: 0.5, color: 0x18000000, sigma: 2 };
    await draw('changed', knobs(changed));
    await draw('changed again', knobs(changed));
    // In a scene drawn in a layer of its own, from pictures and into new ones.
    await draw('in a layer', knobs({ blend: true }));
    await draw('in a layer elsewhere', knobs({ blend: true, dx: 0.4 }));
    await draw('in a layer elsewhere again', knobs({ blend: true, dx: 0.4 }));
    const kept = surface.takeTextureStats();
    out.kept = [kept.shapePictures, kept.shapePictureBytes];
    out.textures = [textures.length, textures.reduce((sum, { pixels }) => sum + pixels * 5, 0)];
    // A frame that is staged and dropped draws nothing and keeps nothing.
    const before = counts(surface);
    surface.stage(encode(knobs()), target);
    surface.discard();
    out.staged = counts(surface).map((count, index) => count - before[index]);
    // More shapes than a surface keeps pictures of, then more bytes.
    await draw('many', many(40, 10, 24, 1));
    await draw('many again', many(40, 10, 24, 1));
    await draw('many once more', many(40, 10, 24, 1));
    const most = surface.takeTextureStats();
    out.most = [most.shapePictures, textures.filter((texture) => texture.destroyed).length];
    await draw('large', many(16, 100, 1, 3, 10));
    await draw('large again', many(16, 100, 1, 3, 10));
    const heavy = surface.takeTextureStats();
    out.heavy = [heavy.shapePictures, heavy.shapePictureBytes];
    // A canvas of another size starts over.
    target = sized(404);
    await draw('resized', knobs());
    const resized = surface.takeTextureStats();
    out.resized = [
      resized.shapePictures,
      textures.filter((texture) => texture.destroyed !== 1).length,
    ];
    await draw('resized again', knobs());
    await draw('resized once more', knobs());
  } catch (error) {
    out.error = `${error.stage}: ${error.message}`;
  }
  try {
    if (surface) {
      await completion(surface);
      out.fault = surface.takeFault();
      surface.dispose();
    }
  } finally {
    canvas.remove();
    if (create) device.createTexture = create;
  }
  // Each picture was destroyed, and only once.
  out.left = [textures.length, textures.filter((texture) => texture.destroyed !== 1).length];
  return out;
}

/**
 * Pictures a surface keeps as textures. A frame draws a picture command by command the first
 * time, makes a texture of it when a later frame draws it again at the same size, and from then
 * on puts the texture in place. Every frame is also drawn by a surface that has kept nothing:
 * a picture that lies where its texture was made, or whole pixels from there, is the same
 * pixels within what rounding once more takes, and one that moves by a part of a pixel is put
 * at the nearest whole pixel until it rests.
 */
async function keptPictures(runtime, api, fonts) {
  // The textures, which only WebGPU names.
  const textures = [];
  const device = api === 'webgpu' ? globalThis.GPUDevice?.prototype : undefined;
  const create = device?.createTexture;
  if (create)
    device.createTexture = function (descriptor) {
      const texture = create.call(this, descriptor);
      if (descriptor.label === 'Urivf palettev picture') {
        const entry = { destroyed: 0, pixels: descriptor.size.width * descriptor.size.height };
        const destroy = texture.destroy;
        texture.destroy = function () {
          entry.destroyed++;
          return destroy.call(this);
        };
        textures.push(entry);
      }
      return texture;
    };
  const metrics = viewMetrics(200, 150);
  const sized = (width) => ({ width, height: 300, scale: 2, left: 0, right: width, bottom: 300 });
  const resources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  const { text, input, close } = textOf(resources, fonts);
  const layout = text.layout(input('Kept as it is', 80, { fontSize: 10 }));
  const source = text.source(layout.resource);
  // What the frames name, by the identity the surface knows it by.
  const ids = new Map([[layout.resource.id, { id: 90, generation: layout.resource.generation }]]);
  const encodeNamed = (frame) =>
    encodeFrame(frame, (resource) => ids.get(resource.id), { format: 'web', sksl: engine.sksl });
  const paragraph = (to) =>
    to.registerStoredParagraph(90, layout.resource.generation, source.resources, source.stored);
  const pictures = new Map();
  const define = (id, draw) => {
    ids.set('kept ' + id, { id, generation: 1 });
    pictures.set(id, encodeNamed(record(metrics, draw)));
  };
  const give = (to) => {
    paragraph(to);
    for (const [id, bytes] of pictures) to.registerPicture(id, 1, bytes);
  };
  // A card: translucent shapes over one another, a clip of curves, a stroke and a line of text.
  const card = (color) => (c) => {
    c.drawRRect(Rect.fromLTWH(0.5, 0.5, 79, 49), 9.5, fill(color));
    c.drawCircle(new Offset(16.25, 16.5), 9.75, fill(0x80ff4020));
    c.save();
    const curved = new Path();
    curved.moveTo(40, 6);
    curved.cubicTo(72, 6, 74, 8, 74, 22);
    curved.cubicTo(74, 36, 72, 38, 40, 38);
    curved.cubicTo(34, 38, 32, 36, 32, 22);
    curved.cubicTo(32, 8, 34, 6, 40, 6);
    curved.close();
    c.clipPath(curved);
    c.drawRect(Rect.fromLTWH(28, 2, 30, 40), fill(0xc02060ff));
    c.drawCircle(new Offset(66, 14), 12, fill(0xa0ffe040));
    c.restore();
    c.drawLine(new Offset(6, 44.25), new Offset(74, 40.75), new Paint({ color: 0xff204020 }));
    c.paragraph(layout.resource, 6, 30);
  };
  define(1, card(0xe0f4f0ff));
  // One shape, which a texture saves nothing for, and a mode that reads what is under it.
  define(2, (c) => c.drawRect(Rect.fromLTWH(0, 0, 30.5, 12.5), fill(0xff40a060)));
  define(3, (c) => {
    for (const x of [0, 12, 24])
      c.drawRect(
        Rect.fromLTWH(x, 0, 10, 10),
        new Paint({ color: 0xffc0ffc0, blendMode: 'multiply' }),
      );
  });
  const ground = (c) => {
    c.drawRect(Rect.fromLTWH(0, 0, 100, 150), fill(0xffd0e0ff));
    c.drawRect(Rect.fromLTWH(100, 0, 100, 75), fill(0xffffe0c0));
  };
  const put = (c, id, x, y, scale = 1) => {
    c.save();
    c.translate(x, y);
    if (scale !== 1) c.scale(scale);
    c.addCommands([{ op: 'drawPicture', resource: { id: 'kept ' + id, generation: 1 } }]);
    c.restore();
  };
  /** The card at (`x`, `y`), with the two pictures a surface never keeps unless `alone`. */
  const view = (x, y, { alone = false, scale = 1, draw = () => {} } = {}) =>
    record(
      metrics,
      (c) => {
        ground(c);
        put(c, 1, x, y, scale);
        if (!alone) {
          put(c, 2, 110, 100);
          put(c, 3, 110, 120);
        }
        draw(c);
      },
      [],
      0xffffffff,
    );
  const counts = (surface) => {
    const stats = surface.takeTextureStats();
    return [stats.keptPicturesDrawn, stats.keptPicturesMade, stats.keptPicturesShifted];
  };
  /** What a surface that has kept nothing draws. */
  const fresh = async (bytes, target) => {
    const canvas = canvasOf(target.width, 300);
    const surface = await runtime.open(canvas, api, owner);
    try {
      give(surface);
      surface.submit(bytes, target);
      const data = read(canvas);
      const [drawn, made] = counts(surface);
      await completion(surface);
      if (drawn || made) throw Error('a new surface drew from a texture');
      return data;
    } finally {
      surface.dispose();
      canvas.remove();
    }
  };
  const out = { steps: {}, unlike: {} };
  const canvas = canvasOf(400, 300);
  let surface;
  try {
    surface = await runtime.open(canvas, api, owner);
    give(surface);
    let target = sized(400);
    const draw = async (name, frame) => {
      const bytes = encodeNamed(frame);
      const before = counts(surface);
      surface.submit(bytes, target);
      const data = read(canvas);
      out.steps[name] = counts(surface).map((count, index) => count - before[index]);
      // The largest difference of a channel, and the pixels that differ by more than one level.
      const plain = await fresh(bytes, target);
      let [most, pixels] = [0, 0];
      for (let at = 0; at < data.length; at += 4) {
        let worst = 0;
        for (let channel = 0; channel < 4; channel++)
          worst = Math.max(worst, Math.abs(data[at + channel] - plain[at + channel]));
        most = Math.max(most, worst);
        if (worst > 1) pixels++;
      }
      out.unlike[name] = [most, pixels];
      return data;
    };
    const first = await draw('first', view(20, 10));
    await draw('second', view(20, 10));
    await draw('third', view(20, 10));
    // The card is there: its ground, the clipped blue, and the ground of the view beside it.
    const at = (x, y) => Array.from(first.subarray((y * 400 + x) * 4, (y * 400 + x) * 4 + 4));
    out.ink = [at(60, 100), at(120, 56), at(210, 60)];
    await draw('whole pixels away', view(23, 8));
    // Between two pixels the texture is put at the nearest, and made again where it rests.
    await draw('part of a pixel away', view(23.2, 8.3));
    await draw('at rest there', view(23.2, 8.3));
    await draw('at rest there again', view(23.2, 8.3));
    await draw('past the edge', view(-16.8, 120.3));
    await draw('twice', view(23.2, 8.3, { draw: (c) => put(c, 1, 103.2, 60.3) }));
    // Under a round clip and half as opaque: the texture is cut and faded where it is put.
    const under = (c) => {
      c.save();
      c.clipRRect(Rect.fromLTWH(96, 54, 60, 40), 14);
      c.saveLayer(null, new Paint({ color: 0x80000000 }));
      put(c, 1, 103.2, 60.3);
      c.restore();
      c.restore();
    };
    await draw('under a clip and a layer', view(23.2, 8.3, { draw: under }));
    // A clip of curves among the frame's own commands is a mask palettev works out on the CPU.
    // Moved by a part of a pixel it is put whole pixels from where the frame before put it,
    // and where it rests it lies exactly.
    const cut = (x) => (c) => {
      c.save();
      c.translate(x, 0);
      const curved = new Path();
      curved.moveTo(120, 82);
      curved.cubicTo(176, 82, 186, 86, 186, 110);
      curved.cubicTo(186, 134, 176, 138, 120, 138);
      curved.cubicTo(104, 138, 100, 134, 100, 110);
      curved.cubicTo(100, 86, 104, 82, 120, 82);
      curved.close();
      c.clipPath(curved);
      c.drawRect(Rect.fromLTWH(90, 70, 110, 80), fill(0xff3050a0));
      c.restore();
    };
    out.clips = {};
    for (const [name, x] of [
      ['a curved clip', 0],
      ['a curved clip again', 0],
      ['a curved clip whole pixels away', 3],
      ['a curved clip a part of a pixel away', 3.2],
      ['a curved clip at rest there', 3.2],
    ]) {
      const before = surface.takeTextureStats().clipsShifted;
      await draw(name, view(23.2, 8.3, { draw: cut(x) }));
      out.clips[name] = surface.takeTextureStats().clipsShifted - before;
    }
    // Another size is another texture, in place of the one before.
    await draw('larger', view(20, 10, { scale: 1.5 }));
    await draw('larger again', view(20, 10, { scale: 1.5 }));
    await draw('larger once more', view(20, 10, { scale: 1.5 }));
    const kept = surface.takeTextureStats();
    out.kept = [kept.keptPictures, kept.keptPictureBytes];
    out.textures = [
      textures.filter((texture) => !texture.destroyed).length,
      textures.reduce((sum, { destroyed, pixels }) => sum + (destroyed ? 0 : pixels * 5), 0),
    ];
    // A frame that is staged and dropped draws nothing and keeps nothing.
    const before = counts(surface);
    surface.stage(encodeNamed(view(40, 40)), target);
    surface.discard();
    out.staged = counts(surface).map((count, index) => count - before[index]);
    // A picture the view lets go of takes its texture along, and the one that follows it
    // under the same name is new to the surface.
    surface.releasePicture(1);
    out.released = [
      surface.takeTextureStats().keptPictures,
      textures.filter((texture) => !texture.destroyed).length,
    ];
    define(1, card(0xe0fff0d0));
    surface.registerPicture(1, 1, pictures.get(1));
    await draw('another picture', view(20, 10));
    await draw('another picture again', view(20, 10));
    await draw('another picture once more', view(20, 10));
    // Without the paragraph it draws, a picture is not drawn from its texture either: the
    // frame is refused as a surface that keeps nothing refuses it.
    surface.releaseParagraph(90);
    try {
      surface.submit(encodeNamed(view(20, 10)), target);
      out.refused = 'accepted';
    } catch (error) {
      out.refused = error.stage;
    }
    paragraph(surface);
    await draw('with its paragraph back', view(20, 10));
    // More pictures than the bytes a surface keeps for a target of this size: 2 400 000, of
    // which one picture takes at most half. These take 304 by 164 pixels each.
    for (let id = 10; id < 26; id++) {
      const hue = 0xff000000 + (id - 9) * 0x0f0a05;
      define(id, (c) => {
        c.drawRRect(Rect.fromLTWH(0, 0, 150, 80), 12, fill(0xffe8e8e8));
        c.drawCircle(new Offset(40, 40), 30, fill(hue));
        c.drawRect(Rect.fromLTWH(80, 20, 60, 40), fill(0x80ffffff - hue + 0xff000000));
      });
      surface.registerPicture(id, 1, pictures.get(id));
    }
    const range = (from, to) => (c) => {
      for (let id = from; id < to; id++) put(c, id, (id - from) * 3, (id - from) * 4);
    };
    await draw('many', view(20, 10, { alone: true, draw: range(10, 26) }));
    await draw('many again', view(20, 10, { alone: true, draw: range(10, 26) }));
    await draw('many once more', view(20, 10, { alone: true, draw: range(10, 26) }));
    // A frame makes four textures, so the tenth comes with the fourth frame.
    await draw('many yet again', view(20, 10, { alone: true, draw: range(10, 26) }));
    await draw('many at last', view(20, 10, { alone: true, draw: range(10, 26) }));
    const most = surface.takeTextureStats();
    out.most = [most.keptPictures, most.keptPictureBytes];
    // A frame that draws few of them lets those drawn longest ago make room.
    await draw('few', view(20, 10, { alone: true, draw: range(10, 12) }));
    const few = surface.takeTextureStats();
    out.few = [few.keptPictures, few.keptPictureBytes];
    // One that is wider than twice the target is drawn command by command.
    define(30, (c) => {
      c.drawRect(Rect.fromLTWH(0, 0, 420, 20), fill(0xff203040));
      c.drawCircle(new Offset(30, 10), 8, fill(0xffffffff));
      c.drawCircle(new Offset(60, 10), 8, fill(0xffffffff));
    });
    surface.registerPicture(30, 1, pictures.get(30));
    const wide = (c) => put(c, 30, -200, 120);
    await draw('wide', view(20, 10, { alone: true, draw: wide }));
    await draw('wide again', view(20, 10, { alone: true, draw: wide }));
    // A canvas of another size starts over.
    target = sized(404);
    await draw('resized', view(20, 10));
    const resized = surface.takeTextureStats();
    out.resized = [resized.keptPictures, textures.filter((texture) => !texture.destroyed).length];
    await draw('resized again', view(20, 10));
    await draw('resized once more', view(20, 10));
    out.last = surface.takeTextureStats().framePictures;
  } catch (error) {
    out.error = `${error.stage}: ${error.message}`;
  }
  try {
    if (surface) {
      await completion(surface);
      out.fault = surface.takeFault();
      surface.dispose();
    }
  } finally {
    canvas.remove();
    close();
    resources.dispose();
    if (create) device.createTexture = create;
  }
  // Each texture was destroyed, and only once.
  out.left = [textures.length, textures.filter((texture) => texture.destroyed !== 1).length];
  return out;
}

// Squares of the page behind the canvases of `composite`, 20 pixels a side.
const checker = { light: [255, 255, 255], dark: [64, 64, 64], square: 20 };
const cell = { width: 160, height: 100 };
const behind = (x, y) =>
  (Math.floor(x / checker.square) + Math.floor(y / checker.square)) % 2
    ? checker.dark
    : checker.light;
/** What the page shows where premultiplied `color` (RGBA bytes, straight alpha) lies on `under`. */
const over = ([red, green, blue, alpha], under) =>
  [red, green, blue].map((value, index) =>
    Math.round((value * alpha) / 255 + (under[index] * (255 - alpha)) / 255),
  );

/**
 * Canvases left on a checkered page for the driver's screenshot: what the browser composites
 * of a frame's alpha, beside what the canvas itself holds. `column` places the API's cells.
 *
 * - `direct`: a frame drawn straight to the canvas: nothing, half a blue and an opaque green.
 * - `layers`: the same frame through textures of the plan, which a backdrop filter over the
 *   whole canvas needs. The filter swaps red and green.
 * - `resized`: a small opaque frame, then a larger backing the next frame covers in part: the
 *   margin holds nothing of the first.
 * - `foreground`: a platform view between the display's canvas and the canvas of its
 *   foreground, which draws its part of the frame and nothing elsewhere.
 */
async function composite(runtime, api, row, stage) {
  const samples = [];
  const offscreen = {};
  const scaled = { width: cell.width, height: cell.height, scale: 2 };
  const whole = { ...scaled, left: 0, right: cell.width, bottom: cell.height };
  const metrics = viewMetrics(cell.width / 2, cell.height / 2);
  let column = 0;
  const place = (name) => {
    const origin = { x: column++ * cell.width, y: row * cell.height };
    const box = document.createElement('div');
    box.style.cssText =
      `position:absolute;left:${origin.x}px;top:${origin.y}px;width:${cell.width}px;` +
      `height:${cell.height}px;overflow:hidden;background:repeating-conic-gradient(` +
      `rgb(${checker.dark}) 0 25%,rgb(${checker.light}) 0 50%) 0 0/${checker.square * 2}px ` +
      `${checker.square * 2}px`;
    stage.append(box);
    const layer = () => {
      const canvas = document.createElement('canvas');
      canvas.width = cell.width;
      canvas.height = cell.height;
      canvas.style.cssText = `position:absolute;left:0;top:0;width:${cell.width}px;height:${cell.height}px`;
      box.append(canvas);
      return canvas;
    };
    /** `color` is what lies on the page there, as RGBA bytes with straight alpha. */
    const expect = (x, y, color, under = behind(x, y)) =>
      samples.push({
        case: `${api} ${name}`,
        x: origin.x + x,
        y: origin.y + y,
        expected: over(color, under),
      });
    return { box, layer, expect };
  };
  const nothing = [0, 0, 0, 0],
    halfBlue = [0, 0, 255, 128],
    green = [0, 255, 0, 255];
  // Each color over a light square and a dark one.
  const shapes = (c) => {
    c.drawRect(Rect.fromLTWH(0, 0, 40, 10), fill(0x800000ff));
    c.drawRect(Rect.fromLTWH(0, 10, 40, 10), fill(0xff00ff00));
  };
  const points = (opaque, blue = halfBlue) => [
    [10, 10, blue],
    [30, 10, blue],
    [10, 30, opaque],
    [30, 30, opaque],
    [10, 50, nothing],
    [30, 50, nothing],
    [130, 10, nothing],
    [150, 10, nothing],
  ];

  {
    const { layer, expect } = place('direct');
    const canvas = layer();
    const surface = await runtime.open(canvas, api, owner);
    surface.submit(encode(record(metrics, shapes)), whole);
    offscreen.direct = compare(read(canvas), cell.width, points(green));
    for (const [x, y, color] of points(green)) expect(x, y, color);
  }
  {
    const { layer, expect } = place('layers');
    const canvas = layer();
    const surface = await runtime.open(canvas, api, owner);
    const programs = programTable(surface);
    const frame = record(metrics, (c) => {
      shapes(c);
      c.saveBackdropFilter(new Paint({ imageFilter: ColorFilter.matrix(swapRedGreen) }));
      c.restore();
    });
    const result = surface.submit(
      encodeFrame(frame, resolve, { format: 'web', sksl: engine.sksl, programs }),
      whole,
    );
    const red = [255, 0, 0, 255];
    // Skia lays the filtered backdrop over the backdrop itself, as with Ganesh.
    const expected = points(red, engine === palettev ? halfBlue : [0, 0, 255, 192]);
    offscreen.layers = compare(read(canvas), cell.width, expected);
    offscreen.layerPasses = result.passes;
    for (const [x, y, color] of expected) expect(x, y, color);
  }
  {
    const { layer, expect } = place('resized');
    const canvas = layer();
    const surface = await runtime.open(canvas, api, owner);
    surface.submit(encode(record(viewMetrics(50, 30), () => {}, [], 0xffff0000)), {
      width: 100,
      height: 60,
      scale: 2,
      left: 0,
      right: 100,
      bottom: 60,
    });
    const frame = record(
      viewMetrics(60, 40),
      (c) => c.drawRect(Rect.fromLTWH(0, 0, 10, 10), fill(0xff0000ff)),
      [],
      0x80ff0000,
    );
    surface.submit(encode(frame), { ...scaled, left: 10, right: 130, bottom: 80 });
    const halfRed = [255, 0, 0, 128];
    const expected = [
      [5, 50, nothing],
      [135, 10, nothing],
      [150, 50, nothing],
      [50, 90, nothing],
      [30, 90, nothing],
      [20, 10, [0, 0, 255, 255]],
      [50, 50, halfRed],
      [70, 50, halfRed],
    ];
    offscreen.resized = compare(read(canvas), cell.width, expected);
    offscreen.resizedBacking = [canvas.width, canvas.height];
    for (const [x, y, color] of expected) expect(x, y, color);
  }
  {
    const { box, layer, expect } = place('foreground');
    const main = layer();
    const magenta = [255, 0, 255];
    const view = document.createElement('div');
    view.style.cssText = `position:absolute;left:40px;top:0;width:80px;height:80px;background:rgb(${magenta})`;
    box.append(view);
    const foreground = layer();
    const display = new EngineDisplay(
      engine,
      {
        kindOf() {
          throw new Error('no resources');
        },
        pictures: {},
        images: { setCaptureTarget() {} },
        paragraphs: {
          source() {
            throw new Error('no paragraphs');
          },
        },
        setRetirementListener() {},
      },
      owner,
      api,
      async () => runtime,
      {},
      {
        failure: (stage, error) => (offscreen.failure ??= `${stage}: ${error?.message ?? error}`),
        frame() {},
        refused() {},
        resources() {},
        textures() {},
        pipelines() {},
        recovered() {},
        lost: (reason) => (offscreen.failure ??= 'lost: ' + reason),
      },
    );
    await display.open(main);
    display.updateMetrics(metrics);
    const rect = (x, y, width, height, color) => ({
      op: 'rect',
      rect: { x, y, width, height },
      color,
    });
    const commands = [rect(0, 0, 20, 50, 0xffffff00), rect(30, 10, 20, 20, 0x80000000)];
    const part = (start) => ({ start, end: start + 1, prefix: [], restoreCount: 0 });
    const lease = { transfer() {}, returnBy() {} };
    let status;
    // The foreground's surface opens on first use; the frame waits for it.
    for (let attempt = 0; attempt < 120 && status !== 'accepted'; attempt++) {
      display.pollCompletedFrames();
      ({ status } = display.submit(
        freezeFrame({ owner, sequence: ++sequence, metrics }, commands),
        lease,
        undefined,
        { background: part(0), layers: [{ canvas: foreground, range: part(1) }] },
      ));
      if (status !== 'accepted') await new Promise(requestAnimationFrame);
    }
    offscreen.foregroundStatus = status;
    const yellow = [255, 255, 0, 255],
      halfBlack = [0, 0, 0, 128];
    offscreen.foreground = [
      ...compare(read(main), cell.width, [
        [10, 10, yellow],
        [70, 30, nothing],
        [130, 10, nothing],
      ]),
      ...compare(read(foreground), cell.width, [
        [10, 10, nothing],
        [50, 10, nothing],
        [70, 30, halfBlack],
      ]),
    ];
    expect(10, 10, yellow);
    // The view shows where its foreground holds nothing, and through half a black.
    expect(50, 10, nothing, magenta);
    expect(70, 30, halfBlack, magenta);
    for (const [x, y] of [
      [130, 10],
      [150, 10],
      [50, 90],
      [70, 90],
    ])
      expect(x, y, nothing);
  }
  return { samples, offscreen };
}

/** Ends a run of some steps alone before what needs them all. */
class PartialRun extends Error {}

const results = {};
try {
  const root = new URL(folder, location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await load(root, manifest);
  results.codecs = await codecs(runtime);
  const probe = await (await fetch('/effects/probe.json')).json();
  const quadrants = await (await fetch('/effects/quadrants.json')).json();
  if (engine === palettev) white = await (await fetch('/effects/white.json')).json();
  const fonts = await loadFonts();
  // A picture of a blurred shape is palettev's own; Skia blurs shapes itself.
  const steps = {
    solid: (api) => solidShapes(runtime, api),
    readBack: (api) => readBack(runtime, api),
    drawnNow: (api) => drawnNow(runtime, api, fonts),
    ...(engine === palettev ? { undrawn: (api) => undrawn(runtime, api) } : {}),
    effects: (api) => effects(runtime, api, probe, quadrants),
    bars: (api) => bars(runtime, api),
    ...(engine === palettev ? { shadows: (api) => shadows(runtime, api) } : {}),
    ...(engine === palettev ? { pictures: (api) => keptPictures(runtime, api, fonts) } : {}),
    filters: (api) => filterPixels(runtime, api, probe, quadrants),
    captures: (api) => captures(runtime, api, fonts, probe),
    pixels: (api) => pixels(runtime, api),
    partial: (api) => partial(runtime, api),
    layerTextures: (api) => layerTextures(runtime, api),
    refusals: (api) => refusals(runtime, api, probe),
    textures: (api) => textures(runtime, api, fonts),
    glyphs: (api) => glyphs(runtime, api, fonts),
    atlas: (api) => atlas(runtime, api, fonts),
    lifetime: (api) => lifetime(runtime, api, fonts),
  };
  // A run of some steps alone, while a renderer is brought up: the driver then prints what
  // they gave and compares nothing.
  const only = new URLSearchParams(location.search).get('steps')?.split(',');
  for (const name of only ?? [])
    if (!(name in steps)) throw new Error(`no step ${name}: ${Object.keys(steps).join(', ')}`);
  for (const api of apis) {
    const result = (results[api] = {});
    for (const [name, step] of Object.entries(steps)) {
      if (only && !only.includes(name)) continue;
      window.engineStep = `${api} ${name}`;
      const value = await step(api);
      if (name === 'refusals') Object.assign(result, value);
      else result[name] = value;
    }
  }
  if (only) throw new PartialRun();
  if (apis.length > 1) {
    const [a, b] = apis.map((api) => results[api].solid.data);
    results.maxDifference = a.reduce(
      (max, value, index) => Math.max(max, Math.abs(value - b[index])),
      0,
    );
  }
  for (const api of apis) for (const name of ['solid', 'pixels']) delete results[api][name].data;
  // Last, and never disposed: the driver takes its screenshot of these canvases.
  document.body.style.margin = '0';
  const stage = document.createElement('div');
  stage.style.cssText =
    `position:fixed;left:0;top:0;width:${cell.width * 4}px;height:${cell.height * 2}px;` +
    'z-index:10;background:#808080';
  document.body.append(stage);
  for (const [row, api] of apis.entries())
    results[api].composite = await composite(runtime, api, row, stage);
  results.stage = { width: cell.width * 4, height: cell.height * 2 };
} catch (error) {
  if (error instanceof PartialRun) results.partial = true;
  else results.error = `${window.engineStep}: ${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.engineResults = results;
