// SPDX-License-Identifier: BSD-3-Clause
// Page half of graphite-effects.browser.mjs. Publishes its findings on `window.effectResults`.
//
// One effect is written twice, in SkSL and in WGSL: a filter that puts red and blue through a
// matrix and scales green, and a paint of four quadrants. A Graphite surface draws one scene
// with each writing and with both in one frame, upright and then turned, clipped and inside
// layers, and the page compares the canvases with each other and with the colors the scene
// must show. Then it sends frames the surface must refuse and looks at the canvas again, and
// runs a program whose WGSL only the device finds wrong.
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { Canvas } from '@urivf/core/ui/canvas';
import { freezeFrame } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import { Rect } from '@urivf/core/ui/rect';
import { RRect } from '@urivf/core/ui/rrect';
import { RuntimeShader } from '@urivf/core/ui/shader';
import { loadGraphite } from '@urivf/graphite-web/loader';
import { EngineViewResources } from '/Urivf/sdk/dist/backends/browser/engine/resources.js';
import { EngineTextService } from '/Urivf/sdk/dist/backends/browser/engine/text.js';
import { graphite } from '/Urivf/sdk/dist/backends/browser/graphite/backend.js';

const width = 96,
  height = 64,
  scale = 2;
const owner = Object.freeze({ id: 'graphite-effects', generation: 1 });
const metrics = Object.freeze({
  logicalWidth: width,
  logicalHeight: height,
  physicalWidth: width * scale,
  physicalHeight: height * scale,
  scale,
  viewportGeneration: 1,
  rendererGeneration: 1,
  nativeContextGeneration: null,
  nativeSurfaceGeneration: null,
});
const ground = 0xff202020,
  grey = 0xff404040,
  red = 0xffff0000,
  green = 0xff00ff00,
  blue = 0xff0000ff,
  yellow = 0xffffff00,
  white = 0xffffffff;
const fill = (color) => new Paint({ color });
const box = (x, y, w, h) => Rect.fromLTWH(x, y, w, h);

// ---- The effect in both writings.

const sksl = {
  // What `effects/probe.wgsl` does, for a filter of floats.
  probe: `uniform shader child;
uniform float2x2 channels;
uniform float gain;
half4 main(float2 p) {
  half4 texel = child.eval(p);
  float2 redBlue = channels * float2(texel.r, texel.b);
  return half4(redBlue.x, texel.g * gain, redBlue.y, texel.a);
}`,
  // What `effects/quadrants.wgsl` does.
  quadrants: `uniform float2 split;
half4 main(float2 p) {
  float right = p.x >= split.x ? 1.0 : 0.0;
  float below = p.y >= split.y ? 1.0 : 0.0;
  return half4(1.0 - below, right, below, 1.0);
}`,
};
/** An effect of WGSL and its bindings alone: no SkSL and no GLSL. */
const wgslOnly = ({ webgl2, ...asset }) => ({ ...asset, bindings: webgl2.bindings });
/** Red and blue trade places. */
const swap = [0, 1, 1, 0, 1];
/** Green is halved. */
const half = [1, 0, 0, 1, 0.5];
/** The floats of the filter as the std140 block of its program: two columns, then the gain. */
const std140 = ([a, b, c, d, gain]) =>
  new Uint8Array(new Float32Array([a, b, 0, 0, c, d, 0, 0, gain, 0, 0, 0]).buffer);

function writings(probe, quadrants) {
  return {
    /** The filter as `flavor` writes it: SkSL, WGSL with floats, or WGSL with parameter bytes. */
    filter(flavor, uniforms, bounds) {
      if (flavor === 'sksl')
        return ImageFilter.shader({ source: sksl.probe, uniforms }, { bounds });
      if (flavor === 'wgsl')
        return ImageFilter.shader({ effect: wgslOnly(probe), uniforms }, { bounds });
      return ImageFilter.webGL2Backdrop(wgslOnly(probe), {
        bounds,
        parameters: std140(uniforms),
      });
    },
    shader: (flavor, split) =>
      flavor === 'sksl'
        ? new RuntimeShader(sksl.quadrants, split)
        : new RuntimeShader(wgslOnly(quadrants), split),
  };
}

// ---- The scenes.

/**
 * A layer whose red and blue trade places, the same of a part of what lies under a square, and
 * the quadrants. `places` are points of the scene and the colors they must show.
 */
const upright = {
  draw: (c, { filter, shader }, f) => {
    c.saveLayer(null, new Paint({ imageFilter: filter(f.layer, swap, box(4, 4, 40, 24)) }));
    c.drawRect(box(4, 4, 20, 24), fill(red));
    c.drawRect(box(24, 4, 20, 24), fill(green));
    c.restore();
    c.drawRect(box(52, 4, 40, 12), fill(yellow));
    c.drawRect(box(52, 16, 40, 12), fill(blue));
    c.saveBackdropFilter(new Paint({ imageFilter: filter(f.backdrop, swap, box(60, 4, 24, 24)) }));
    c.drawRect(box(62, 6, 4, 4), fill(white));
    c.restore();
    c.drawRect(box(4, 34, 40, 24), new Paint({ shader: shader(f.shader, [24, 46]) }));
  },
  places: [
    ['layer, red', 10, 10, [0, 0, 255]],
    ['layer, green', 34, 10, [0, 255, 0]],
    ['beside the backdrop, yellow', 56, 8, [255, 255, 0]],
    ['backdrop, yellow', 74, 8, [0, 255, 255]],
    ['backdrop, blue', 74, 22, [255, 0, 0]],
    ['child of the backdrop', 64, 8, [255, 255, 255]],
    ['beside the backdrop, blue', 88, 22, [0, 0, 255]],
    ['quadrant above left', 10, 40, [255, 0, 0]],
    ['quadrant above right', 34, 40, [255, 255, 0]],
    ['quadrant below left', 10, 52, [0, 0, 255]],
    ['quadrant below right', 34, 52, [0, 255, 255]],
    ['ground', 50, 50, [32, 32, 32]],
  ],
  edges: {
    'layer, red to green': [[20, 10], [28, 10], 1],
    'backdrop, left': [[56, 8], [64, 8], 0],
    'quadrants, left to right': [[18, 40], [30, 40], 1],
    'quadrants, above to below': [[10, 40], [10, 52], 0],
  },
  at: (x, y) => [x, y],
};

const angle = 0.35;
/**
 * Turned and clipped to a rounded rectangle: a layer whose red and blue trade places, and in
 * it a layer whose green is halved, the quadrants, and a strip whose green is halved of what
 * the layer holds under it.
 */
const turned = {
  draw: (c, { filter, shader }, f) => {
    c.save();
    c.translate(48, 32);
    c.rotate(angle);
    c.translate(-48, -32);
    c.clipRRect(RRect.fromRectXY(box(8, 6, 80, 52), 10, 10));
    c.drawRect(box(0, 0, 96, 64), fill(grey));
    c.saveLayer(null, new Paint({ imageFilter: filter(f.layer, swap, box(12, 10, 72, 44)) }));
    c.drawRect(box(12, 10, 36, 44), fill(red));
    c.drawRect(box(48, 10, 36, 44), fill(yellow));
    c.saveLayer(null, new Paint({ imageFilter: filter(f.inner, half, box(20, 16, 24, 14)) }));
    c.drawRect(box(20, 16, 24, 14), fill(white));
    c.restore();
    c.drawRect(box(52, 16, 24, 14), new Paint({ shader: shader(f.shader, [64, 23]) }));
    c.save();
    c.clipRect(box(20, 36, 56, 12));
    c.saveBackdropFilter(new Paint({ imageFilter: filter(f.backdrop, half, box(20, 36, 56, 12)) }));
    c.restore();
    c.restore();
    c.restore();
    c.restore();
  },
  places: [
    ['layer, red', 16, 13, [0, 0, 255]],
    ['layer, yellow', 80, 13, [0, 255, 255]],
    ['inner layer', 32, 23, [255, 128, 255]],
    ['quadrant above left', 57, 19, [0, 0, 255]],
    ['quadrant above right', 71, 19, [0, 255, 255]],
    ['quadrant below left', 57, 27, [255, 0, 0]],
    ['quadrant below right', 71, 27, [255, 255, 0]],
    ['strip over red', 30, 42, [0, 0, 255]],
    ['strip over yellow', 66, 42, [0, 128, 255]],
    ['under the strip', 30, 51, [0, 0, 255]],
    ['clipped, beside the layer', 10, 32, [64, 64, 64]],
    ['outside the clip', 3, 3, [32, 32, 32]],
  ],
  // Lines across an edge of the scene, and the channel that changes along each.
  edges: {
    'layer, left': [[8, 32], [16, 32], 2],
    'layer, red to yellow': [[42, 13], [54, 13], 1],
    'inner layer, left': [[16, 23], [24, 23], 0],
    'inner layer, below': [[32, 26], [32, 34], 1],
    'quadrants, left to right': [[58, 19], [70, 19], 1],
    'quadrants, above to below': [[57, 19], [57, 27], 0],
    'strip, above': [[66, 31], [66, 41], 1],
  },
  at: (x, y) => {
    const [dx, dy] = [x - 48, y - 32];
    return [
      48 + dx * Math.cos(angle) - dy * Math.sin(angle),
      32 + dx * Math.sin(angle) + dy * Math.cos(angle),
    ];
  },
};

/** Which writing draws each effect of a scene. */
const flavors = {
  sksl: { layer: 'sksl', inner: 'sksl', backdrop: 'sksl', shader: 'sksl' },
  wgsl: { layer: 'wgsl', inner: 'wgsl', backdrop: 'wgsl', shader: 'wgsl' },
  bytes: { layer: 'bytes', inner: 'bytes', backdrop: 'bytes', shader: 'wgsl' },
  // Both in one frame, each kind inside the other.
  mixed: { layer: 'sksl', inner: 'wgsl', backdrop: 'bytes', shader: 'wgsl' },
  crossed: { layer: 'wgsl', inner: 'sksl', backdrop: 'sksl', shader: 'sksl' },
};

// ---- Drawing and reading.

const copy = document.createElement('canvas');
const context = copy.getContext('2d', { willReadFrequently: true });
/** What the canvas shows, read in the task that drew it. */
function read(canvas) {
  if (copy.width !== canvas.width || copy.height !== canvas.height)
    [copy.width, copy.height] = [canvas.width, canvas.height];
  context.clearRect(0, 0, copy.width, copy.height);
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, copy.width, copy.height).data;
}

/** The places of a scene that do not show their color. */
function misplaced(data, { places, at }) {
  const wrong = [];
  for (const [name, x, y, expected] of places) {
    const [px, py] = at(x, y).map((value) => Math.round(value * scale));
    const offset = (py * width * scale + px) * 4;
    const actual = Array.from(data.subarray(offset, offset + 4));
    if (actual[3] !== 255 || expected.some((value, index) => Math.abs(value - actual[index]) > 3))
      wrong.push({ name, expected, actual });
  }
  return wrong;
}

/** How far from an edge of a shape a pixel must lie to count as inside the shape. */
const margin = 3;
/** The pixels around which a canvas is one color: the insides of the shapes it shows. */
function insides(data) {
  const columns = width * scale,
    rows = height * scale;
  const inside = new Uint8Array(columns * rows);
  for (let y = margin; y < rows - margin; y++)
    for (let x = margin; x < columns - margin; x++) {
      const at = (y * columns + x) * 4;
      let same = true;
      for (let dy = -margin; dy <= margin && same; dy++)
        for (let dx = -margin; dx <= margin && same; dx++) {
          const other = at + (dy * columns + dx) * 4;
          for (let channel = 0; channel < 4; channel++)
            if (Math.abs(data[other + channel] - data[at + channel]) > 2) same = false;
        }
      inside[y * columns + x] = same ? 1 : 0;
    }
  return inside;
}

/**
 * How two canvases differ: the pixels a channel of which differs by more than 2, how many of
 * them lie inside a shape of the first canvas, and the most a channel differs by.
 */
function difference(a, b) {
  const within = insides(a);
  let differing = 0,
    inside = 0,
    most = 0,
    sum = 0;
  for (let at = 0; at < a.length; at += 4) {
    let pixel = 0;
    for (let channel = 0; channel < 4; channel++)
      pixel = Math.max(pixel, Math.abs(a[at + channel] - b[at + channel]));
    if (pixel > 2) {
      differing++;
      inside += within[at / 4];
    }
    most = Math.max(most, pixel);
    sum += pixel;
  }
  return { differing, inside, most, mean: Math.round((sum / (a.length / 4)) * 1000) / 1000 };
}

/** A channel of a canvas at a point between its pixels. */
function channelAt(data, x, y, channel) {
  const columns = width * scale;
  // The middle of a pixel is half a pixel from its corner.
  const [fx, fy] = [x - 0.5, y - 0.5];
  const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
  const [tx, ty] = [fx - x0, fy - y0];
  const value = (px, py) => data[(py * columns + px) * 4 + channel];
  return (
    (value(x0, y0) * (1 - tx) + value(x0 + 1, y0) * tx) * (1 - ty) +
    (value(x0, y0 + 1) * (1 - tx) + value(x0 + 1, y0 + 1) * tx) * ty
  );
}

/**
 * Where the edges of a scene lie on a canvas: for each line across one, how many pixels from
 * its start the channel is halfway between what it is at the two ends.
 */
function edgesOf(data, { edges, at }) {
  const found = {};
  for (const [name, [from, to, channel]] of Object.entries(edges)) {
    const [ax, ay] = at(...from).map((value) => value * scale);
    const [bx, by] = at(...to).map((value) => value * scale);
    const along = (t) => channelAt(data, ax + (bx - ax) * t, ay + (by - ay) * t, channel);
    const first = along(0),
      middle = (first + along(1)) / 2;
    found[name] = null;
    const steps = 800;
    for (let step = 1; step <= steps; step++)
      if ((along(step / steps) - middle) * (first - middle) <= 0) {
        found[name] = Math.round((step / steps) * Math.hypot(bx - ax, by - ay) * 100) / 100;
        break;
      }
  }
  return found;
}

let sequence = 0;
function record(draw, color = ground) {
  const canvas = new Canvas();
  draw(canvas);
  return freezeFrame({ owner, sequence: ++sequence, metrics }, [
    { op: 'clear', color },
    ...canvas.commands,
  ]);
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
/** Waits until the queue has run frame `wanted`, and the device has told what it found. */
async function settled(surface, wanted) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (surface.poll().includes(wanted)) break;
    await sleep(10);
  }
  await sleep(50);
}

const results = { scenes: {}, refused: {} };
const step = (name) => (window.effectStep = name);
try {
  step('start');
  const root = new URL('/Urivf/engine/graphite-web/runtime/', location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await loadGraphite(root, manifest);
  const probe = await (await fetch('/Urivf/tests/effects/probe/effect.json')).json();
  const quadrants = await (await fetch('/Urivf/tests/effects/quadrants/effect.json')).json();
  const made = writings(probe, quadrants);

  const canvas = Object.assign(document.createElement('canvas'), {
    width: width * scale,
    height: height * scale,
  });
  document.body.append(canvas);
  const surface = await runtime.open(canvas, 'webgpu', owner);
  const target = {
    width: canvas.width,
    height: canvas.height,
    scale,
    left: 0,
    right: canvas.width,
    bottom: canvas.height,
  };
  // The surface is given a program the first time a frame names it, with the text it was
  // read from, as the SDK's display gives it.
  const ids = new Map();
  const programs = (gpu) => {
    let id = ids.get(gpu);
    if (id === undefined) {
      id = 16 + ids.size;
      ids.set(gpu, id);
      surface.registerProgram(id, JSON.parse(gpu), gpu);
    }
    return id;
  };
  const named = (resource) => ({
    id: Number(resource.id.slice(resource.id.indexOf(':') + 1)),
    generation: resource.generation,
  });
  const encode = (frame, table = programs) =>
    encodeFrame(frame, named, { format: 'web', sksl: graphite.sksl, programs: table });
  /** Draws a frame and reads the canvas, and what the surface says of the frame. */
  const shown = (frame) => {
    const result = surface.submit(encode(frame), target);
    return { data: read(canvas), result };
  };

  // ---- Each scene in each writing.
  for (const [sceneName, scene] of Object.entries({ upright, turned })) {
    const drawn = {};
    for (const [flavor, f] of Object.entries(flavors)) {
      step(`${sceneName} ${flavor}`);
      const { data, result } = shown(record((c) => scene.draw(c, made, f)));
      drawn[flavor] = data;
      results.scenes[`${sceneName} ${flavor}`] = {
        misplaced: misplaced(data, scene),
        edges: edgesOf(data, scene),
        passes: result.passes,
        effects: result.effects,
        against: flavor === 'sksl' ? undefined : difference(drawn.sksl, data),
      };
      await settled(surface, result.sequence);
    }
    // The same frame again is the same canvas: nothing of the frame before is left in the
    // textures a frame draws through.
    const again = shown(record((c) => scene.draw(c, made, flavors.mixed)));
    results.scenes[`${sceneName} mixed`].again = difference(drawn.mixed, again.data).differing;
    await settled(surface, again.result.sequence);
  }
  results.fault = surface.takeFault();

  // ---- A scene inside a picture, and drawn apart from the canvas.
  step('picture');
  {
    const inner = record((c) => turned.draw(c, made, flavors.mixed));
    surface.registerPicture(40, 1, encode(inner));
    const viaPicture = shown(
      record((c) =>
        c.addCommands([{ op: 'drawPicture', resource: { id: 'picture:40', generation: 1 } }]),
      ),
    );
    const direct = shown(record((c) => turned.draw(c, made, flavors.mixed)));
    results.picture = {
      misplaced: misplaced(viaPicture.data, turned),
      against: difference(direct.data, viaPicture.data),
      effects: viaPicture.result.effects,
    };
    await settled(surface, direct.result.sequence);
    // A region of the scene drawn at once, which is read without the canvas.
    const region = surface.drawNow(encode(record((c) => upright.draw(c, made, flavors.mixed))), {
      x: 0,
      y: 0,
      width: canvas.width,
      height: canvas.height,
      scale,
    });
    results.drawnNow = misplaced(region, upright);
  }

  // ---- What the surface refuses leaves the canvas as it was.
  step('refused');
  const viewResources = new EngineViewResources(graphite, owner, () =>
    runtime.openResources(graphite.textInkOwner),
  );
  const service = new EngineTextService(graphite, owner, viewResources.shared, (image) =>
    viewResources.storedImage(image),
  );
  service.bind(new ResourceRegistry());
  const font = service.registerFont(
    'Roboto',
    new Uint8Array(
      await (
        await fetch('/sample/urivf-testbed-app-3/assets/fonts/Roboto-regular.ttf')
      ).arrayBuffer(),
    ),
  );
  const inked = service.layout({
    text: 'refused',
    width: 90,
    font,
    fontSize: 16,
    color: 0xff000000,
    locale: 'en',
    direction: 'ltr',
    scale: 1,
    style: {
      foreground: new Paint({ shader: new RuntimeShader(wgslOnly(quadrants), [3, 3]) }).snapshot(),
    },
  });
  {
    const { resources, stored } = service.source(inked.resource);
    surface.registerStoredParagraph(50, 1, resources, stored);
  }
  const bounds = box(4, 4, 40, 24);
  // The program of the quadrants, which takes two floats and reads no input.
  const quadrantsId = [...ids].find(([gpu]) => JSON.parse(gpu).wgsl?.entryPoint === 'quadrants')[1];
  const refusals = {
    'an effect of WebGL2 alone': () =>
      encode(
        record((c) => {
          c.saveBackdropFilter(
            new Paint({
              imageFilter: ImageFilter.webGL2Backdrop(probe.webgl2, {
                bounds,
                parameters: new Uint8Array(48),
              }),
            }),
          );
          c.restore();
        }),
      ),
    'a shader of WGSL in the paint of a layer': () =>
      encode(
        record((c) => {
          c.saveLayer(null, new Paint({ shader: made.shader('wgsl', [3, 3]) }));
          c.drawRect(bounds, fill(red));
          c.restore();
        }),
      ),
    'a shader of WGSL in the paint of a text': () =>
      encodeFrame(
        record((c) => c.addCommands([{ op: 'paragraph', resource: inked.resource, x: 4, y: 4 }])),
        () => ({ id: 50, generation: 1 }),
        { format: 'web', sksl: graphite.sksl, programs },
      ),
    'SkSL given fewer floats than it takes': () =>
      encode(
        record((c) => {
          c.saveLayer(
            null,
            new Paint({
              imageFilter: ImageFilter.shader({ source: sksl.probe, uniforms: [1, 2] }, { bounds }),
            }),
          );
          c.restore();
        }),
      ),
    'SkSL that does not compile': () =>
      encode(
        record((c) =>
          c.drawRect(
            bounds,
            new Paint({
              shader: new RuntimeShader('half4 main(float2 p) { return nothing; }', []),
            }),
          ),
        ),
      ),
    // The frame names the program of the quadrants and gives it the five floats of the filter.
    'a program given the floats of another': () =>
      encode(
        record((c) => {
          c.saveLayer(null, new Paint({ imageFilter: made.filter('wgsl', swap, bounds) }));
          c.restore();
        }),
        () => quadrantsId,
      ),
    'a program the surface was not given': () =>
      encode(
        record((c) => c.drawRect(bounds, new Paint({ shader: made.shader('wgsl', [3, 3]) }))),
        () => 250,
      ),
    'an image the surface was not given': () =>
      encode(
        record((c) =>
          c.addCommands([
            { op: 'image', resource: { id: 'image:77', generation: 1 }, rect: bounds },
          ]),
        ),
      ),
    'a picture the surface was not given': () =>
      encode(
        record((c) =>
          c.addCommands([{ op: 'drawPicture', resource: { id: 'picture:78', generation: 1 } }]),
        ),
      ),
  };
  // One task: the canvas keeps what it shows until the browser has composited it.
  const before = shown(record((c) => upright.draw(c, made, flavors.mixed)));
  results.refusedOver = misplaced(before.data, upright);
  for (const [name, bytes] of Object.entries(refusals)) {
    const found = (results.refused[name] = {});
    try {
      surface.submit(bytes(), target);
      found.stage = 'accepted';
    } catch (error) {
      found.stage = error.stage;
      found.message = error.message;
      found.reasons = error.unsupported?.reasons;
    }
    // Nothing of the frame is left to present either.
    try {
      surface.present();
      found.present = 'presented';
    } catch (error) {
      found.present = error.stage;
    }
    found.canvas = difference(before.data, read(canvas)).differing;
  }
  await settled(surface, before.result.sequence);
  results.refusedFault = surface.takeFault();
  // And the surface draws the frame after them.
  const after = shown(record((c) => turned.draw(c, made, flavors.mixed)));
  results.afterRefusals = misplaced(after.data, turned);
  await settled(surface, after.result.sequence);

  // ---- What only the device finds wrong is told afterwards, apart from what is checked first.
  step('faults');
  {
    const found = (results.faults = {});
    const good = JSON.parse([...ids.keys()].find((gpu) => gpu.includes('fn quadrants')));
    // Checked when it is registered: the entry point the program names is not in its WGSL.
    try {
      surface.registerProgram(200, { ...good, wgsl: { ...good.wgsl, entryPoint: 'missing' } });
      found.checked = 'accepted';
    } catch (error) {
      found.checked = error.stage;
    }
    found.checkedFault = surface.takeFault();
    // Its interface is right and the statement inside is not: the device compiles it when a
    // frame first runs it.
    const broken = {
      ...wgslOnly(quadrants),
      wgsl: quadrants.wgsl.replace('let p = ', 'let broken: f32 = vec2f(1.0, 2.0);\n    let p = '),
    };
    found.changed = broken.wgsl !== quadrants.wgsl;
    try {
      const { result } = shown(
        record((c) =>
          c.drawRect(bounds, new Paint({ shader: new RuntimeShader(broken, [24, 16]) })),
        ),
      );
      found.staged = 'accepted';
      found.before = surface.takeFault();
      await settled(surface, result.sequence);
    } catch (error) {
      found.staged = `${error.stage}: ${error.message}`;
    }
    found.fault = surface.takeFault();
    found.faultAgain = surface.takeFault();
    found.lost = surface.lost();
    // The surface goes on.
    const next = shown(record((c) => upright.draw(c, made, flavors.wgsl)));
    found.afterwards = misplaced(next.data, upright);
    await settled(surface, next.result.sequence);
    found.afterwardsFault = surface.takeFault();
  }

  step('close');
  surface.dispose();
  canvas.remove();
} catch (error) {
  results.error = `${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.effectResults = results;
