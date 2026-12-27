// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { PlatformViewRegistry } from '@urivf/core/hosting/platform-views';
import { freezePaint } from '@urivf/core/ui/paint';
import {
  foregroundShapes,
  holesIn,
  maxNativeShapes,
  opaqueCovers,
  uncovered,
} from '../dist/backends/browser/native-foreground-shapes.js';
import { NativePlatformViews } from '../dist/backends/browser/native-platform-views.js';

const paint = (values) =>
  freezePaint({
    color: 0xff000000,
    blendMode: 'srcOver',
    style: 'fill',
    isAntiAlias: true,
    strokeWidth: 0,
    strokeCap: 'butt',
    strokeJoin: 'miter',
    strokeMiterLimit: 4,
    ...values,
  });
const clear = { op: 'clear', color: 0 };
const screen = { x: 0, y: 0, width: 200, height: 200 };
const text = { op: 'paragraph', resource: { id: 'p', generation: 1 }, x: 0, y: 0 };
const noPictures = () => undefined;

test('a foreground becomes rows the host canvas replays', () => {
  const rounded = { values: [10, 10, 50, 30, 4, 4, 0, 0, 4, 4, 0, 0] };
  const shapes = foregroundShapes(
    [
      clear,
      { op: 'save' },
      { op: 'transform', matrix: [1, 0, 0, 1, 5, 7] },
      { op: 'clip', rect: { x: 0, y: 0, width: 100, height: 100 } },
      { op: 'rect', rect: { x: 1, y: 2, width: 30, height: 40 }, color: 0x80112233 },
      { op: 'rect', rect: { x: 1, y: 2, width: 30, height: 40 }, color: 0x00112233 },
      { op: 'rect', rect: { x: 150, y: 150, width: 10, height: 10 }, color: 0xff112233 },
      {
        op: 'drawRRect',
        rrect: rounded,
        paint: paint({ color: 0xff445566, style: 'stroke', strokeWidth: 2, strokeJoin: 'round' }),
      },
      { op: 'clipRect', rect: screen, clipOp: 'intersect', doAntiAlias: true },
      {
        op: 'drawLine',
        from: { x: 0, y: 0 },
        to: { x: 20, y: 0 },
        paint: paint({
          color: 0xffffffff,
          strokeWidth: 3,
          strokeCap: 'square',
          isAntiAlias: false,
        }),
      },
      { op: 'restore' },
      { op: 'rrect', rect: { x: 0, y: 0, width: 8, height: 8 }, radius: 2, color: 0xff000001 },
    ],
    screen,
    2,
  );
  assert.deepEqual(shapes, [
    ['c', 5, 7, 100, 100, 0],
    ['r', 6, 9, 30, 40, 0x80112233, 32, 0, 0],
    // The transparent rectangle and the one outside the clip are left out.
    ['o', 15, 17, 40, 20, 0xff445566, 1 | (1 << 3) | 32, 2, 4, 4, 4, 0, 0, 4, 4, 0, 0],
    ['c', 5, 7, 100, 100, 1],
    ['l', 5, 7, 25, 7, 0xffffffff, 2 << 1, 3, 4],
    ['c', 0, 0, 200, 200, 0],
    ['o', 0, 0, 8, 8, 0xff000001, 32, 0, 0, 2, 2, 2, 2, 2, 2, 2, 2],
  ]);
});

test('a foreground the host canvas cannot draw is refused, unless no pixel shows it', () => {
  const visible = (commands) => foregroundShapes([clear, ...commands], screen, 2);
  assert.equal(visible([text]), undefined);
  assert.equal(
    visible([{ op: 'image', resource: { id: 'i', generation: 1 }, rect: screen }]),
    undefined,
  );
  assert.equal(visible([{ op: 'transform', matrix: [2, 0, 0, 2, 0, 0] }]), undefined);
  assert.equal(
    visible([{ op: 'drawRect', rect: screen, paint: paint({ blendMode: 'multiply' }) }]),
    undefined,
  );
  assert.equal(
    visible([{ op: 'clipRect', rect: screen, clipOp: 'difference', doAntiAlias: false }]),
    undefined,
  );
  // A hard clip between two pixel centers draws nothing, whatever is below it.
  const sliver = { op: 'clip', rect: { x: 10, y: 10.26, width: 50, height: 0.2 } };
  assert.deepEqual(
    visible([
      { op: 'save' },
      sliver,
      text,
      { op: 'saveLayer', bounds: null, paint: paint({}) },
      { op: 'transform', matrix: [2, 0, 0, 2, 0, 0] },
      { op: 'restore' },
      { op: 'restore' },
      { op: 'rect', rect: { x: 0, y: 0, width: 4, height: 4 }, color: 0xffffffff },
    ]),
    [
      ['c', 0, 0, 200, 200, 0],
      ['r', 0, 0, 4, 4, 0xffffffff, 32, 0, 0],
    ],
  );
  const many = (count) =>
    visible(
      Array.from({ length: count }, (_, at) => ({
        op: 'rect',
        rect: { x: at, y: 0, width: 1, height: 1 },
        color: 0xffffffff,
      })),
    );
  assert.equal(many(maxNativeShapes).length, maxNativeShapes + 1);
  assert.equal(many(maxNativeShapes + 1), undefined);
});

test('only an opaque rectangle under translations and rectangular clips is a cover', () => {
  const rect = { x: 10, y: 10, width: 20, height: 20 };
  const covers = (commands, scale = 1) => opaqueCovers(commands, noPictures, scale, screen);
  assert.deepEqual(covers([{ op: 'rect', rect, color: 0xff000000 }]), [rect]);
  assert.deepEqual(covers([{ op: 'drawRect', rect, paint: paint({}) }]), [rect]);
  assert.deepEqual(
    covers([
      {
        op: 'drawRRect',
        rrect: { values: [10, 10, 30, 30, 0, 0, 0, 0, 0, 0, 0, 0] },
        paint: paint({}),
      },
    ]),
    [rect],
  );
  assert.deepEqual(
    covers([
      { op: 'transform', matrix: [1, 0, 0, 1, 5, 0] },
      { op: 'clip', rect: { x: 0, y: 0, width: 20, height: 100 } },
      { op: 'rect', rect, color: 0xff000000 },
    ]),
    [{ x: 15, y: 10, width: 10, height: 20 }],
  );
  // Translucent, rounded, stroked or blended drawing lets the pixels below show.
  assert.deepEqual(covers([{ op: 'rect', rect, color: 0xfe000000 }]), []);
  assert.deepEqual(covers([{ op: 'rrect', rect, radius: 3, color: 0xff000000 }]), []);
  assert.deepEqual(covers([{ op: 'drawRRect', rect, radius: 3, paint: paint({}) }]), []);
  assert.deepEqual(covers([{ op: 'drawRect', rect, paint: paint({ style: 'stroke' }) }]), []);
  assert.deepEqual(covers([{ op: 'drawRect', rect, paint: paint({ blendMode: 'plus' }) }]), []);
  // A layer, a filter, a scale or a shaped clip changes what the rectangle covers.
  for (const before of [
    { op: 'saveLayer', bounds: null, paint: paint({ color: 0x80000000 }) },
    { op: 'saveBackdropFilter', paint: paint({}) },
    { op: 'transform', matrix: [2, 0, 0, 2, 0, 0] },
    { op: 'clipRRect', rect: screen, radius: 8, clipOp: 'intersect', doAntiAlias: true },
    { op: 'clipRect', rect, clipOp: 'difference', doAntiAlias: false },
  ])
    assert.deepEqual(covers([before, { op: 'rect', rect, color: 0xff000000 }]), [], before.op);
  // The state returns with the matching restore.
  assert.deepEqual(
    covers([
      { op: 'saveLayer', bounds: null, paint: paint({}) },
      { op: 'restore' },
      { op: 'rect', rect, color: 0xff000000 },
    ]),
    [rect],
  );
  // Off the pixel grid only the completely covered pixels count.
  assert.deepEqual(
    covers(
      [{ op: 'rect', rect: { x: 10.2, y: 10.5, width: 20, height: 20 }, color: 0xff000000 }],
      2,
    ),
    [{ x: 21, y: 21, width: 39, height: 40 }],
  );
  // A picture is read through. A rectangle inside another one is dropped.
  assert.deepEqual(
    opaqueCovers(
      [
        { op: 'transform', matrix: [1, 0, 0, 1, 100, 0] },
        { op: 'drawPicture', resource: { id: 'picture', generation: 1 } },
      ],
      () => [
        { op: 'rect', rect, color: 0xff000000 },
        { op: 'rect', rect: { x: 12, y: 12, width: 4, height: 4 }, color: 0xff00ff00 },
      ],
      1,
      screen,
    ),
    [{ x: 110, y: 10, width: 20, height: 20 }],
  );
});

test('a region gives way to covers that leave it one rectangle', () => {
  const region = { x: 0, y: 40, width: 100, height: 100 };
  const view = { x: 20, y: 70, width: 60, height: 50 };
  const bar = { x: 0, y: 0, width: 200, height: 56 };
  assert.deepEqual(uncovered(region, [bar], [view]), { x: 0, y: 56, width: 100, height: 84 });
  // A cover in the middle, at a corner, or over the whole view leaves the region alone.
  for (const cover of [
    { x: 40, y: 60, width: 10, height: 10 },
    { x: 0, y: 0, width: 50, height: 56 },
    { x: 0, y: 0, width: 200, height: 130 },
  ])
    assert.deepEqual(uncovered(region, [cover], [view]), region);
  const holes = holesIn(view, [
    { x: 0, y: 0, width: 40, height: 80 },
    { x: 30, y: 60, width: 30, height: 30 },
  ]);
  // The larger cover comes first. The other one gives up the part they share, so the
  // WebView is drawn once in each hole.
  assert.deepEqual(holes, [
    { x: 20, y: 70, width: 20, height: 10 },
    { x: 30, y: 80, width: 30, height: 10 },
    { x: 40, y: 70, width: 20, height: 10 },
  ]);
});

async function androidViews(session = {}) {
  const owner = { id: 'main', generation: 1 };
  const registry = new PlatformViewRegistry(owner);
  const native = new NativePlatformViews(
    { getBoundingClientRect: () => ({ x: 0, y: 0 }) },
    registry,
    async () => ({ shapeForeground: true, create() {}, close() {}, hide() {}, ...session }),
    ['urivf.android.edit'],
    () => {},
  );
  const ready = Promise.withResolvers();
  const editor = registry.reserve('urivf.android.edit', '', ready.resolve);
  editor.start();
  await ready.promise;
  const metrics = {
    scale: 2,
    logicalWidth: 200,
    logicalHeight: 200,
    physicalWidth: 400,
    physicalHeight: 400,
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
  };
  const bounds = { x: 20, y: 60, width: 100, height: 60 };
  const view = {
    view: { instanceId: editor.identity.instanceId, bounds, clip: bounds, visible: true },
  };
  let sequence = 0;
  const prepare = (commands, parts, rasterize) => {
    const frame = native.prepare(
      {
        token: { owner, sequence: ++sequence, metrics },
        commands,
        platformViews: { parts, input: [] },
      },
      rasterize,
    );
    if (!frame?.packet) return { frame };
    const length = new DataView(frame.packet.buffer).getUint32(4, true);
    return {
      frame,
      header: JSON.parse(new TextDecoder().decode(frame.packet.subarray(8, 8 + length))),
      headerBytes: length,
      payloadBytes: frame.packet.length - 8 - length,
    };
  };
  const draw = (start, end) => ({ draw: { start, end, prefix: [], restoreCount: 0 } });
  return { native, editor, bounds, view, prepare, draw };
}

test('Android receives the foreground as shapes in a frame without bytes', async () => {
  const { native, editor, bounds, view, prepare, draw } = await androidViews();
  try {
    const tint = { x: 60, y: 80, width: 100, height: 80 };
    const commands = [
      { op: 'clear', color: 0xffffffff },
      { op: 'rect', rect: tint, color: 0x38ff5500 },
      {
        op: 'drawLine',
        from: { x: 30, y: 70 },
        to: { x: 50, y: 70 },
        paint: paint({ color: 0xffffffff, strokeWidth: 2 }),
      },
    ];
    const shown = prepare(commands, [draw(0, 1), view, draw(1, 3)]);
    assert.ok(shown.header, JSON.stringify(editor.status));
    // A frame without bytes can take the message port, which the UI thread applies at once.
    assert.equal(shown.payloadBytes, 0);
    assert.deepEqual(shown.header.layers, [
      {
        kind: 'shapes',
        after: 1,
        shapes: [
          ['c', bounds.x, bounds.y, bounds.width, bounds.height, 0],
          ['r', tint.x, tint.y, tint.width, tint.height, 0x38ff5500, 32, 0, 0],
          ['l', 30, 70, 50, 70, 0xffffffff, 32, 2, 4],
        ],
      },
    ]);
    assert.equal(shown.header.holes, undefined);
    // Nothing above the control: no layer at all.
    assert.equal(prepare(commands, [draw(0, 3), view]).header.layers, undefined);
  } finally {
    await native.dispose();
  }
});

test('Android hides a control whose foreground is neither shapes nor behind a cover', async () => {
  const { native, editor, view, prepare, draw } = await androidViews();
  try {
    const refused = prepare(
      [{ op: 'clear', color: 0xffffffff }, text],
      [draw(0, 1), view, draw(1, 2)],
    );
    assert.equal(refused.frame.packet, undefined);
    assert.match(JSON.stringify(editor.status), /solid rectangles, rounded rectangles and lines/);
  } finally {
    await native.dispose();
  }
});

test('Android hides a control above the shape limit', async () => {
  const { native, editor, view, prepare, draw } = await androidViews();
  try {
    const dots = (count) => [
      { op: 'clear', color: 0xffffffff },
      ...Array.from({ length: count }, (_, at) => ({
        op: 'rect',
        rect: { x: 20 + (at % 100), y: 60 + Math.floor(at / 100), width: 1, height: 1 },
        color: 0xff000000 + at,
      })),
    ];
    // Translucent dots are not covers, so each one stays a shape.
    const translucent = (count) =>
      dots(count).map((command) =>
        command.op === 'rect'
          ? { ...command, color: 0x80000000 + (command.color & 0xffffff) }
          : command,
      );
    const within = prepare(translucent(maxNativeShapes), [draw(0, 1), view, draw(1, 129)]);
    assert.equal(within.header.layers[0].shapes.length, maxNativeShapes + 1);
    const over = prepare(translucent(maxNativeShapes + 1), [draw(0, 1), view, draw(1, 130)]);
    assert.equal(over.frame.packet, undefined);
    assert.match(JSON.stringify(editor.status), /128 solid rectangles/);
  } finally {
    await native.dispose();
  }
});

test('the longest Android shape list fits the message port', async () => {
  const { native, editor, view, prepare, draw } = await androidViews();
  try {
    // Every row has its own antialiased clip, four different corners and long fractions.
    const commands = [{ op: 'clear', color: 0xffffffff }];
    for (let at = 0; at < maxNativeShapes; at++) {
      const offset = at / 7 + 1 / 3;
      commands.push(
        { op: 'save' },
        {
          op: 'clipRect',
          rect: { x: 20 + offset, y: 60 + offset / 3, width: 70.123456789, height: 40.987654321 },
          clipOp: 'intersect',
          doAntiAlias: true,
        },
        {
          op: 'drawRRect',
          rrect: {
            values: [
              21.111111111 + offset,
              61.222222222,
              88.333333333,
              99.444444444,
              1.111111111,
              2.222222222,
              3.333333333,
              4.444444444,
              5.555555555,
              6.666666666,
              7.777777777,
              8.888888888,
            ],
          },
          paint: paint({
            color: 0x80aabbcc,
            style: 'stroke',
            strokeWidth: 1.123456789,
            strokeMiterLimit: 4.123456789,
          }),
        },
        { op: 'restore' },
      );
    }
    const longest = prepare(commands, [draw(0, 1), view, draw(1, commands.length)]);
    assert.ok(longest.header, JSON.stringify(editor.status));
    assert.equal(longest.header.layers[0].shapes.length, 2 * maxNativeShapes);
    // The port takes a header below 64 KiB. This one leaves room for 128 hit regions.
    assert.ok(longest.headerBytes < 44 * 1024, String(longest.headerBytes));
    assert.equal(longest.payloadBytes, 0);
  } finally {
    await native.dispose();
  }
});

test('an opaque rectangle above an Android control becomes a hole in it', async () => {
  const { native, editor, bounds, view, prepare, draw } = await androidViews();
  try {
    // A menu: an opaque panel over the right half of the control, with a label on it.
    const panel = { x: 70, y: 40, width: 100, height: 100 };
    const menu = [
      { op: 'clear', color: 0xffffffff },
      { op: 'save' },
      { op: 'clip', rect: panel },
      { op: 'rect', rect: panel, color: 0xff202020 },
      text,
      { op: 'restore' },
    ];
    const covered = prepare(menu, [draw(0, 1), view, draw(1, 6)]);
    assert.ok(covered.header, JSON.stringify(editor.status));
    assert.equal(covered.payloadBytes, 0);
    assert.deepEqual(covered.header.holes, [{ x: 70, y: 60, width: 50, height: 60 }]);
    // The WebView shows the panel and its label there, so no shape is left to draw.
    assert.equal(covered.header.layers, undefined);
    assert.deepEqual(covered.header.placements[0].clip, bounds);
    // A label that reaches past the panel still has to be drawn above the control.
    const spilling = prepare(
      [menu[0], { op: 'rect', rect: panel, color: 0xff202020 }, text],
      [draw(0, 1), view, draw(1, 3)],
    );
    assert.equal(spilling.frame.packet, undefined);
  } finally {
    await native.dispose();
  }
});

test('an Android control below an opaque page is hidden without a failure', async () => {
  const { native, editor, view, prepare, draw } = await androidViews();
  try {
    const page = [
      { op: 'clear', color: 0xffffffff },
      { op: 'rect', rect: { x: 0, y: 0, width: 200, height: 200 }, color: 0xfffafafa },
      text,
    ];
    const hidden = prepare(page, [draw(0, 1), view, draw(1, 3)]);
    assert.equal(hidden.frame.packet, undefined);
    assert.doesNotMatch(JSON.stringify(editor.status), /solid rectangles/);
    // The control comes back as soon as the page is gone.
    assert.ok(prepare([page[0]], [draw(0, 1), view]).header, JSON.stringify(editor.status));
  } finally {
    await native.dispose();
  }
});

test('an Android backdrop region stops at an app bar that the blur would reach', async () => {
  const { native, editor, bounds, view, prepare, draw } = await androidViews({
    nativeBackdrop: true,
    backdropScene: true,
    renderNodeBackdrop: true,
  });
  try {
    // The list is clipped below a 56 px app bar. The control sits 10 px below the bar.
    const bar = { x: 0, y: 0, width: 200, height: 56 };
    const list = { x: 0, y: 56, width: 200, height: 144 };
    const effect = {
      effect: { bounds: { x: 60, y: 70, width: 80, height: 60 }, sigma: 8, saturation: 1 },
    };
    const editor0 = { ...bounds, y: 66 };
    const slot = { view: { ...view.view, bounds: editor0, clip: editor0 } };
    const tint = { op: 'rect', rect: effect.effect.bounds, color: 0x38ff5500 };
    const appBar = [
      { op: 'save' },
      { op: 'clip', rect: bar },
      {
        op: 'drawRRect',
        rrect: { values: [0, 0, 200, 56, 0, 0, 0, 0, 0, 0, 0, 0] },
        paint: paint({ color: 0xff303030 }),
      },
      text,
      { op: 'restore' },
    ];
    const commands = [{ op: 'clear', color: 0xffffffff }, tint, ...appBar];
    const parts = [draw(0, 1), slot, effect, draw(1, commands.length)];
    const calls = [];
    const raster = (_range, crop) => {
      calls.push(crop);
      return new Uint8Array(crop.width * crop.height * 4);
    };
    const { header, payloadBytes, frame } = prepare(commands, parts, raster);
    assert.ok(header, JSON.stringify(editor.status));
    // The blur reads 25 px around its box, which reaches into the bar from y=45.
    assert.deepEqual(calls, []);
    assert.equal(payloadBytes, 0);
    assert.deepEqual(header.rasterBounds, [40, 2 * 56, 330, 2 * 155]);
    assert.deepEqual(
      header.layers.map(({ kind }) => kind),
      ['backdrop', 'shapes'],
    );
    assert.deepEqual(header.layers[1].shapes.at(-1).slice(0, 6), ['r', 60, 70, 80, 60, 0x38ff5500]);
    // The WebView keeps drawing the bar and its title, and leaves the region to the host.
    const later = frame.browserScene.parts[0].draw.continuations[0];
    assert.deepEqual(later.exclude, [{ x: 20, y: 56, width: 145, height: 99 }]);
    assert.ok(list.y === later.exclude[0].y);
    // A bar that lets the list show through is no cover: the host needs its pixels again.
    const glass = commands.map((command) =>
      command.op === 'drawRRect' ? { ...command, paint: paint({ color: 0xcc303030 }) } : command,
    );
    const read = prepare(glass, parts, raster);
    assert.equal(calls.length, 1);
    assert.ok(read.payloadBytes > 0);
    assert.equal(read.header.rasterBounds[1], 2 * 45);
  } finally {
    await native.dispose();
  }
});

test('a cover away from the blur becomes a hole in the Android backdrop region', async () => {
  const { native, editor, view, prepare, draw } = await androidViews({
    nativeBackdrop: true,
    backdropScene: true,
    renderNodeBackdrop: true,
  });
  try {
    const effect = {
      effect: { bounds: { x: 100, y: 100, width: 30, height: 30 }, sigma: 2, saturation: 1 },
    };
    // The blur reads from x=93. A panel over the control's left end stays clear of it.
    const far = { x: 10, y: 50, width: 40, height: 40 };
    const near = { x: 60, y: 90, width: 40, height: 20 };
    const panel = (rect) => [
      { op: 'save' },
      { op: 'clip', rect },
      { op: 'rect', rect, color: 0xff202020 },
      text,
      { op: 'restore' },
    ];
    const calls = [];
    const raster = (_range, crop) => {
      calls.push(crop);
      return new Uint8Array(crop.width * crop.height * 4);
    };
    const scene = (commands) =>
      prepare(commands, [draw(0, 1), view, effect, draw(1, commands.length)], raster);
    const holed = scene([{ op: 'clear', color: 0xffffffff }, ...panel(far)]);
    assert.ok(holed.header, JSON.stringify(editor.status));
    assert.deepEqual(calls, []);
    assert.equal(holed.payloadBytes, 0);
    assert.deepEqual(holed.header.holes, [{ x: 20, y: 60, width: 30, height: 30 }]);
    // Inside the blur's reach the panel's pixels would be blurred in. That frame is read.
    const blurred = scene([{ op: 'clear', color: 0xffffffff }, ...panel(near)]);
    assert.equal(calls.length, 1);
    assert.equal(blurred.header.holes, undefined);
  } finally {
    await native.dispose();
  }
});
