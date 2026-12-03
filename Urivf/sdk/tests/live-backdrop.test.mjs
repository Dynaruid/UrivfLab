// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { PlatformViewRegistry } from '@urivf/core/hosting/platform-views';
import { platformViewDrawCommands } from '@urivf/core/ui/platform-view-scene';
import { NativePlatformViews } from '../dist/backends/browser/native-platform-views.js';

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
