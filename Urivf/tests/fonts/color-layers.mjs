// Makes `ColorLayers.ttf`: a font whose letters are colored layers of a square, a disc and a
// triangle, one letter for each thing the `COLR` table can ask of a renderer.
//
//   node Urivf/tests/fonts/color-layers.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const u8 = (...values) => values.map((value) => value & 0xff);
const u16 = (...values) => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const u24 = (value) => [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
const u32 = (...values) =>
  values.flatMap((value) => [...u16(value >>> 16), ...u16(value & 0xffff)]);
/** Numbers of -2 to 2 in 16 bits, and others in 32. */
const small = (...values) => u16(...values.map((value) => Math.round(value * 16384)));
const fixed = (...values) => u32(...values.map((value) => Math.round(value * 65536) >>> 0));

const EM = 1000;
const TEXT_COLOR = 0xffff;
const [RED, YELLOW, BLUE, GREEN, WHITE] = [0, 1, 2, 3, 4];
const palette = [
  [0xe5, 0x39, 0x35, 0xff],
  [0xfd, 0xd8, 0x35, 0xff],
  [0x1e, 0x88, 0xe5, 0xff],
  [0x43, 0xa0, 0x47, 0x80],
  [0xff, 0xff, 0xff, 0xff],
];

// Shapes: contours of `[x, y, on the curve]`.
const disc = (x, y, r) => {
  const k = r * Math.tan(Math.PI / 8);
  const at = (dx, dy, on) => [Math.round(x + dx), Math.round(y + dy), on];
  return [
    [at(r, 0, true), at(r, -k, false), at(k, -r, false), at(0, -r, true)],
    [at(-k, -r, false), at(-r, -k, false), at(-r, 0, true)],
    [at(-r, k, false), at(-k, r, false), at(0, r, true), at(k, r, false), at(r, k, false)],
  ].flat();
};
const corners = (...points) => points.map(([x, y]) => [x, y, true]);
const [SQUARE, DISC, TRIANGLE] = [1, 2, 3];
const shapes = {
  [SQUARE]: [corners([100, 0], [100, 700], [800, 700], [800, 0])],
  [DISC]: [disc(450, 350, 300)],
  [TRIANGLE]: [corners([150, 0], [450, 650], [750, 0])],
};

// Paints. A paint names the ones inside it by their distance from its own start.
const paint = (parts, ...inside) => {
  const size = parts.reduce((sum, part) => sum + (part === null ? 3 : part.length), 0);
  let at = size;
  const starts = inside.map((bytes) => {
    const start = at;
    at += bytes.length;
    return start;
  });
  return [...parts.flatMap((part) => part ?? u24(starts.shift())), ...inside.flat()];
};
const solid = (color, alpha = 1) => paint([u8(2), u16(color), small(alpha)]);
const [PAD, REPEAT, REFLECT] = [0, 1, 2];
const line = (extend, ...stops) => [
  ...u8(extend),
  ...u16(stops.length),
  ...stops.flatMap(([at, color, alpha = 1]) => [...small(at), ...u16(color), ...small(alpha)]),
];
const linear = (from, to, colors) => {
  // The third point turns the bands; straight across them it changes nothing.
  const across = [from[0] - (to[1] - from[1]), from[1] + (to[0] - from[0])];
  return paint([u8(4), null, u16(...from, ...to, ...across)], colors);
};
const radial = (from, r0, to, r1, colors) =>
  paint([u8(6), null, u16(...from, r0, ...to, r1)], colors);
const sweep = (center, start, end, colors) =>
  paint([u8(8), null, u16(...center), small(start / 180 - 1, end / 180 - 1)], colors);
const shape = (glyph, inside) => paint([u8(10), null, u16(glyph)], inside);
const transform = (matrix, inside) => paint([u8(12), null, null], inside, fixed(...matrix));
const turn = (degrees, center, inside) =>
  paint([u8(26), null, small(degrees / 180), u16(...center)], inside);
const [SRC_IN, SRC_OUT, XOR, MULTIPLY] = [5, 7, 11, 23];
const composite = (mode, source, backdrop) =>
  paint([u8(32), null, u8(mode), null], source, backdrop);

/** Glyphs from the first letter on: `layers` of the older kind, or the paints of the newer. */
const letters = {
  A: {
    layers: [
      [SQUARE, RED],
      [DISC, TEXT_COLOR],
      [TRIANGLE, GREEN],
    ],
  },
  B: {
    paints: [
      shape(SQUARE, linear([100, 0], [800, 700], line(PAD, [0, RED], [0.5, YELLOW], [1, BLUE]))),
      shape(DISC, radial([350, 450], 0, [450, 350], 300, line(PAD, [0, WHITE], [1, BLUE, 0.5]))),
    ],
  },
  C: {
    paints: [
      shape(DISC, sweep([450, 350], 45, 315, line(PAD, [0, RED], [0.5, YELLOW], [1, BLUE]))),
    ],
  },
  D: {
    paints: [
      composite(SRC_IN, shape(DISC, solid(RED)), shape(TRIANGLE, solid(BLUE))),
      composite(
        MULTIPLY,
        shape(TRIANGLE, solid(YELLOW)),
        turn(30, [450, 350], shape(SQUARE, solid(BLUE, 0.75))),
      ),
    ],
    clip: [100, 0, 800, 600],
  },
  E: {
    paints: [
      composite(XOR, shape(DISC, solid(TEXT_COLOR)), shape(SQUARE, solid(RED))),
      composite(SRC_OUT, shape(SQUARE, solid(GREEN)), shape(DISC, solid(BLUE))),
    ],
  },
  // A picture of shapes seen through a shape, which no single fill draws.
  F: {
    paints: [shape(DISC, transform([0.6, 0.2, -0.2, 0.6, 250, 50], paint([u8(1, 2), u32(0)])))],
  },
  G: {
    paints: [
      shape(SQUARE, linear([200, 0], [350, 0], line(REPEAT, [0, RED], [1, YELLOW]))),
      shape(DISC, radial([450, 350], 0, [450, 350], 100, line(REFLECT, [0, WHITE], [1, BLUE]))),
    ],
  },
};
const names = Object.keys(letters);
const FIRST = 4;
const count = FIRST + names.length;

/** Joins blocks after a head that names where each starts. */
function indexed(head, blocks) {
  let at = head(blocks.map(() => 0)).length;
  const starts = blocks.map((block) => {
    const start = at;
    at += block.length;
    return start;
  });
  return [...head(starts), ...blocks.flat()];
}

function colr() {
  const older = names.filter((name) => letters[name].layers);
  let first = 0;
  const bases = older.flatMap((name) => {
    const { layers } = letters[name];
    first += layers.length;
    return u16(FIRST + names.indexOf(name), first - layers.length, layers.length);
  });
  const layers = older.flatMap((name) => letters[name].layers.flatMap((layer) => u16(...layer)));
  const newer = names.filter((name) => letters[name].paints);
  const list = [];
  const roots = newer.map((name) => {
    const { paints } = letters[name];
    if (paints.length === 1) return paints[0];
    list.push(...paints);
    return paint([u8(1, paints.length), u32(list.length - paints.length)]);
  });
  const glyphs = indexed(
    (starts) => [
      ...u32(newer.length),
      ...newer.flatMap((name, i) => [...u16(FIRST + names.indexOf(name)), ...u32(starts[i])]),
    ],
    roots,
  );
  const shared = indexed((starts) => [...u32(list.length), ...u32(...starts)], list);
  const clipped = newer.filter((name) => letters[name].clip);
  const clips = indexed(
    (starts) => [
      ...u8(1),
      ...u32(clipped.length),
      ...clipped.flatMap((name, i) => {
        const glyph = FIRST + names.indexOf(name);
        return [...u16(glyph, glyph), ...u24(starts[i])];
      }),
    ],
    clipped.map((name) => [...u8(1), ...u16(...letters[name].clip)]),
  );
  return indexed(
    ([bases, layerRecords, glyphList, layerList, clipList]) => [
      ...u16(1, older.length),
      ...u32(bases, layerRecords),
      ...u16(layers.length / 4),
      ...u32(glyphList, layerList, clipList, 0, 0),
    ],
    [bases, layers, glyphs, shared, clips],
  );
}

function outline(contours) {
  const points = contours.flat();
  const bounds = [0, 1].map((axis) => points.map((point) => point[axis]));
  const box = [
    Math.min(...bounds[0]),
    Math.min(...bounds[1]),
    Math.max(...bounds[0]),
    Math.max(...bounds[1]),
  ];
  let end = -1;
  const steps = (axis) =>
    points.flatMap((point, i) => u16(point[axis] - (i ? points[i - 1][axis] : 0)));
  const bytes = [
    ...u16(contours.length, ...box),
    ...u16(...contours.map((contour) => (end += contour.length))),
    ...u16(0),
    ...points.flatMap(([, , on]) => u8(on ? 1 : 0)),
    ...steps(0),
    ...steps(1),
  ];
  while (bytes.length % 4) bytes.push(0);
  return bytes;
}

export function colorFont() {
  const glyphs = Array.from({ length: count }, (_, id) => (shapes[id] ? outline(shapes[id]) : []));
  let end = 0;
  const loca = [0, ...glyphs.map((glyph) => (end += glyph.length))];
  // Glyph ids of the letters follow one another, as their codes do.
  const segments = [['A'.charCodeAt(0), names.length, FIRST]];
  const cmap = [
    ...u16(0, 1, 3, 1),
    ...u32(12),
    ...u16(4, 32, 0, 4, 4, 1, 0),
    ...u16(segments[0][0] + names.length - 1, 0xffff, 0),
    ...u16(segments[0][0], 0xffff),
    ...u16(FIRST - segments[0][0], 1),
    ...u16(0, 0),
  ];
  const text = (value) => [...value].flatMap((letter) => u16(letter.charCodeAt(0)));
  const strings = { 1: 'Color Layers', 2: 'Regular', 4: 'Color Layers', 6: 'ColorLayers' };
  let start = 0;
  const records = Object.entries(strings).flatMap(([id, value]) => {
    start += value.length * 2;
    return u16(3, 1, 0x409, Number(id), value.length * 2, start - value.length * 2);
  });
  const tables = {
    COLR: colr(),
    CPAL: [
      ...u16(0, palette.length, 1, palette.length),
      ...u32(14),
      ...u16(0),
      ...palette.flatMap(([r, g, b, a]) => u8(b, g, r, a)),
    ],
    'OS/2': [
      ...u16(4, 900, 400, 5, 0, 650, 700, 0, 140, 650, 700, 0, 480, 50, 260, 0),
      ...Array(10).fill(0),
      ...u32(1, 0, 0, 0),
      ...[...'URVF'].map((letter) => letter.charCodeAt(0)),
      ...u16(0x40, 65, 65 + names.length - 1, 800, -200, 0, 800, 200),
      ...u32(1, 0),
      ...u16(500, 700, 0, 32, 1),
    ],
    cmap,
    glyf: glyphs.flat(),
    head: [
      ...u32(0x10000, 0x10000, 0, 0x5f0f3cf5),
      ...u16(3, EM),
      ...Array(16).fill(0),
      ...u16(0, 0, 1000, 800, 0, 8, 2, 1, 0),
    ],
    hhea: [...u32(0x10000), ...u16(800, -200, 0, 1000, 0, 0, 1000, 1, ...Array(7).fill(0), 1)],
    // Rasterizers move an outline to its side bearing.
    hmtx: glyphs.flatMap((_, id) => {
      const left = Math.min(...(shapes[id]?.flat() ?? [[0]]).map(([x]) => x));
      return id ? u16(left) : u16(900, 0);
    }),
    loca: u32(...loca),
    maxp: [...u32(0x10000), ...u16(count, 16, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)],
    name: [
      ...u16(0, Object.keys(strings).length, 6 + records.length),
      ...records,
      ...Object.values(strings).flatMap(text),
    ],
    post: [...u32(0x30000, 0), ...u16(-100, 50), ...u32(0, 0, 0, 0, 0)],
  };
  const tags = Object.keys(tables).sort();
  const padded = (bytes) => [...bytes, ...Array((4 - (bytes.length % 4)) % 4).fill(0)];
  const sum = (bytes) => {
    let total = 0;
    const whole = padded(bytes);
    for (let i = 0; i < whole.length; i += 4)
      total =
        (total + whole[i] * 2 ** 24 + (whole[i + 1] << 16) + (whole[i + 2] << 8) + whole[i + 3]) >>>
        0;
    return total;
  };
  const power = Math.floor(Math.log2(tags.length));
  const font = indexed(
    (starts) => [
      ...u32(0x10000),
      ...u16(tags.length, 16 << power, power, tags.length * 16 - (16 << power)),
      ...tags.flatMap((tag, i) => [
        ...[...tag].map((letter) => letter.charCodeAt(0)),
        ...u32(sum(tables[tag]), starts[i], tables[tag].length),
      ]),
    ],
    tags.map((tag) => padded(tables[tag])),
  );
  return Uint8Array.from(font);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  fs.writeFileSync(new URL('ColorLayers.ttf', import.meta.url), colorFont());
