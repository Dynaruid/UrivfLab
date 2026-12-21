// SPDX-License-Identifier: BSD-3-Clause
// Page half of vello-surfaces.browser.mjs. Publishes its findings on `window.velloResults`.
import { builtinEffectPrograms } from '@urivf/core/internal/ui/builtin-effects';
import { Canvas } from '@urivf/core/ui/canvas';
import { ColorFilter } from '@urivf/core/ui/color-filter';
import { freezeFrame } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { MaskFilter } from '@urivf/core/ui/mask-filter';
import { Paint } from '@urivf/core/ui/paint';
import { Rect } from '@urivf/core/ui/rect';
import { Path } from '@urivf/core/ui/path';
import { ImageShader, RuntimeShader } from '@urivf/core/ui/shader';
import { loadVello } from '@urivf/vello-web/loader';
import { VelloDisplay } from '/Urivf/sdk/dist/backends/browser/vello/display.js';
import { openBrowserImage } from '/Urivf/sdk/dist/backends/browser/vello/image-decoders.js';
import { VelloViewResources } from '/Urivf/sdk/dist/backends/browser/vello/resources.js';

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
  const unsupported = {};
  try {
    // A shader without WGSL must still fail before submission.
    const unsupportedPaint = new Paint({
      shader: new RuntimeShader('half4 main(float2 p) { return half4(1); }', []),
    });
    surface.submit(
      encode(
        record(viewMetrics(20, 20), (c) => c.drawRect(Rect.fromLTWH(0, 0, 5, 5), unsupportedPaint)),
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

/** An image texture and a paragraph raster, drawn through the GPU's own textures. */
async function textures(runtime, api) {
  const canvas = canvasOf(80, 40);
  const surface = await runtime.open(canvas, api);
  const target = { width: 80, height: 40, scale: 2, left: 0, right: 80, bottom: 40 };
  const red = [255, 0, 0, 255],
    green = [0, 255, 0, 255],
    blue = [0, 0, 255, 255],
    white = [255, 255, 255, 255];
  surface.registerImage(1, 1, 4, 4, quadrants(2, [red, green, blue, white]));
  const image = { id: 'image', generation: 1 };
  const paragraph = { id: 'paragraph', generation: 1 };
  const frame = freezeFrame({ owner, sequence: ++sequence, metrics: viewMetrics(40, 20) }, [
    { op: 'clear', color: 0xff000000 },
    { op: 'image', resource: image, rect: { x: 0, y: 0, width: 20, height: 20 } },
    { op: 'paragraph', resource: paragraph, x: 24, y: 4 },
  ]);
  const bytes = encodeFrame(
    frame,
    (resource) => ({ id: resource.id === image.id ? 1 : 2, generation: 1 }),
    { format: 'web' },
  );
  const result = {};
  try {
    surface.submit(bytes, target);
    result.first = 'accepted';
  } catch (error) {
    result.first = error.stage;
    result.needs = error.rasters;
  }
  // A 6x5-unit paragraph at raster scale 2, its local origin 1 unit inside the raster.
  surface.registerParagraph(2, {
    generation: 1,
    scale: 2,
    phase: 0,
    left: -1,
    top: -1,
    width: 14,
    height: 12,
    tile: 8,
    // The four cells of its 8-unit grid: green on the left, yellow on the right.
    tiles: [
      { x: 0, y: 0, width: 8, height: 8 },
      { x: 8, y: 0, width: 6, height: 8 },
      { x: 0, y: 8, width: 8, height: 4 },
      { x: 8, y: 8, width: 6, height: 4 },
    ],
    pixels: new Uint8Array([
      ...solid(8, 8, green),
      ...solid(6, 8, [255, 255, 0, 255]),
      ...solid(8, 4, green),
      ...solid(6, 4, [255, 255, 0, 255]),
    ]),
  });
  result.drawn = surface.submit(bytes, target);
  const data = read(canvas);
  result.stats = surface.takeTextureStats();
  // The same frame again draws from the kept textures without asking.
  surface.submit(bytes, target);
  result.again = surface.takeTextureStats().uploadedRasterBytes;
  await completion(surface);
  surface.dispose();
  canvas.remove();
  result.mismatches = compare(data, 80, [
    [10, 10, red],
    [30, 10, green],
    [10, 30, blue],
    [30, 30, white],
    // Raster pixels are device pixels: the paragraph's origin (24, 4) less one unit lands at
    // (46, 6); the green tile covers x 46..54, the yellow one 54..60, rows 6..18.
    [47, 7, green],
    [53, 12, green],
    [54, 12, [255, 255, 0, 255]],
    [59, 17, [255, 255, 0, 255]],
    [61, 12, [0, 0, 0, 255]],
    [50, 19, [0, 0, 0, 255]],
    [45, 12, [0, 0, 0, 255]],
  ]);
  return result;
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
  const browser = new VelloViewResources(owner, () => runtime.openResources());
  const module = new VelloViewResources(owner, () => runtime.openResources(), {
    browserDecoders: false,
  });
  const store = runtime.openResources();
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
 * A capture through `VelloDisplay`: drawn by the surface that first shows it, kept as a
 * texture, read back only when its bytes are asked for, and drawn again on the surface of a
 * platform-view foreground.
 */
async function captures(runtime, api) {
  const result = { failures: [], uploads: [], rasters: [] };
  const { held, registry, captureOf } = captureOwners();
  const resources = new VelloViewResources(owner, () => runtime.openResources());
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
  const paragraph = { id: 'paragraph', generation: 1 };
  const display = new VelloDisplay(
    {
      kindOf: (resource) =>
        resources.has(resource) ? 'image' : resource.id === 'paragraph' ? 'paragraph' : 'picture',
      pictures: { frame: () => nested },
      images: {
        source: (resource) => resources.source(resource),
        setCaptureTarget: (target) => resources.setCaptureTarget(target),
      },
      paragraphs: {
        // A 6x5-unit paragraph, green all over, at the scale the surface asks for.
        raster(resource, scale, tile) {
          result.rasters.push(scale);
          const width = 6 * scale,
            height = 5 * scale;
          return {
            left: 0,
            top: 0,
            width,
            height,
            tile,
            tiles: [{ x: 0, y: 0, width, height }],
            pixels: solid(width, height, green),
          };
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
  result.deferred = { ...held, images: resources.stats.images, rasters: result.rasters.length };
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
    c.drawRect(
      Rect.fromLTWH(0, 0, 4, 4),
      new Paint({
        shader: new RuntimeShader('half4 main(float2 p) { return half4(1); }', []),
      }),
    ),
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

  // A resized view draws the same texture into its new backing.
  metrics = viewMetrics(100, 60);
  display.updateMetrics(metrics);
  result.resizedStatus = await submit(drawing(image));
  result.resized = [canvas.width, canvas.height, ...compare(read(canvas), 200, shown(10, 5))];
  result.rastersAtScale = [...result.rasters];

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
  for (const each of [image, later, stored]) {
    each.retire();
    each.retire();
  }
  result.held = { ...held, ...resources.stats };
  resources.dispose();
  canvas.remove();
  foreground.remove();
  return result;
}

/** Frames through `VelloDisplay`, with a loss part way and closing while frames are pending. */
async function lifetime(runtime, api) {
  const canvas = canvasOf(200, 100);
  // A capture drawn by every frame, whose recording draws an image the view's store holds:
  // the surface that follows the loss takes the pixels from the store and draws the
  // recording again.
  const { held, registry, captureOf } = captureOwners();
  const resources = new VelloViewResources(owner, () => runtime.openResources());
  resources.bind(registry);
  const magenta = [255, 0, 255, 255];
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
  const display = new VelloDisplay(
    {
      kindOf: (resource) => (resources.has(resource) ? 'image' : 'picture'),
      pictures: { frame: () => picture },
      images: {
        source: (resource) => resources.source(resource),
        setCaptureTarget: (target) => resources.setCaptureTarget(target),
      },
      paragraphs: {
        raster() {
          throw new Error('no paragraphs');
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
        ],
        color,
      ),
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
    if (frame === 100)
      void first(capture.readBytes('rawRgba')).then((read) => (counts.read = read));
    if (frame === 120) {
      // A read the GPU has not answered when the device goes must still settle.
      void first(capture.readBytes('rawRgba')).then((read) => (counts.readAtLoss = read));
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
          counts.lastColor = compare(read(canvas), canvas.width, [
            [10, 10, [0, 255, 0, 255]],
            [130, 70, magenta],
          ]).length
            ? 'wrong'
            : 'ok';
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
  resources.dispose();
  canvas.remove();
  return { ...counts, outstanding: outstanding.size, generation: display.surfaceGeneration };
}

// Exercise the effect path with no GLSL and no SkSL.
function wgslOnly({ webgl2, ...asset }) {
  return { ...asset, bindings: webgl2.bindings };
}

async function filterPixels(runtime, api, probe, quadrants) {
  const canvas = canvasOf(7, 7);
  const surface = await runtime.open(canvas, api);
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
      { format: 'web', programs },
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
      [
        [1, 1, red],
        [2, 2, clear],
        [3, 3, blue],
        [4, 4, clear],
        [5, 5, red],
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
    for (const filter of [
      ColorFilter.mode(0xff00ff00, 'src'),
      ImageFilter.shader(
        {
          source: 'uniform shader child; half4 main(float2 p) { return child.eval(p); }',
          uniforms: [],
        },
        { bounds },
      ),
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
          { format: 'web', programs },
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
  const surface = await runtime.open(canvas, api);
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
        encodeFrame(frame, resolve, { format: 'web', programs }),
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
  const points = (opaque) => [
    [10, 10, halfBlue],
    [30, 10, halfBlue],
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
    const surface = await runtime.open(canvas, api);
    surface.submit(encode(record(metrics, shapes)), whole);
    offscreen.direct = compare(read(canvas), cell.width, points(green));
    for (const [x, y, color] of points(green)) expect(x, y, color);
  }
  {
    const { layer, expect } = place('layers');
    const canvas = layer();
    const surface = await runtime.open(canvas, api);
    const programs = programTable(surface);
    const frame = record(metrics, (c) => {
      shapes(c);
      c.saveBackdropFilter(new Paint({ imageFilter: ColorFilter.matrix(swapRedGreen) }));
      c.restore();
    });
    const result = surface.submit(encodeFrame(frame, resolve, { format: 'web', programs }), whole);
    const red = [255, 0, 0, 255];
    offscreen.layers = compare(read(canvas), cell.width, points(red));
    offscreen.layerPasses = result.passes;
    for (const [x, y, color] of points(red)) expect(x, y, color);
  }
  {
    const { layer, expect } = place('resized');
    const canvas = layer();
    const surface = await runtime.open(canvas, api);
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
    const display = new VelloDisplay(
      {
        kindOf() {
          throw new Error('no resources');
        },
        pictures: {},
        images: { setCaptureTarget() {} },
        paragraphs: {},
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

const results = {};
try {
  const root = new URL('/Urivf/engine/vello-web/dist/runtime/', location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await loadVello(root, manifest);
  results.codecs = await codecs(runtime);
  const probe = await (await fetch('/Urivf/tests/effects/probe/effect.json')).json();
  const quadrants = await (await fetch('/Urivf/tests/effects/quadrants/effect.json')).json();
  for (const api of ['webgpu', 'webgl2']) {
    const result = (results[api] = {});
    result.effects = await effects(runtime, api, probe, quadrants);
    result.filters = await filterPixels(runtime, api, probe, quadrants);
    result.pixels = await pixels(runtime, api);
    result.partial = await partial(runtime, api);
    Object.assign(result, await refusals(runtime, api));
    result.textures = await textures(runtime, api);
    result.captures = await captures(runtime, api);
    result.lifetime = await lifetime(runtime, api);
  }
  const [a, b] = [results.webgpu.pixels.data, results.webgl2.pixels.data];
  results.maxDifference = a.reduce(
    (max, value, index) => Math.max(max, Math.abs(value - b[index])),
    0,
  );
  for (const api of ['webgpu', 'webgl2']) delete results[api].pixels.data;
  // Last, and never disposed: the driver takes its screenshot of these canvases.
  document.body.style.margin = '0';
  const stage = document.createElement('div');
  stage.style.cssText =
    `position:fixed;left:0;top:0;width:${cell.width * 4}px;height:${cell.height * 2}px;` +
    'z-index:10;background:#808080';
  document.body.append(stage);
  for (const [row, api] of ['webgpu', 'webgl2'].entries())
    results[api].composite = await composite(runtime, api, row, stage);
  results.stage = { width: cell.width * 4, height: cell.height * 2 };
} catch (error) {
  results.error = `${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.velloResults = results;
