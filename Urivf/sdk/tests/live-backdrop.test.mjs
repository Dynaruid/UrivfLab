// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { PlatformViewRegistry } from '@urivf/core/hosting/platform-views';
import { platformViewDrawCommands } from '@urivf/core/ui/platform-view-scene';
import { NativePlatformViews } from '../dist/backends/browser/native-platform-views.js';

test('geometry can pass a pending acknowledgement while raster frames remain serialized', async () => {
  const owner = { id: 'main', generation: 1 };
  const registry = new PlatformViewRegistry(owner);
  const pending = new Map();
  const sent = [];
  const record = (bytes) => {
    const id = bytes[0];
    const job = Promise.withResolvers();
    sent.push(id);
    pending.set(id, job);
    return job.promise;
  };
  const native = new NativePlatformViews(
    {},
    registry,
    async () => ({
      create() {},
      close() {},
      remove() {},
      hide() {},
      presentGeometry: (bytes) => (bytes[1] ? record(bytes) : undefined),
      present: record,
    }),
    ['urivf.android.edit'],
    () => {},
  );
  const ready = Promise.withResolvers();
  const editor = registry.reserve('urivf.android.edit', '', ready.resolve);
  editor.start();
  await ready.promise;
  function commit(sequence, geometry = true) {
    const token = { owner, sequence };
    native.commit(token, {
      token,
      packet: Uint8Array.of(sequence, Number(geometry)),
      placements: [],
      input: [],
    });
  }
  const settle = async (id) => {
    pending.get(id).resolve(true);
    await new Promise((resolve) => setImmediate(resolve));
  };
  commit(1);
  commit(2);
  commit(3);
  commit(4);
  assert.deepEqual(sent, [1, 2]);
  await settle(1);
  assert.deepEqual(sent, [1, 2, 4]);
  commit(5, false);
  await settle(2);
  assert.deepEqual(sent, [1, 2, 4]);
  await settle(4);
  assert.deepEqual(sent, [1, 2, 4, 5]);
  commit(6);
  assert.deepEqual(sent, [1, 2, 4, 5]);
  await settle(5);
  assert.deepEqual(sent, [1, 2, 4, 5, 6]);
  commit(7);
  commit(8);
  const closing = native.dispose();
  await settle(6);
  await settle(7);
  await closing;
  assert.deepEqual(sent, [1, 2, 4, 5, 6, 7]);
});

test('a live backdrop crossing the editor edge owns the whole effect and its tint', async () => {
  const owner = { id: 'main', generation: 1 };
  const registry = new PlatformViewRegistry(owner);
  const type = 'urivf.apple.edit';
  let sendEvent;
  const native = new NativePlatformViews(
    { getBoundingClientRect: () => ({ x: 0, y: 0 }) },
    registry,
    async (_owner, onEvent) => {
      sendEvent = onEvent;
      return { nativeBackdrop: true, create() {}, close() {} };
    },
    [type],
    () => {},
  );
  const { promise, resolve } = Promise.withResolvers();
  const editor = registry.reserve(type, '', resolve, () => {});
  editor.start();
  await promise;
  const bounds = { x: 5, y: 20, width: 75, height: 50 };
  const view = { instanceId: editor.identity.instanceId, bounds, clip: bounds, visible: true };
  const effect = { bounds: { x: 50, y: 40, width: 60, height: 60 }, sigma: 10, saturation: 1 };
  const background = { draw: { start: 0, end: 1, prefix: [], restoreCount: 0 } };
  const tint = { draw: { start: 1, end: 2, prefix: [], restoreCount: 0 } };
  const commands = [
    { op: 'clear', color: 0xffffffff },
    { op: 'rect', rect: effect.bounds, color: 0x38ff5500 },
  ];
  const metrics = {
    scale: 2,
    logicalWidth: 140,
    logicalHeight: 140,
    physicalWidth: 280,
    physicalHeight: 280,
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
  };
  const prepare = (parts, drawCommands = commands, rasterize) =>
    native.prepare(
      {
        token: { owner, sequence: 1, metrics },
        commands: drawCommands,
        platformViews: { parts, input: [] },
      },
      rasterize,
    );
  const frame = prepare([background, { view }, { effect }, tint]);
  assert.ok(frame.packet, JSON.stringify(editor.status));
  const readHeader = ({ packet }) => {
    const size = new DataView(packet.buffer).getUint32(4, true);
    return JSON.parse(new TextDecoder().decode(packet.subarray(8, 8 + size)));
  };
  const metadata = readHeader(frame);
  assert.deepEqual(
    metadata.layers.map(({ kind }) => kind),
    ['backdrop', 'draw'],
  );
  assert.deepEqual(metadata.layers[0].bounds, effect.bounds);
  assert.equal(
    frame.browserScene.parts.some((part) => 'effect' in part),
    false,
  );
  const replay = platformViewDrawCommands(commands, frame.browserScene.parts.at(-1).draw);
  // The tint at either side of y=70 must be drawn exactly once, after UIKit samples the background.
  for (const y of [69, 71]) {
    const cuts = replay.filter(
      ({ op, clipOp, rect }) =>
        op === 'clipRect' &&
        clipOp === 'difference' &&
        64 >= rect.x &&
        64 < rect.x + rect.width &&
        y >= rect.y &&
        y < rect.y + rect.height,
    );
    assert.equal(cuts.length, 1);
  }
  assert.equal(prepare([background, { effect }, { view }, tint]).browserScene, undefined);
  assert.equal(prepare([background, { view }, tint]).browserScene, undefined);
  const image = { op: 'image', resource: { id: 1, generation: 1 }, rect: effect.bounds };
  let expectedPixels;
  const raster = prepare(
    [background, { view }, { effect }, tint],
    [commands[0], image],
    (range, crop) => {
      // The bounding box of the disjoint clips also contains browser-owned pixels.
      assert.ok(range.exclude.length);
      expectedPixels = [crop.x, crop.y, crop.x + crop.width, crop.y + crop.height];
      return new Uint8Array(crop.width * crop.height * 4);
    },
  );
  assert.ok(raster.packet, JSON.stringify(editor.status));
  assert.ok(expectedPixels);
  assert.deepEqual(readHeader(raster).layers[1].pixels, expectedPixels);
  sendEvent({ kind: 'keyboard', instanceId: view.instanceId, bottom: 300 });
  const clipped = { view: { ...view, visible: false, clip: { ...view.clip, height: 0 } } };
  const resizing = prepare([background, clipped]);
  assert.deepEqual(resizing.placements, []);
  assert.equal(readHeader(resizing).placements[0].clip.height, 0);
  assert.equal(prepare([background, clipped, { barrier: bounds }]).packet, undefined);
  sendEvent({ kind: 'keyboard', instanceId: view.instanceId, bottom: 0 });
  assert.equal(prepare([background, clipped]).packet, undefined);
  await native.dispose();
});

for (const [platform, renderNode] of [
  ['android', true],
  ['android', false],
  ['gtk', false],
]) {
  test(`${platform} ${renderNode ? 'display list' : 'raster'} backdrop preserves editor and tint order`, async () => {
    const owner = { id: 'main', generation: 1 };
    const registry = new PlatformViewRegistry(owner);
    const type = `urivf.${platform}.edit`;
    const native = new NativePlatformViews(
      { getBoundingClientRect: () => ({ x: 0, y: 0 }) },
      registry,
      async () => ({
        nativeBackdrop: true,
        backdropScene: true,
        renderNodeBackdrop: renderNode,
        create() {},
        close() {},
      }),
      [type],
      () => {},
    );
    const ready = Promise.withResolvers();
    const editor = registry.reserve(type, '', ready.resolve);
    editor.start();
    try {
      await ready.promise;
      const bounds = { x: 8, y: 8, width: 36, height: 24 };
      const view = {
        view: { instanceId: editor.identity.instanceId, bounds, clip: bounds, visible: true },
      };
      const effect = {
        effect: { bounds: { x: 12, y: 16, width: 45, height: 36 }, sigma: 4, saturation: 1 },
      };
      const draw = (start) => ({ draw: { start, end: start + 1, prefix: [], restoreCount: 0 } });
      const metrics = {
        scale: 1,
        logicalWidth: 90,
        logicalHeight: 80,
        physicalWidth: 90,
        physicalHeight: 80,
        rendererGeneration: 1,
        viewportGeneration: 1,
        nativeContextGeneration: null,
        nativeSurfaceGeneration: null,
      };
      const frame = (parts) => ({
        token: { owner, sequence: 1, metrics },
        commands: [
          { op: 'clear', color: 0xffffffff },
          { op: 'rect', rect: bounds, color: 0x38ff5500 },
        ],
        platformViews: { parts, input: [] },
      });
      const calls = [];
      const raster = (range, crop) => {
        calls.push(range.start);
        return new Uint8Array(crop.width * crop.height * 4).fill(range.start === 0 ? 255 : 0);
      };
      const header = (parts, commands) => {
        const source = frame(parts);
        if (commands) source.commands = commands;
        const { packet, browserScene } = native.prepare(source, raster);
        assert.ok(packet, JSON.stringify(editor.status));
        const length = new DataView(packet.buffer).getUint32(4, true);
        return {
          ...JSON.parse(new TextDecoder().decode(packet.subarray(8, 8 + length))),
          browserScene,
          payloadBytes: packet.length - 8 - length,
        };
      };
      const ordered = header([draw(0), view, effect, draw(1)]);
      assert.deepEqual(calls, renderNode ? [] : [0, 1]);
      assert.deepEqual(
        ordered.layers.map(({ kind, after }) => [kind, after]),
        renderNode
          ? [
              ['backdrop', 1],
              ['shapes', 1],
            ]
          : [
              ['draw', 0],
              ['backdrop', 1],
              ['draw', 1],
            ],
      );
      assert.ok(ordered.rasterBounds[3] > bounds.y + bounds.height);
      if (renderNode) {
        assert.equal(ordered.payloadBytes, 0);
        // The tint is clipped to the host's region and drawn by the host's own canvas.
        const [left, top, right, bottom] = ordered.rasterBounds;
        assert.deepEqual(ordered.layers[1].shapes, [
          ['c', left, top, right - left, bottom - top, 0],
          ['r', bounds.x, bounds.y, bounds.width, bounds.height, 0x38ff5500, 32, 0, 0],
        ]);
        assert.equal(ordered.browserScene.parts.length, 1);
        const { continuations, ...background } = ordered.browserScene.parts[0].draw;
        assert.deepEqual(background, draw(0).draw);
        assert.equal(continuations.length, 1);
        assert.ok(continuations[0].exclude.length);
        const commands = platformViewDrawCommands(
          frame([]).commands,
          ordered.browserScene.parts[0].draw,
        );
        assert.deepEqual(
          commands.map((c) => c.op),
          ['save', 'clear', 'restore', 'save', 'save', 'clipRect', 'rect', 'restore', 'restore'],
        );
        assert.ok(ordered.browserScene.parts.every((part) => !('effect' in part)));
        const complex = header(
          [draw(0), view, effect, draw(1)],
          [
            { op: 'clear', color: 0xffffffff },
            { op: 'image', resource: { id: 1, generation: 1 }, rect: bounds },
          ],
        );
        assert.deepEqual(calls, [1]);
        assert.ok(complex.payloadBytes > 0);
        assert.equal(complex.renderNode, true);
      }
      assert.equal(header([draw(0), effect, view, draw(1)]).rasterBounds, undefined);
      assert.equal(header([draw(0), view, draw(1)]).layers, undefined);
    } finally {
      await native.dispose();
    }
  });
}
