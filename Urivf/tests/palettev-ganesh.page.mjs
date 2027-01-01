// SPDX-License-Identifier: BSD-3-Clause
// Page half of palettev-ganesh.browser.mjs: draws frames with Ganesh and with palettev on both GPU
// APIs, or with Graphite. Publishes how the pixels differ on `window.ganeshResults`.
import { roundedSuperellipsePath } from '@urivf/core/framework/painting/rounded-superellipse-border';
import { Canvas } from '@urivf/core/ui/canvas';
import { ColorFilter } from '@urivf/core/ui/color-filter';
import { freezeFrame, resourceKey } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { MaskFilter } from '@urivf/core/ui/mask-filter';
import { Offset } from '@urivf/core/ui/offset';
import { blendModes, Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { Radius } from '@urivf/core/ui/radius';
import { RRect } from '@urivf/core/ui/rrect';
import { Rect } from '@urivf/core/ui/rect';
import { Gradient, ImageShader, RuntimeShader } from '@urivf/core/ui/shader';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { WebSkiaLibrary } from '/Urivf/engine/skia-web/dist/library.js';
import { createRuntimeShaderCache } from '/Urivf/engine/skia-web/dist/paint-effects.js';
import { WebSkiaReplay } from '/Urivf/engine/skia-web/dist/replay.js';
import { EngineViewResources } from '/Urivf/sdk/dist/backends/browser/engine/resources.js';
import { EngineTextService } from '/Urivf/sdk/dist/backends/browser/engine/text.js';
import { palettev } from '/Urivf/sdk/dist/backends/browser/palettev/backend.js';
import { graphite } from '/Urivf/sdk/dist/backends/browser/graphite/backend.js';
import { builtinEffectPrograms } from '@urivf/core/internal/ui/builtin-effects';
import { loadPalettev } from '@urivf/palettev-web/loader';
import { loadGraphite } from '@urivf/graphite-web/loader';

const width = 96,
  height = 64;
const owner = Object.freeze({ id: 'palettev-ganesh', generation: 1 });
const at = (x, y) => new Offset(x, y);
const box = (x, y, w, h) => Rect.fromLTWH(x, y, w, h);
const round = (x, y, w, h, radius) =>
  RRect.fromRectAndRadius(box(x, y, w, h), Radius.circular(radius));
const fill = (color, more) => new Paint({ color, ...more });
const stroke = (color, strokeWidth, more) =>
  new Paint({ color, style: 'stroke', strokeWidth, ...more });
const shade = (shader, more) => new Paint({ shader, ...more });
const red = 0xffe53935,
  blue = 0xff1e88e5,
  green = 0xff43a047,
  amber = 0xffffb300;

/** A column-major 4×4 matrix of a rotation about a point, then a scale of its axes. */
function turned(radians, x, y, sx = 1, sy = 1) {
  const cos = Math.cos(radians),
    sin = Math.sin(radians);
  const [a, b, c, d] = [cos * sx, sin * sx, -sin * sy, cos * sy];
  return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, x - a * x - c * y, y - b * x - d * y, 0, 1];
}

function path(draw, fillType) {
  const result = new Path();
  if (fillType) result.fillType = fillType;
  draw(result);
  return result;
}
const star = (x, y, radius, fillType) =>
  path((p) => {
    for (let point = 0; point < 5; point++) {
      const angle = -Math.PI / 2 + (point * 4 * Math.PI) / 5;
      const [px, py] = [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
      if (point) p.lineTo(px, py);
      else p.moveTo(px, py);
    }
    p.close();
  }, fillType);
const wave = (x, y, w, h) =>
  path((p) => {
    p.moveTo(x, y + h / 2);
    p.cubicTo(x + w / 3, y - h / 2, x + (2 * w) / 3, y + 1.5 * h, x + w, y + h / 2);
    p.lineTo(x + w, y + h);
    p.lineTo(x, y + h);
    p.close();
  });

/** Images a frame can name, as premultiplied rows: one of squares and one with soft alpha. */
const images = {
  squares: {
    width: 16,
    height: 12,
    pixel(x, y) {
      if (x === 0 || y === 0 || x === 15 || y === 11) return [20, 20, 20, 255];
      return (x >> 2) % 2 === (y >> 2) % 2 ? [229, 57, 53, 255] : [x * 16, 200, y * 20, 255];
    },
  },
  soft: {
    width: 32,
    height: 32,
    pixel(x, y) {
      const alpha = Math.max(0, 1 - Math.hypot(x - 15.5, y - 15.5) / 16);
      return [30, 136, 229, 255].map((value) => Math.round(value * alpha));
    },
  },
  // Its middle column and row are one pixel: the part a nine-patch stretches.
  button: {
    width: 9,
    height: 9,
    pixel(x, y) {
      if (x === 4 && y === 4) return [255, 255, 255, 255];
      const corner = Math.hypot(Math.abs(x - 4), Math.abs(y - 4));
      if (corner > 5) return [0, 0, 0, 0];
      return x === 4 || y === 4 ? [67, 160, 71, 255] : [30, 60, 90, 255];
    },
  },
};
for (const image of Object.values(images)) {
  image.pixels = new Uint8Array(image.width * image.height * 4);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++)
      image.pixels.set(image.pixel(x, y), (y * image.width + x) * 4);
}
const resource = (id) => Object.freeze({ id, generation: 1 });
const drawImageRect = (c, id, src, dst, paint = new Paint({ filterQuality: 'low' })) =>
  c.addCommands([
    { op: 'drawImageRect', resource: resource(id), src, dst, paint: paint.snapshot() },
  ]);
const drawImageNine = (c, id, center, dst, paint = new Paint({ filterQuality: 'low' })) =>
  c.addCommands([
    { op: 'drawImageNine', resource: resource(id), center, dst, paint: paint.snapshot() },
  ]);
const whole = (id) => box(0, 0, images[id].width, images[id].height);

/** Stops at even distances, which the API leaves to the caller past two colors. */
const even = (colors) => colors.map((_, index) => index / (colors.length - 1));
const linear = ({ colors = [red, blue], stops = even(colors), matrix = null } = {}) =>
  Gradient.linear(at(8, 8), at(88, 8), colors, stops, 'clamp', matrix);
const radial = (center, radius, colors, stops = even(colors), ...more) =>
  Gradient.radial(center, radius, colors, stops, 'clamp', ...more);
const sweep = (center, colors, ...more) =>
  Gradient.sweep(center, colors, even(colors), 'clamp', ...more);
const layer = (c, bounds, paint, draw) => {
  c.saveLayer(bounds, paint);
  draw(c);
  c.restore();
};
/** Draws through a layer that a matrix filter draws back. `bounds` and the paint are the layer's. */
const matrixed = (
  c,
  matrix,
  draw,
  { bounds = null, color = 0xff000000, quality = 'medium', ...more } = {},
) =>
  layer(
    c,
    bounds,
    new Paint({
      color,
      ...more,
      imageFilter: ImageFilter.matrix(matrix, { filterQuality: quality }),
    }),
    draw,
  );
const clipped = (c, clip, draw) => {
  c.save();
  clip(c);
  draw(c);
  c.restore();
};
const flood = (color) => (c) => c.drawRect(box(0, 0, width, height), fill(color));
const over = (c) => {
  c.drawRect(box(8, 8, 50, 30), fill(0xc0e53935));
  c.drawCircle(at(58, 38), 18, fill(0xa01e88e5));
};
/** Squares past every side of the canvas. */
const squares = (c, side, reach) => {
  for (let y = -reach; y < reach; y++)
    for (let x = -reach; x < reach; x++)
      c.drawRect(
        box(48 + x * side, 32 + y * side, side, side),
        fill([red, blue, green, amber][(x & 1) + 2 * (y & 1)]),
      );
};
const tiles = (c) => squares(c, 16, 8);
const wideTiles = (c) => squares(c, 100, 5);
const blurredBackdrop = (c, bounds) =>
  clipped(
    c,
    () => c.clipRect(bounds),
    () => {
      c.saveBackdropFilter(new Paint({ imageFilter: ImageFilter.blur({ sigmaX: 3, sigmaY: 3 }) }));
      c.restore();
    },
  );
const blurry = (style, sigma) => ({ maskFilter: MaskFilter.blur(style, sigma) });
const rounded = (rrect) => path((p) => p.addRRect(rrect));

/**
 * The frames by group. `once` marks the ones made only of shapes, shadows, pad gradients and
 * clips that are rectangles or rounded rectangles: they take one pass, straight to the canvas.
 */
const groups = {
  shapes: {
    once: true,
    frames: {
      rects(c) {
        c.drawRect(box(6, 6, 30, 20), fill(red));
        c.drawRect(box(40.25, 6.25, 30.5, 20.5), fill(blue));
        c.save();
        c.translate(30, 46);
        c.rotate(0.3);
        c.drawRect(box(-16, -8, 32, 16), fill(green));
        c.restore();
        c.drawRect(box(60, 34, 24, 20), stroke(0xff000000, 3));
      },
      rounds(c) {
        for (const [index, radius] of [1, 2, 4, 8, 12].entries())
          c.drawRRect(round(4 + index * 18, 5, 15, 24, radius), fill(blue));
        c.drawCircle(at(18, 46), 12, fill(red));
        c.drawOval(box(36, 36, 30, 18), fill(green));
        c.drawRRect(round(70, 34, 22, 24, 6), stroke(0xff000000, 1.5));
      },
      paths(c) {
        c.drawPath(star(24, 28, 22), fill(red));
        c.drawPath(star(70, 28, 22, 'evenOdd'), fill(blue));
        c.drawPath(wave(4, 40, 88, 20), fill(0x8043a047));
      },
      strokes(c) {
        for (const [index, strokeCap] of ['butt', 'round', 'square'].entries())
          c.drawLine(at(10, 8 + index * 9), at(40, 12 + index * 9), stroke(blue, 5, { strokeCap }));
        for (const [index, strokeJoin] of ['miter', 'round', 'bevel'].entries()) {
          const corner = path((p) => {
            p.moveTo(50 + index * 14, 28);
            p.lineTo(56 + index * 14, 8);
            p.lineTo(62 + index * 14, 28);
          });
          c.drawPath(corner, stroke(red, 4, { strokeJoin }));
        }
        c.drawPath(wave(6, 38, 84, 20), stroke(0xff000000, 1));
      },
      'thinner than a pixel'(c) {
        // Between pixels, where a shape that thin has no pixel of its own.
        for (let index = 0; index < 6; index++) {
          c.drawRect(box(4, 4.2 + index * 4.8, 88, 0.5), fill(0xff000000));
          c.save();
          c.translate(12 + index * 14, 34);
          c.rotate(index * 0.12);
          c.drawRect(box(0, 0, 0.6, 26), fill(blue));
          c.restore();
        }
      },
      hairlines(c) {
        for (let index = 0; index < 8; index++) {
          c.drawLine(at(4, 4 + index * 4), at(44, 4 + index * 5), stroke(0xff000000, 0.5));
          c.drawRect(box(50, 4 + index * 4, 42, 0.5), fill(0xff000000));
        }
        c.drawPath(wave(4, 42, 88, 18), stroke(red, 0.5));
      },
    },
  },
  gradients: {
    once: true,
    frames: {
      linear(c) {
        c.drawRect(box(8, 4, 80, 16), shade(linear()));
        c.drawRRect(round(8, 24, 80, 16, 6), shade(linear({ colors: [red, amber, green, blue] })));
        c.drawRect(box(8, 44, 80, 16), shade(linear({ colors: [0xffe53935, 0x001e88e5] })));
      },
      stops(c) {
        const colors = [red, amber, blue];
        c.drawRect(box(4, 4, 88, 16), shade(linear({ colors, stops: [0.2, 0.3, 0.9] })));
        c.drawRect(box(4, 24, 88, 16), shade(linear({ stops: [0.25, 0.75] })));
        const hard = [red, red, blue, blue];
        c.drawRect(box(4, 44, 88, 16), shade(linear({ colors: hard, stops: [0, 0.5, 0.5, 1] })));
      },
      'linear matrix'(c) {
        const matrix = turned(0.6, 48, 32, 1, 0.5);
        c.drawRect(box(4, 4, 88, 56), shade(linear({ colors: [red, amber, blue], matrix })));
      },
      radial(c) {
        c.drawRect(box(2, 2, 44, 60), shade(radial(at(24, 32), 24, [amber, red, blue])));
        const colors = [0xffffffff, 0x00ffffff];
        c.drawRect(box(50, 2, 44, 60), shade(radial(at(72, 32), 26, colors)));
      },
      'radial focal and matrix'(c) {
        const focal = radial(at(24, 32), 22, [amber, blue], [0, 1], null, at(18, 26), 3);
        c.drawRect(box(2, 2, 44, 60), shade(focal));
        const flat = turned(0.5, 72, 32, 1, 0.4);
        const oval = radial(at(72, 32), 24, [amber, red, blue], [0.1, 0.4, 0.9], flat);
        c.drawRect(box(50, 2, 44, 60), shade(oval));
      },
      sweep(c) {
        c.drawCircle(at(24, 32), 22, shade(sweep(at(24, 32), [red, amber, blue, red])));
        const part = sweep(at(72, 32), [red, blue], 0.5, 4);
        c.drawCircle(at(72, 32), 22, shade(part));
      },
      'sweep matrix'(c) {
        const matrix = turned(1, 48, 32, 1, 0.6);
        const colors = [red, amber, green, blue];
        const around = sweep(at(48, 32), colors, 0, Math.PI * 2, matrix);
        c.drawRect(box(4, 4, 88, 56), shade(around));
      },
      'stroke and alpha'(c) {
        c.drawRRect(
          round(8, 8, 80, 48, 14),
          shade(linear({ colors: [red, amber, blue] }), {
            style: 'stroke',
            strokeWidth: 8,
            color: 0x80000000,
          }),
        );
        c.drawLine(at(20, 24), at(76, 40), shade(linear(), { style: 'stroke', strokeWidth: 3 }));
      },
    },
  },
  images: {
    frames: {
      // Nearest samples, at sizes that put no texel's edge on the center of a pixel: there
      // each GPU API rounds its own way.
      plain(c) {
        c.image(resource('squares'), box(4, 4, 42.7, 32));
        c.image(resource('soft'), box(50, 4, 37.3, 37.3));
      },
      nearest(c) {
        const none = new Paint({ filterQuality: 'none' });
        drawImageRect(c, 'squares', whole('squares'), box(4, 4, 42.7, 32), none);
        drawImageRect(c, 'squares', box(4, 4, 6, 5), box(56, 4, 32, 40), none);
      },
      part(c) {
        drawImageRect(c, 'squares', box(4, 4, 4, 4), box(4, 4, 40, 40));
        drawImageRect(c, 'squares', box(5.5, 3.5, 6, 4), box(50, 4, 42, 28));
      },
      smaller(c) {
        const medium = new Paint({ filterQuality: 'medium' });
        drawImageRect(c, 'soft', whole('soft'), box(4, 4, 6, 6), medium);
        drawImageRect(c, 'soft', whole('soft'), box(20, 4, 12, 12), medium);
        drawImageRect(c, 'soft', whole('soft'), box(40, 4, 50, 50), medium);
      },
      'turned and flipped'(c) {
        c.save();
        c.translate(24, 30);
        c.rotate(0.5);
        drawImageRect(c, 'squares', whole('squares'), box(-16, -12, 32, 24));
        c.restore();
        c.save();
        c.translate(92, 4);
        c.scale(-1, 1);
        drawImageRect(c, 'squares', whole('squares'), box(0, 0, 40, 30));
        c.restore();
      },
      alpha(c) {
        const half = new Paint({ color: 0x80000000, filterQuality: 'low' });
        drawImageRect(c, 'squares', whole('squares'), box(4, 4, 40, 30), half);
        drawImageRect(c, 'soft', whole('soft'), box(44, 4, 48, 48), half);
      },
      nine(c) {
        const center = box(4, 4, 1, 1);
        drawImageNine(c, 'button', center, box(4, 4, 40, 24));
        drawImageNine(c, 'button', center, box(50.3, 6.3, 40.4, 30.4));
        const none = new Paint({ filterQuality: 'none' });
        drawImageNine(c, 'button', center, box(4, 36, 60, 24), none);
      },
      shader(c) {
        const matrix = turned(0, 0, 0, 0.75, 0.75);
        const tile = new ImageShader(resource('squares'), 'repeated', 'repeated', matrix, {
          filterQuality: 'low',
        });
        c.drawRRect(round(4, 4, 42, 56, 10), shade(tile));
        const clamp = new ImageShader(
          resource('squares'),
          'clamp',
          'repeated',
          [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 60, 10, 0, 1],
          { filterQuality: 'low' },
        );
        c.drawRect(box(50, 4, 42, 56), shade(clamp));
      },
      'shader turned'(c) {
        const tile = new ImageShader(
          resource('squares'),
          'repeated',
          'repeated',
          turned(0.4, 48, 32, 1.5, 1.5),
          { filterQuality: 'low' },
        );
        c.drawCircle(at(48, 32), 28, shade(tile));
      },
    },
  },
  blends: {
    frames: Object.fromEntries(
      blendModes.flatMap((blendMode) => [
        [
          blendMode,
          (c) => {
            c.drawRect(box(10, 10, 50, 30), fill(0xc0e5a035));
            c.drawCircle(at(56, 36), 20, fill(0xa01e88e5, { blendMode }));
          },
        ],
        [
          blendMode + ' in a layer',
          (c) =>
            layer(c, null, fill(0xff000000), () => {
              c.drawRect(box(10, 10, 50, 30), fill(0xc0e5a035));
              c.drawCircle(at(56, 36), 20, fill(0xa01e88e5, { blendMode }));
            }),
        ],
      ]),
    ),
  },
  'box clips': {
    once: true,
    frames: {
      whole: (c) => clipped(c, () => c.clipRect(box(10, 10, 60, 40)), flood(red)),
      'between pixels': (c) =>
        clipped(c, () => c.clipRect(box(10.2, 10.3, 60.15, 40.1)), flood(red)),
      'between pixels, hard': (c) =>
        clipped(
          c,
          () => c.clipRect(box(10.2, 10.3, 60.15, 40.1), { doAntiAlias: false }),
          flood(red),
        ),
      nested: (c) =>
        clipped(
          c,
          () => {
            c.clipRect(box(8, 8, 60, 40));
            c.clipRect(box(30, 20, 60, 40));
          },
          flood(blue),
        ),
      rounded: (c) => clipped(c, () => c.clipRRect(round(8, 8, 80, 48, 12)), flood(red)),
      'rounded, two scales'(c) {
        c.scale(1, 0.6);
        clipped(c, () => c.clipRRect(round(8, 8, 80, 80, 20)), flood(red));
      },
      circle: (c) =>
        clipped(c, () => c.clipPath(path((p) => p.addOval(box(20, 6, 52, 52)))), flood(green)),
      'four radii': (c) =>
        clipped(
          c,
          () =>
            c.clipRRect(
              RRect.fromRectAndCorners(box(8, 8, 80, 48), {
                topLeft: Radius.circular(4),
                topRight: Radius.circular(20),
                bottomRight: Radius.circular(10),
                bottomLeft: Radius.circular(0),
              }),
            ),
          flood(red),
        ),
      'rounded inside rounded': (c) =>
        clipped(
          c,
          () => {
            c.clipRRect(round(6, 6, 84, 52, 16));
            c.clipRRect(round(20, 2, 70, 44, 12));
          },
          flood(blue),
        ),
      'rounded with content': (c) =>
        clipped(
          c,
          () => c.clipRRect(round(8.3, 8.4, 80, 48, 12)),
          () => {
            c.drawRect(box(0, 0, 96, 64), shade(linear({ colors: [amber, red] })));
            c.drawCircle(at(80, 50), 20, fill(0x80000000));
          },
        ),
      turned(c) {
        c.translate(48, 32);
        c.rotate(0.4);
        clipped(
          c,
          () => c.clipRect(box(-30, -16, 60, 32)),
          () => c.drawRect(box(-60, -60, 120, 120), fill(red)),
        );
      },
    },
  },
  'path clips': {
    frames: {
      star: (c) => clipped(c, () => c.clipPath(star(48, 34, 30)), flood(red)),
      'star, even-odd': (c) =>
        clipped(c, () => c.clipPath(star(48, 34, 30, 'evenOdd')), flood(red)),
      'two paths': (c) =>
        clipped(
          c,
          () => {
            c.clipPath(star(40, 34, 30));
            c.clipPath(path((p) => p.addOval(box(30, 10, 60, 40))));
          },
          flood(blue),
        ),
      'rect cut out': (c) =>
        clipped(c, () => c.clipRect(box(20, 16, 40, 30), { clipOp: 'difference' }), flood(green)),
      'rounded cut out': (c) =>
        clipped(
          c,
          () => c.clipRRect(round(20.5, 16.5, 50, 30, 10), { clipOp: 'difference' }),
          flood(green),
        ),
      'star cut out': (c) =>
        clipped(c, () => c.clipPath(star(48, 34, 30), { clipOp: 'difference' }), flood(red)),
    },
  },
  layers: {
    frames: {
      opacity: (c) => layer(c, null, fill(0x80000000), over),
      'opacity in bounds': (c) => layer(c, box(12, 12, 60, 36), fill(0x80000000), over),
      nested: (c) =>
        layer(c, null, fill(0xb0000000), () => {
          c.drawRect(box(4, 4, 40, 40), fill(green));
          layer(c, null, fill(0x80000000), over);
        }),
      multiplied(c) {
        c.drawRect(box(0, 0, 60, 64), fill(amber));
        layer(c, null, fill(0xff000000, { blendMode: 'multiply' }), over);
      },
      'clip and turn'(c) {
        c.translate(48, 32);
        c.rotate(0.2);
        clipped(
          c,
          () => c.clipRRect(round(-36, -22, 72, 44, 10)),
          () =>
            layer(c, null, fill(0xa0000000), () => {
              c.drawRect(box(-60, -60, 120, 120), fill(blue));
              c.drawCircle(at(0, 0), 18, fill(amber));
            }),
        );
      },
      'one shape': (c) =>
        layer(c, null, fill(0x80000000), () => c.drawCircle(at(40, 30), 20, fill(red))),
      dstOut: (c) =>
        layer(c, null, fill(0xff000000), () => {
          c.drawRRect(round(8, 8, 80, 48, 8), fill(red));
          c.drawCircle(at(48, 32), 14, fill(0xff000000, { blendMode: 'dstOut' }));
        }),
    },
  },
  'matrix layers': {
    frames: {
      larger: (c) => matrixed(c, turned(0, 48, 32, 1.6, 1.6), over),
      'stretched, as an overscroll': (c) =>
        clipped(
          c,
          () => c.clipRect(box(8, 6, 80, 52)),
          () => matrixed(c, turned(0, 0, 6, 1, 1.08), tiles),
        ),
      // What lies outside the canvas and the clip comes into view.
      smaller: (c) => matrixed(c, turned(0, 48, 32, 0.6, 0.6), tiles),
      'far smaller': (c) => matrixed(c, turned(0, 48, 32, 0.12, 0.12), wideTiles),
      'smaller in a clip': (c) =>
        clipped(
          c,
          () => c.clipRRect(round(20, 12, 56, 40, 10)),
          () => matrixed(c, turned(0, 48, 32, 0.5, 0.5), tiles),
        ),
      turned: (c) => matrixed(c, turned(0.4, 48, 32), over),
      'turned and flipped': (c) => matrixed(c, turned(0.3, 48, 32, -0.8, 0.8), over),
      nearest: (c) => matrixed(c, turned(0, 0, 0, 2, 2), over, { quality: 'none' }),
      'on a turned canvas'(c) {
        c.translate(48, 32);
        c.rotate(0.2);
        c.translate(-48, -32);
        matrixed(c, turned(0, 48, 32, 0.7, 1.2), over);
      },
      translucent: (c) => matrixed(c, turned(0, 48, 32, 0.8, 0.8), over, { color: 0x80000000 }),
      'in a translucent layer': (c) =>
        layer(c, null, fill(0x80000000), () => {
          c.drawRect(box(4, 4, 60, 40), fill(green));
          matrixed(c, turned(0, 48, 32, 0.7, 0.7), tiles);
        }),
      multiplied(c) {
        c.drawRect(box(0, 0, 60, 64), fill(amber));
        matrixed(c, turned(0, 48, 32, 0.8, 0.8), over, { blendMode: 'multiply' });
      },
      'in bounds': (c) =>
        matrixed(c, turned(0, 48, 32, 0.8, 0.8), tiles, { bounds: box(16, 10, 60, 40) }),
      // Only the pixels of the layer are cleared outside its content, up to the clip.
      'in bounds, destructive'(c) {
        c.drawRect(box(0, 0, 96, 64), fill(amber));
        clipped(
          c,
          () => c.clipRect(box(8, 6, 80, 52)),
          () =>
            matrixed(c, turned(0, 48, 32, 0.8, 0.8), tiles, {
              bounds: box(16, 10, 60, 40),
              blendMode: 'srcIn',
            }),
        );
      },
      'one in another': (c) =>
        matrixed(c, turned(0, 48, 32, 0.5, 0.5), () => {
          tiles(c);
          matrixed(c, turned(0, 48, 32, 1.5, 1.5), over);
        }),
      // The content of the inner layer lies outside the canvas too.
      'a translucent layer a backdrop reads inside': (c) =>
        matrixed(c, turned(0, 48, 32, 0.5, 0.5), () => {
          tiles(c);
          layer(c, null, fill(0xa0000000), () => {
            c.drawRect(box(-40, -24, 100, 60), fill(green));
            blurredBackdrop(c, box(-30, -14, 70, 40));
          });
        }),
      'a backdrop inside': (c) =>
        matrixed(c, turned(0, 48, 32, 0.8, 0.8), () => {
          tiles(c);
          blurredBackdrop(c, box(24, 16, 48, 32));
        }),
    },
  },
  blurs: {
    frames: {
      layer: (c) => {
        const imageFilter = ImageFilter.blur({ sigmaX: 3, sigmaY: 3 });
        layer(c, null, new Paint({ imageFilter }), () =>
          c.drawRect(box(24, 18, 48, 28), fill(red)),
        );
      },
      'layer, one axis': (c) => {
        const imageFilter = ImageFilter.blur({ sigmaX: 4, sigmaY: 0 });
        layer(c, null, new Paint({ imageFilter }), over);
      },
      // Past 8 device pixels both renderers blur a smaller copy.
      'layer, wide': (c) => {
        const imageFilter = ImageFilter.blur({ sigmaX: 8, sigmaY: 8 });
        layer(c, null, new Paint({ imageFilter }), over);
      },
      'layer, very wide': (c) => {
        const imageFilter = ImageFilter.blur({ sigmaX: 20, sigmaY: 20 });
        layer(c, null, new Paint({ imageFilter }), over);
      },
      'layer, wide on one axis': (c) => {
        const imageFilter = ImageFilter.blur({ sigmaX: 2, sigmaY: 16 });
        layer(c, null, new Paint({ imageFilter }), over);
      },
      'rect, wide': (c) => c.drawRect(box(20, 16, 56, 32), fill(0xff000000, blurry('normal', 12))),
      rect: (c) => c.drawRect(box(20, 16, 56, 32), fill(0xff000000, blurry('normal', 3))),
      rounded: (c) => c.drawRRect(round(20, 16, 56, 32, 10), fill(blue, blurry('normal', 4))),
      circle: (c) => c.drawCircle(at(48, 32), 16, fill(red, blurry('normal', 4))),
      star: (c) => c.drawPath(star(48, 34, 26), fill(red, blurry('normal', 2))),
      'wide shadow outside a scaled menu'(c) {
        c.save();
        c.translate(17.25, 14.5);
        c.scale(0.25, 0.25);
        c.clipRect(box(-200, -200, 650, 540));
        c.clipRRect(round(0, 0, 250, 140, 13), { clipOp: 'difference' });
        c.drawPath(
          roundedSuperellipsePath(round(-50, -50, 350, 240, 63)),
          fill(0x1f00000a, blurry('normal', 50)),
        );
        // A reduced blur surface must leave the canvas transform and clip intact.
        c.drawRect(box(-30, 40, 50, 40), fill(blue));
        c.restore();
      },
      // palettev fills the outline of such a clip with the blur and makes no mask of it.
      'wide shadow alone outside a menu'(c) {
        c.save();
        c.translate(17.25, 14.5);
        c.scale(0.25, 0.25);
        c.clipRRect(round(0, 0, 250, 140, 13), { clipOp: 'difference' });
        c.drawPath(
          roundedSuperellipsePath(round(-50, -50, 350, 240, 63)),
          fill(0x8f00000a, blurry('normal', 50)),
        );
        c.restore();
      },
      solid: (c) => c.drawRRect(round(24, 18, 48, 28, 8), fill(blue, blurry('solid', 3))),
      outer: (c) => c.drawRRect(round(24, 18, 48, 28, 8), fill(blue, blurry('outer', 3))),
      inner: (c) => c.drawRRect(round(24, 18, 48, 28, 8), fill(blue, blurry('inner', 3))),
    },
  },
  shadows: {
    once: true,
    frames: Object.fromEntries(
      [1, 2, 4, 8, 12, 24].flatMap((elevation) => [
        [
          `card at ${elevation}`,
          (c) => {
            const card = round(20, 12, 56, 32, 6);
            c.drawShadow(rounded(card), 0xff000000, elevation, false, 2);
            c.drawRRect(card, fill(0xffffffff));
          },
        ],
        [
          `button at ${elevation}`,
          (c) => {
            const pill = round(24, 18, 48, 20, 10);
            c.drawShadow(rounded(pill), 0xff000000, elevation, true, 2);
          },
        ],
      ]),
    ),
  },
};
Object.assign(groups.shadows.frames, {
  rect: (c) =>
    c.drawShadow(
      path((p) => p.addRect(box(20, 14, 56, 30))),
      0xff000000,
      6,
      true,
      2,
    ),
  circle: (c) =>
    c.drawShadow(
      path((p) => p.addOval(box(30, 12, 36, 36))),
      0xff000000,
      6,
      true,
      2,
    ),
  color: (c) => c.drawShadow(rounded(round(20, 14, 56, 30, 8)), 0xff1e88e5, 8, true, 2),
  star: (c) => c.drawShadow(star(48, 32, 24), 0xff000000, 6, true, 2),
});

/** `words` laid out with these options and drawn at a place: `[words, x, y, options]`. */
const write = (...parts) => {
  const draw = (c, text) => {
    for (const [content, x, y, options] of parts)
      c.addCommands([{ op: 'paragraph', resource: text(content, options), x, y }]);
  };
  return Object.assign(draw, { text: true });
};
/** The same words with `change` made to the canvas around them. */
const inside = (change, words) =>
  Object.assign(
    (c, text) => {
      c.save();
      change(c);
      words(c, text);
      c.restore();
    },
    { text: true },
  );
/**
 * Skia thickens dark text and thins light text a little, and palettev paints the coverage as it
 * is. A color between the two shows what else differs.
 */
const plainInk = { light: 0xff1e88e5, dark: 0xff1e88e5 };
const styled = (style, more) => ({ ...more, style });
const korean = { font: 'Noto Sans KR', locale: 'ko' };
groups.text = {
  once: true,
  frames: {
    label: write(
      ['Label small 11 0123', 2, 2, { fontSize: 11 }],
      ['The quick brown fox', 2, 18, { fontSize: 11 }],
      ['jumps over (it), $4.', 2, 34, { fontSize: 11 }],
    ),
    body: write(['Body text 14', 2, 2, { fontSize: 14 }], ['Rhythm, 16', 2, 26, { fontSize: 16 }]),
    title: write(['Title 22', 2, 14, { fontSize: 22 }]),
    'moved by parts of a pixel': write(
      ['Illicit 12', 2.1, 2.2, { fontSize: 12 }],
      ['Illicit 12', 2.35, 18.45, { fontSize: 12 }],
      ['Illicit 12', 2.6, 34.7, { fontSize: 12 }],
    ),
    Korean: write(
      ['다람쥐 헌 쳇바퀴', 2, 2, { ...korean, fontSize: 12 }],
      ['한글과 영문 mix', 2, 24, { ...korean, fontSize: 14 }],
    ),
    'Korean, bold': write([
      '굵은 글자 Bold',
      2,
      16,
      styled({ fontWeight: 700 }, { ...korean, fontSize: 14 }),
    ]),
    headline: write(['Rag', 2, 2, { fontSize: 45 }]),
    display: write(['Rg', 2, -6, { fontSize: 57 }]),
    'display, larger': write(['Rg', -8, -20, { fontSize: 90 }]),
    'widened to bold': write(
      ['Synthetic', 2, 2, styled({ fontWeight: 700 }, { fontSize: 14 })],
      ['Bold 24', 2, 26, styled({ fontWeight: 700 }, { fontSize: 24 })],
    ),
    'leaning to italic': write(
      ['Synthetic', 2, 2, styled({ fontStyle: 'italic' }, { fontSize: 14 })],
      ['Italic 24', 2, 26, styled({ fontStyle: 'italic' }, { fontSize: 24 })],
    ),
    'bold and italic': write([
      'Both 24',
      2,
      16,
      styled({ fontWeight: 700, fontStyle: 'italic' }, { fontSize: 24 }),
    ]),
    stroked: write(
      ['Bo', 2, 0, styled({ foreground: stroke(red, 1).snapshot() }, { fontSize: 40 })],
      ['Bo', 50, 10, styled({ foreground: stroke(blue, 3).snapshot() }, { fontSize: 30 })],
    ),
    translucent: write([
      'Faint words',
      2,
      16,
      styled({ foreground: fill(0x801e88e5).snapshot() }, { fontSize: 16 }),
    ]),
    'widened and translucent': write([
      'Faint 24',
      2,
      16,
      styled({ fontWeight: 700, foreground: fill(0x801e88e5).snapshot() }, { fontSize: 24 }),
    ]),
    decorated: write(
      ['Under', 2, 2, styled({ decoration: 1, decorationColor: red }, { fontSize: 16 })],
      ['Through', 40, 2, styled({ decoration: 4 }, { fontSize: 14 })],
      [
        'Wavy',
        2,
        30,
        styled({ decoration: 1, decorationStyle: 'wavy', decorationColor: blue }, { fontSize: 16 }),
      ],
      ['Dots', 50, 30, styled({ decoration: 1, decorationStyle: 'dotted' }, { fontSize: 16 })],
    ),
    'sharp shadow': write([
      'Shade',
      2,
      12,
      styled(
        { shadows: [{ color: 0xa0e53935, offset: { x: 2, y: 2 }, blurSigma: 0 }] },
        { fontSize: 28 },
      ),
    ]),
    enlarged: inside((c) => c.scale(1.5, 1.5), write(['Scale', 2, 6, { fontSize: 14 }])),
    'clipped by a box': inside(
      (c) => c.clipRect(box(8.5, 8.5, 60, 24)),
      write(['Clipped', 2, 8, { fontSize: 24 }]),
    ),
  },
};
groups['text in ink'] = {
  once: true,
  ink: { light: 0xff1d1b20, dark: 0xffe6e0e9 },
  frames: Object.fromEntries(
    ['label', 'body', 'title', 'Korean', 'headline', 'widened to bold'].map((name) => [
      name,
      groups.text.frames[name],
    ]),
  ),
};
groups['turned text'] = {
  frames: {
    turned: inside(
      (c) => c.transform(turned(0.2, 48, 32)),
      write(['Turned', 12, 20, { fontSize: 18 }]),
    ),
    'a quarter': inside(
      (c) => c.transform(turned(Math.PI / 2, 48, 32)),
      write(['Down', 26, 20, { fontSize: 18 }]),
    ),
    stretched: inside((c) => c.scale(1.6, 1), write(['Wide', 4, 14, { fontSize: 20 }])),
    small: inside(
      (c) => c.transform(turned(-0.1, 48, 32)),
      write(['Turned small text', 4, 26, { fontSize: 11 }]),
    ),
  },
};
groups['text layers'] = {
  frames: {
    faded: Object.assign(
      (c, text) =>
        layer(c, null, fill(0x80000000), () =>
          write(['Faded', 2, 2, { fontSize: 22 }], ['words', 2, 30, { fontSize: 22 }])(c, text),
        ),
      { text: true },
    ),
    'soft shadow': write([
      'Shade',
      4,
      12,
      styled(
        { shadows: [{ color: 0xffe53935, offset: { x: 1, y: 2 }, blurSigma: 3 }] },
        { fontSize: 28 },
      ),
    ]),
    'two shadows': write([
      'Glow',
      8,
      14,
      styled(
        {
          shadows: [
            { color: 0xff1e88e5, offset: { x: 0, y: 0 }, blurSigma: 6 },
            { color: 0x80000000, offset: { x: 1, y: 1 }, blurSigma: 1 },
          ],
        },
        { fontSize: 26 },
      ),
    ]),
    'clipped round': inside(
      (c) => c.clipRRect(round(8, 10, 70, 30, 14)),
      write(['Clipped', 2, 8, { fontSize: 24 }]),
    ),
  },
};
groups.emoji = {
  frames: {
    small: write(['\u{1f600}\u{1f44d}\u{1f3fd}\u{2764}\u{fe0f}', 2, 16, { fontSize: 14 }]),
    large: write(['\u{1f600}\u{1f680}', 2, 4, { fontSize: 32 }]),
    'beside words': write(['Hi \u{1f600} there', 2, 16, { fontSize: 14 }]),
    'at parts of a pixel': write(['\u{1f600}', 4.3, 10.6, { fontSize: 24 }]),
    turned: inside(
      (c) => c.transform(turned(0.4, 48, 32)),
      write(['\u{1f600}', 32, 12, { fontSize: 28 }]),
    ),
    faded: write([
      '\u{1f600}\u{1f680}',
      2,
      10,
      styled({ foreground: fill(0x80000000).snapshot() }, { fontSize: 28 }),
    ]),
  },
};
/** Words of a paint with a blend mode, over two bands of color they blend with. */
const blendedWords = (blendMode, color = 0xff3f8fd0) =>
  Object.assign(
    (c, text) => {
      c.drawRect(box(0, 0, width, 30), fill(0xffd9a441));
      c.drawRect(box(0, 30, width, 34), fill(0xff5a4b8c));
      const blended = styled(
        { foreground: fill(color, { blendMode }).snapshot() },
        { fontSize: 22 },
      );
      write(['Blend', 4, 1, blended], ['words', 4, 32, blended])(c, text);
    },
    { text: true },
  );
groups['blended text'] = {
  frames: {
    // Modes palettev blends in a pass that reads what is under the words.
    'hard light': blendedWords('hardLight'),
    multiply: blendedWords('multiply'),
    overlay: blendedWords('overlay'),
    'half clear, hard light': blendedWords('hardLight', 0x80e0e0e0),
    // And modes of the GPU's blend stage.
    plus: blendedWords('plus'),
    screen: blendedWords('screen'),
  },
};
/** Letters of colored layers, one for each thing `fonts/color-layers.mjs` asks of a renderer. */
const layered = { font: 'Color Layers', fontSize: 30, color: 0xff6750a4 };
groups['color layers'] = {
  frames: {
    'flat, in the color of the text': write(['A', 4, 14, layered]),
    'line and circle gradients': write(['B', 4, 14, layered]),
    'sweep gradient': write(['C', 4, 14, layered]),
    'blended, in a clip': write(['D', 4, 14, layered]),
    'combined with what they cover': write(['E', 4, 14, layered]),
    'through a shape': write(['F', 4, 14, layered]),
    small: write(['ABCDEF', 2, 20, { ...layered, fontSize: 14 }]),
    turned: inside((c) => c.transform(turned(0.4, 48, 32)), write(['BD', 20, 12, layered])),
    faded: write([
      'AB',
      4,
      12,
      { ...styled({ foreground: fill(0x806750a4).snapshot() }), ...layered, color: undefined },
    ]),
  },
};

/** Shadows of other shapes than rectangles, circles and rounded rectangles are blurred. */
const apart = new Set(['star']);

const grounds = { light: 0xffffffff, dark: 0xff141218 };
/** Canvases that show the page: nothing drawn, and a clear with a translucent color. */
const seeThrough = { nothing: 0x00000000, translucent: 0x801e88e5 };
/** A column-major matrix that leans away from the viewer, about the middle of the canvas. */
const leaning = (x, y) => {
  // x' = x / w with w = 1 + px * (x - 48) + py * (y - 32), and the same for y.
  const w = 1 - x * 48 - y * 32;
  return [
    ...[1 + 48 * x, 32 * x, 0, x],
    ...[48 * y, 1 + 32 * y, 0, y],
    ...[0, 0, 1, 0],
    ...[48 * (w - 1), 32 * (w - 1), 0, w],
  ];
};
const inPerspective = (x, y, draw) => (c, text) => {
  c.transform(leaning(x, y));
  draw(c, text);
};
const swapped = [0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
// What palettev refuses, or composites in its own way, where Graphite does as Ganesh does.
groups.perspective = {
  only: 'graphite',
  frames: {
    shapes: inPerspective(0.004, 0.006, over),
    grid: inPerspective(-0.003, 0.005, (c) => {
      for (let line = 0; line <= 8; line++) {
        c.drawLine(at(line * 12, 0), at(line * 12, 64), stroke(blue, 1));
        c.drawLine(at(0, line * 8), at(96, line * 8), stroke(red, 0));
      }
    }),
    'rounded and turned': inPerspective(0.005, 0, (c) => {
      c.transform(turned(0.3, 48, 32));
      c.drawRRect(round(20, 14, 56, 36, 10), fill(green));
    }),
    clip: inPerspective(0.004, -0.004, (c) => {
      c.clipRRect(round(12, 8, 72, 48, 12));
      over(c);
    }),
    image: inPerspective(0.004, 0.004, (c) =>
      drawImageRect(c, 'squares', whole('squares'), box(16, 8, 64, 48)),
    ),
    text: inPerspective(0.003, 0.004, write(['Leaning text', 6, 20, { fontSize: 16 }])),
  },
};
groups['see-through'] = {
  only: 'graphite',
  grounds: seeThrough,
  frames: {
    shapes: over,
    'opacity layer': (c) => layer(c, null, fill(0x80000000), over),
    // The bounds of a layer are a hint, and its blend mode reaches what its content leaves.
    'layer replacing what it covers'(c) {
      c.drawRect(box(0, 0, 96, 64), fill(red));
      layer(c, box(24, 16, 32, 32), new Paint({ blendMode: 'src' }), () =>
        c.drawRect(box(32, 24, 16, 16), fill(blue)),
      );
    },
    cleared(c) {
      over(c);
      c.drawRect(box(30, 10, 30, 30), new Paint({ blendMode: 'clear' }));
    },
    // The filtered backdrop lies over the backdrop itself.
    'filtered backdrop'(c) {
      c.drawRect(box(0, 0, 60, 20), fill(0x800000ff));
      c.drawRect(box(0, 20, 60, 20), fill(0xff00ff00));
      c.saveBackdropFilter(new Paint({ imageFilter: ColorFilter.matrix(swapped) }));
      c.restore();
    },
    'blurred backdrop'(c) {
      over(c);
      c.clipRect(box(20, 10, 50, 40));
      c.saveBackdropFilter(new Paint({ imageFilter: ImageFilter.blur({ sigmaX: 4, sigmaY: 4 }) }));
      c.restore();
    },
  },
};
/** What a blur reads: edges along both axes and a slope, and a fine grid that aliases early. */
const blurInput = (c) => {
  tiles(c);
  c.drawPath(wave(4, 6, 88, 44), fill(0xc0ffffff));
  for (let line = 0; line < 12; line++)
    c.drawRect(box(50 + line * 4, 0, 2, 26), fill(line % 3 ? 0xff000000 : 0xffffffff));
};
/** Filters what lies under `bounds`, then again turned and scaled where `matrix` is given. */
const blurredBy = (imageFilter, matrix) => (c) => {
  blurInput(c);
  clipped(
    c,
    () => matrix && c.transform(matrix),
    () => {
      c.saveBackdropFilter(new Paint({ imageFilter }));
      c.restore();
    },
  );
};
const ramp = (bounds, startSigma, endSigma, axis, quality) =>
  ImageFilter.variableBlur({ bounds, startSigma, endSigma, axis, quality });
const middle = box(10, 6, 70, 50);
// Past the left and the lower side of the canvas.
const pastSides = box(-8, 22, 78, 50);
const blurQualities = ['full', 'adaptive', 'fastAdaptive', 'quarter', 'dualKawase'];
const tilted = turned(0.35, 48, 32, 1.2, 1.2);
/** The bounded blurs of a backdrop. Each quality of a ramp covers its levels at both ratios. */
groups['bounded blurs'] = {
  repeat: true,
  frames: {
    even: blurredBy(ImageFilter.blur({ sigmaX: 3, sigmaY: 2, bounds: middle })),
    'ramp down': blurredBy(ramp(middle, 0, 5, 'vertical')),
    'ramp across, reversed, past the sides': blurredBy(ramp(pastSides, 4, 0, 'horizontal')),
  },
};
groups['variable blurs'] = {
  repeat: true,
  frames: Object.fromEntries(
    blurQualities.flatMap((quality) => [
      [quality + ' down', blurredBy(ramp(middle, 0, 9, 'vertical', quality))],
      [quality + ' down, weak', blurredBy(ramp(middle, 1.5, 0.5, 'vertical', quality))],
      [
        quality + ' across, reversed, past the sides',
        blurredBy(ramp(pastSides, 7, 0, 'horizontal', quality)),
      ],
    ]),
  ),
};
// palettev refuses an effect under a rotation.
groups['turned blurs'] = {
  only: 'graphite',
  repeat: true,
  frames: Object.fromEntries(
    [undefined, ...blurQualities].map((quality) => [
      quality ?? 'ramp of 25 taps',
      blurredBy(ramp(box(24, 14, 44, 34), 6, 1, 'vertical', quality), tilted),
    ]),
  ),
};
let sequence = 0;
/** One frame at a whole and at a fractional pixel ratio needs a canvas of each size. */
function sized(scale) {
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
  const canvas = () =>
    Object.assign(document.createElement('canvas'), {
      width: metrics.physicalWidth,
      height: metrics.physicalHeight,
    });
  return { metrics, canvas };
}

function record(metrics, draw, ground, text) {
  const canvas = new Canvas();
  draw(canvas, text);
  return freezeFrame({ owner, sequence: ++sequence, metrics }, [
    { op: 'clear', color: ground },
    ...canvas.commands,
  ]);
}

const copy = document.createElement('canvas');
const context = copy.getContext('2d', { willReadFrequently: true });
function read(canvas) {
  if (copy.width !== canvas.width || copy.height !== canvas.height)
    [copy.width, copy.height] = [canvas.width, canvas.height];
  context.clearRect(0, 0, copy.width, copy.height);
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, copy.width, copy.height);
}

const fontFiles = {
  Roboto: '/sample/urivf-testbed-app-3/assets/fonts/Roboto-regular.ttf',
  'Noto Sans KR': '/Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf',
  'Noto Color Emoji': '/Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoColorEmoji.ttf',
  'Color Layers': '/Urivf/tests/fonts/ColorLayers.ttf',
};
const fonts = {};
for (const [family, file] of Object.entries(fontFiles))
  fonts[family] = new Uint8Array(await (await fetch(file)).arrayBuffer());

/** Lays text out with one renderer's own service, each text once. */
function layouts(service) {
  const registry = new ResourceRegistry();
  service.bind(registry);
  const ids = Object.fromEntries(
    Object.entries(fonts).map(([family, bytes]) => [family, service.registerFont(family, bytes)]),
  );
  const kept = new Map();
  return (color) =>
    (content, { font = 'Roboto', ...options } = {}) => {
      const input = {
        text: content,
        width: 400,
        font: ids[font],
        fontSize: 16,
        color,
        locale: 'en',
        direction: 'ltr',
        scale: 1,
        ...options,
      };
      const key = JSON.stringify(input);
      if (!kept.has(key)) kept.set(key, service.layout(input).resource);
      return kept.get(key);
    };
}

/** Draws with CanvasKit as the Ganesh profile does: its surface, its replay. */
function ganesh(ck, canvas, library) {
  const handle = ck.GetWebGLContext(canvas, {
    majorVersion: 2,
    alpha: 1,
    antialias: 0,
    stencil: 8,
    preserveDrawingBuffer: 1,
  });
  const gpu = ck.MakeWebGLContext(handle);
  const srgb = ck.ColorSpace.SRGB;
  const surface = ck.MakeOnScreenGLSurface(gpu, canvas.width, canvas.height, srgb);
  const pictures = new Map();
  for (const [id, { width, height, pixels }] of Object.entries(images))
    pictures.set(
      resourceKey(resource(id)),
      ck.MakeImage(
        {
          width,
          height,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Premul,
          colorSpace: srgb,
        },
        pixels,
        width * 4,
      ),
    );
  const replay = new WebSkiaReplay(
    ck,
    {
      image: (key) => pictures.get(key),
      paragraph: (key) => library.paragraphs.get(key),
      picture() {
        throw new Error('no pictures');
      },
    },
    createRuntimeShaderCache(ck),
  );
  return (frame, scale) => {
    replay.draw(surface.getCanvas(), frame, scale, undefined, surface);
    surface.flush();
    return read(canvas);
  };
}

/** Render passes begun on WebGPU since it was last set. */
let begun = 0;
const { beginRenderPass } = GPUCommandEncoder.prototype;
GPUCommandEncoder.prototype.beginRenderPass = function (...parameters) {
  begun++;
  return beginRenderPass.apply(this, parameters);
};

/** Programs compiled and data read back to the CPU since it was last set, on either API. */
let costs = { programs: 0, reads: 0 };
for (const [{ prototype }, methods] of [
  [
    GPUDevice,
    {
      createShaderModule: 'programs',
      createRenderPipeline: 'programs',
      createRenderPipelineAsync: 'programs',
    },
  ],
  [
    WebGL2RenderingContext,
    { linkProgram: 'programs', readPixels: 'reads', getBufferSubData: 'reads' },
  ],
  [GPUBuffer, { mapAsync: 'reads' }],
])
  for (const [name, cost] of Object.entries(methods)) {
    const method = prototype[name];
    prototype[name] = function (...parameters) {
      // Uploads map buffers too, to write.
      if (name !== 'mapAsync' || parameters[0] === GPUMapMode.READ) costs[cost]++;
      return method.apply(this, parameters);
    };
  }

/** The renderers compared with Ganesh: where the runtime of each is, and the APIs it draws with. */
const renderers = {
  palettev: {
    engine: palettev,
    root: '/Urivf/engine/palettev-web/dist/runtime/',
    load: loadPalettev,
    apis: ['webgpu', 'webgl2'],
  },
  graphite: {
    engine: graphite,
    root: '/Urivf/engine/graphite-web/runtime/',
    load: loadGraphite,
    apis: ['webgpu'],
  },
};

/** The identities of the programs every surface holds. */
const builtins = new Map(builtinEffectPrograms.map(([id, program]) => [program, id]));

async function opened(engine, runtime, api, canvas, service) {
  const surface = await runtime.open(canvas, api, owner);
  for (const [id, program] of builtinEffectPrograms)
    surface.registerProgram(id, JSON.parse(program));
  // The effects of apps get the next identities as frames name them, as a view gives them.
  const apps = new Map();
  const programs = (gpu) => {
    const builtin = builtins.get(gpu);
    if (builtin !== undefined) return builtin;
    if (!apps.has(gpu)) {
      apps.set(gpu, 16 + apps.size);
      surface.registerProgram(apps.get(gpu), JSON.parse(gpu), gpu);
    }
    return apps.get(gpu);
  };
  const ids = Object.keys(images);
  for (const [index, { width, height, pixels }] of Object.values(images).entries())
    surface.registerImage(index + 1, 1, width, height, pixels);
  const paragraphs = new Map();
  const resolve = (resource) => {
    const image = ids.indexOf(resource.id) + 1;
    if (image) return { id: image, generation: 1 };
    if (!paragraphs.has(resource.id)) {
      const id = 100 + paragraphs.size;
      const { resources, stored } = service.source(resource);
      surface.registerStoredParagraph(id, 1, resources, stored);
      paragraphs.set(resource.id, id);
    }
    return { id: paragraphs.get(resource.id), generation: 1 };
  };
  const { width: right, height: bottom } = canvas;
  return {
    surface,
    draw(frame, scale) {
      const bytes = encodeFrame(frame, resolve, { format: 'web', sksl: engine.sksl, programs });
      const target = { width: right, height: bottom, scale, left: 0, right, bottom };
      begun = 0;
      const { passes } = surface.submit(bytes, target);
      const rendered = begun;
      const pixels = read(canvas);
      surface.poll();
      return { passes, rendered, pixels };
    },
  };
}

/**
 * The largest channel difference, the pixels past 8 and 32 of it, and the mean. Colors count as
 * premultiplied: where little is drawn, straight ones are mostly rounding.
 */
function difference(a, b) {
  let [max, past8, past32, sum] = [0, 0, 0, 0];
  for (let at = 0; at < a.data.length; at += 4) {
    const alphas = [a.data[at + 3], b.data[at + 3]];
    let most = Math.abs(alphas[0] - alphas[1]);
    sum += most;
    for (let channel = 0; channel < 3; channel++) {
      const by =
        Math.abs(a.data[at + channel] * alphas[0] - b.data[at + channel] * alphas[1]) / 255;
      if (by > most) most = by;
      sum += by;
    }
    if (most > max) max = most;
    if (most > 8) past8++;
    if (most > 32) past32++;
  }
  return { max: Math.round(max), past8, past32, mean: sum / a.data.length };
}

function url({ data, width, height }) {
  copy.width = width;
  copy.height = height;
  context.putImageData(new ImageData(data, width, height), 0, 0);
  return copy.toDataURL('image/png');
}

const parameters = new URL(location.href).searchParams;
const wanted = parameters.get('group');
const results = { frames: [], images: {} };

// Non-symmetric columns catch a transpose. Quarter opacity also distinguishes
// original/filtered child order. Compare each renderer to known colors so two
// identical pass-throughs cannot pass the cross-renderer comparison.
function generatedEffects(source) {
  return {
    only: 'graphite',
    frames: {
      'matrix and two-child mix'(c) {
        c.drawRect(box(0, 0, width, height), fill(0xffffffff));
        c.drawRect(box(0, 32, width, 32), fill(0xffff0000));
        for (const [index, alpha] of [0, 64, 255].entries()) {
          const bounds = box(index * 32, 0, 32, height);
          const imageFilter = ImageFilter.shader(
            { source, uniforms: [0, 0.75, 0.25, 0, 0.5] },
            { bounds },
          );
          c.saveBackdropFilter(new Paint({ color: alpha * 0x1000000, imageFilter }));
          c.restore();
        }
      },
    },
    check(image, scale) {
      for (const [index, alpha] of [0, 64, 255].entries()) {
        for (const [row, original, filtered] of [
          [16, [255, 255, 255], [64, 128, 191]],
          [48, [255, 0, 0], [0, 0, 191]],
        ]) {
          const offset =
            4 * (Math.floor(row * scale) * image.width + Math.floor((16 + index * 32) * scale));
          const pixel = image.data.slice(offset, offset + 4);
          const expected = original.map((v, i) => v + ((filtered[i] - v) * alpha) / 255);
          if (pixel[3] !== 255 || expected.some((v, i) => Math.abs(pixel[i] - v) > 2))
            throw new Error(`alpha ${alpha}, row ${row}: got ${pixel}, expected ${expected}`);
        }
      }
    },
  };
}

/**
 * How much lighter one picture is than the other where they differ by more than the rounding of
 * a blend, as the mean of all channels. Light at other places cancels out; more or less does not.
 */
function lighter(one, other) {
  let sum = 0;
  for (let at = 0; at < one.data.length; at++) {
    const by = one.data[at] - other.data[at];
    if (Math.abs(by) > 2) sum += by;
  }
  return sum / one.data.length;
}

/**
 * Material's splash at the times the widget test holds it to: one WGSL source as SkSL in Ganesh
 * and Graphite, and as a pass of its own in palettev.
 *
 * The wave is the same in all. Where each sparkle falls is not: its noise multiplies the point
 * until the last bits of a float decide, and no two of the four compile to the same rounding.
 * With sparkles the frames are held to as much light as Ganesh gives them, which is 0.1 of a
 * level apart at most, and to loose bounds of what differs.
 */
function inkSparkle(effect, { frames }, sparkles) {
  return {
    repeat: true,
    frames: Object.fromEntries(
      frames.map(({ at, uniforms }) => {
        const floats = sparkles ? uniforms : uniforms.with(5, 0);
        const paint = () => shade(new RuntimeShader(effect, floats));
        return [`${at} ms`, (c) => c.drawRect(box(0, 0, width, height), paint())];
      }),
    ),
    check(image, _scale, ganesh) {
      if (!sparkles || !ganesh) return;
      const by = lighter(image, ganesh);
      if (Math.abs(by) > 0.25) throw new Error(`The sparkles are lighter by ${by.toFixed(2)}`);
    },
  };
}

try {
  const ck = await CanvasKitInit({ locateFile: (file) => '/canvaskit/' + file });
  const renderer = parameters.get('renderer') ?? 'palettev';
  if (!wanted || wanted === 'ink wave' || wanted === 'ink sparkle') {
    const [{ default: effect }, { sparkle }] = await Promise.all([
      import('/packages/material/dist/effects/ink-sparkle.effect.js'),
      import('/packages/material/test/ink-sparkle-frames.mjs'),
    ]);
    if (sparkle.width !== width || sparkle.height !== height)
      throw new Error('The recorded splash is of another size than the frames here');
    groups['ink wave'] = inkSparkle(effect, sparkle, false);
    groups['ink sparkle'] = inkSparkle(effect, sparkle, true);
  }
  if (renderer === 'graphite' && (!wanted || wanted === 'generated effects')) {
    const probe = await (await fetch('/effects/probe.json')).json();
    groups['generated effects'] = generatedEffects(probe.skia.source);
  }
  const { engine, load, apis, ...place } = renderers[renderer];
  const root = new URL(place.root, location.href);
  const manifest = await (await fetch(new URL('manifest.json', root))).json();
  const runtime = await load(root, manifest);
  const library = new WebSkiaLibrary(ck, () => document.createElement('canvas'), owner);
  const viewResources = new EngineViewResources(engine, owner, () =>
    runtime.openResources(engine.textInkOwner),
  );
  const service = new EngineTextService(engine, owner, viewResources.shared, (image) =>
    viewResources.storedImage(image),
  );
  const texts = { ganesh: layouts(library), own: layouts(service) };
  const scales = parameters.has('scales')
    ? parameters.get('scales').split(',').map(Number)
    : [2, 1.25];
  for (const scale of scales) {
    const { metrics, canvas } = sized(scale);
    const reference = ganesh(ck, canvas(), library);
    const surfaces = [];
    for (const api of apis)
      surfaces.push({ api, ...(await opened(engine, runtime, api, canvas(), service)) });
    for (const [group, details] of Object.entries(groups)) {
      const { once, only, ink = plainInk, frames, grounds: behind = grounds } = details;
      if ((wanted && group !== wanted) || (only && only !== renderer)) continue;
      for (const [name, draw] of Object.entries(frames))
        for (const [ground, color] of Object.entries(behind)) {
          const entry = { group, name, ground, scale, once: Boolean(once) && !apart.has(name) };
          results.frames.push(entry);
          try {
            // Each renderer lays text out itself, so its frame names layouts of its own.
            const expected = reference(
              record(metrics, draw, color, texts.ganesh(ink[ground] ?? ink.light)),
              scale,
            );
            const frame = record(metrics, draw, color, texts.own(ink[ground] ?? ink.light));
            const drawn = surfaces.map((surface) => surface.draw(frame, scale));
            if (details.repeat) {
              // The same frame once more, for which everything is compiled already.
              costs = { programs: 0, reads: 0 };
              const layout = texts.ganesh(ink[ground] ?? ink.light);
              reference(record(metrics, draw, color, layout), scale);
              for (const surface of surfaces) surface.draw(frame, scale);
              entry.again = { ...costs };
            }
            details.check?.(expected, scale);
            for (const { pixels } of drawn) details.check?.(pixels, scale, expected);
            entry.passes = drawn.map(({ passes }) => passes);
            // What the browser was asked for, which counts the passes inside the renderer too.
            entry.rendered = drawn[0].rendered;
            entry.by = Object.fromEntries(
              surfaces.map(({ api }, index) => [api, difference(expected, drawn[index].pixels)]),
            );
            if (drawn.length > 1) entry.apis = difference(drawn[0].pixels, drawn[1].pixels).max;
            if (parameters.has('images'))
              results.images[`${group} ${name} ${ground} ${scale}`] = [
                url(expected),
                ...drawn.map(({ pixels }) => url(pixels)),
              ];
          } catch (error) {
            entry.error = `${error?.stage ?? ''} ${error?.message ?? error}`;
          }
        }
    }
    for (const { surface } of surfaces) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      surface.poll();
      results.fault ??= surface.takeFault();
      surface.dispose();
    }
  }
} catch (error) {
  results.error = `${error?.stage ?? ''} ${error?.stack ?? error}`;
}
window.ganeshResults = results;
