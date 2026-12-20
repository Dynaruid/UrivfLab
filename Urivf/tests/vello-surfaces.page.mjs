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
import { RuntimeShader } from '@urivf/core/ui/shader';
import { loadVello } from '@urivf/vello-web/loader';
import { VelloDisplay } from '/Urivf/sdk/dist/backends/browser/vello/display.js';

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
  surface.dispose();
  canvas.remove();
  return {
    error: error && `${error.stage}: ${error.message}`,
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
    // Vello cannot clear what lies outside the drawn shape.
    const clear = new Paint({ color: 0xff000000, blendMode: 'clear' });
    surface.submit(
      encode(record(viewMetrics(20, 20), (c) => c.drawRect(Rect.fromLTWH(0, 0, 5, 5), clear))),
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

/** Frames through `VelloDisplay`, with a loss part way and closing while frames are pending. */
async function lifetime(runtime, api) {
  const canvas = canvasOf(200, 100);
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
      kindOf: () => 'picture',
      pictures: { frame: () => picture },
      images: {
        pixels() {
          throw new Error('no images');
        },
      },
      paragraphs: {
        raster() {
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
    if (event.kind === 'submitted') counts.submitted++;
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
      record(metrics, () => {}, [{ op: 'drawPicture', resource: pictureResource }], color),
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
    if (frame === 120) {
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
          counts.lastColor = compare(read(canvas), canvas.width, [[10, 10, [0, 255, 0, 255]]])
            .length
            ? 'wrong'
            : 'ok';
      }
    }
    await new Promise(requestAnimationFrame);
  }
  // Close with a frame the GPU has not finished.
  submit(0xff0000ff);
  counts.pendingAtClose = counts.submitted - counts.retired;
  display.dispose();
  canvas.remove();
  return { ...counts, outstanding: outstanding.size, generation: display.surfaceGeneration };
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
        parameters: new Uint8Array(new Float32Array([1, 0, 0, 0]).buffer),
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
  // The SkSL is never read here: the surface runs the counterpart.
  const shaderPaint = (color) =>
    new Paint({
      color,
      shader: new RuntimeShader('half4 main(float2 p) { return half4(1); }', [30, 20], quadrants),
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

const results = {};
try {
  const root = new URL('/Urivf/engine/vello-web/dist/runtime/', location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await loadVello(root, manifest);
  const probe = await (await fetch('/Urivf/tests/effects/probe/effect.json')).json();
  const quadrants = await (await fetch('/Urivf/tests/effects/quadrants/effect.json')).json();
  for (const api of ['webgpu', 'webgl2']) {
    const result = (results[api] = {});
    result.effects = await effects(runtime, api, probe, quadrants);
    result.pixels = await pixels(runtime, api);
    result.partial = await partial(runtime, api);
    Object.assign(result, await refusals(runtime, api));
    result.textures = await textures(runtime, api);
    result.lifetime = await lifetime(runtime, api);
  }
  const [a, b] = [results.webgpu.pixels.data, results.webgl2.pixels.data];
  results.maxDifference = a.reduce(
    (max, value, index) => Math.max(max, Math.abs(value - b[index])),
    0,
  );
  for (const api of ['webgpu', 'webgl2']) delete results[api].pixels.data;
} catch (error) {
  results.error = `${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.velloResults = results;
