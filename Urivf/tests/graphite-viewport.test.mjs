// SPDX-License-Identifier: BSD-3-Clause
// The Graphite engine on a device that refuses a viewport outside its attachment: passes as
// Skia encodes them, against a device that records what it is called with.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  legalizeViewports,
  packOffset,
  refusesOutsideViewport,
  unpackOffset,
} from '../engine/graphite-web/dist/viewport.js';

/** A device that keeps every pass it is given, with the calls of each. */
function recorder({ strict = true } = {}) {
  const passes = [];
  const scopes = [];
  const destroyed = [];
  let made = 0;
  const texture = (descriptor) => {
    const [width, height] = descriptor.size;
    const self = {
      id: ++made,
      width,
      height,
      format: descriptor.format,
      sampleCount: descriptor.sampleCount ?? 1,
      usage: descriptor.usage,
      createView: (view) => ({ texture: self, view }),
      destroy: () => destroyed.push(self),
    };
    return self;
  };
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    queue: { submitted: [], submit: (buffers) => device.queue.submitted.push(...buffers) },
    createTexture: texture,
    createBindGroup: (descriptor) => ({ descriptor }),
    createCommandEncoder: () => ({
      beginRenderPass(descriptor) {
        const pass = { descriptor, calls: [] };
        passes.push(pass);
        const record =
          (name) =>
          (...args) =>
            pass.calls.push([name, ...args]);
        return {
          setPipeline: record('setPipeline'),
          setBindGroup: record('setBindGroup'),
          setScissorRect: record('setScissorRect'),
          draw: record('draw'),
          drawIndexed: record('drawIndexed'),
          setViewport(x, y, width, height, ...depth) {
            const { texture } = descriptor.colorAttachments[0].view;
            if (
              strict &&
              (x < 0 || y < 0 || x + width > texture.width || y + height > texture.height)
            )
              scopes.at(-1)?.push('viewport outside');
            pass.calls.push(['setViewport', x, y, width, height, ...depth]);
          },
          end: record('end'),
        };
      },
      finish: () => ({ buffer: true }),
    }),
    pushErrorScope: () => scopes.push([]),
    popErrorScope: async () => {
      const [message] = scopes.pop();
      return message ? { message } : null;
    },
  };
  return { device, passes, destroyed };
}

const target = [1170, 2097];
const multisampled = (device, size) =>
  device.createTexture({ size, format: 'bgra8unorm', sampleCount: 4, usage: 20 });
const depthOf = (device, size) =>
  device.createTexture({ size, format: 'depth24plus-stencil8', sampleCount: 4, usage: 16 });

/** The pass of Skia for the part of the target below `top`, and the one that draws it back. */
function drawPart(device, color, depth, top) {
  const encoder = device.createCommandEncoder();
  const height = target[1] - top;
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: color.createView(), loadOp: 'load', storeOp: 'discard' }],
    depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear' },
  });
  pass.setViewport(0, 0, target[0], height, 0, 1);
  pass.setScissorRect(0, 0, target[0], height);
  pass.draw(3, 1, 0, packOffset(0, -top));
  pass.setViewport(0, -top, ...target, 0, 1);
  pass.setScissorRect(52, 0, 584, 156);
  pass.drawIndexed(96, 1, 0, 0, 0);
  pass.end();
  const group = device.createBindGroup({
    layout: 'resolve',
    entries: [{ binding: 0, resource: color.createView() }],
  });
  const canvas = device.createTexture({ size: target, format: 'bgra8unorm', usage: 21 });
  const back = encoder.beginRenderPass({
    colorAttachments: [{ view: canvas.createView(), loadOp: 'load', storeOp: 'store' }],
  });
  back.setBindGroup(0, group);
  back.setScissorRect(0, top, target[0], height);
  back.draw(3, 1, 0, packOffset(0, top));
  back.end();
  return encoder;
}

test('an offset keeps its sign in an instance index', () => {
  assert.deepEqual(unpackOffset(packOffset(0, -864)), [0, -864]);
  assert.deepEqual(unpackOffset(packOffset(-3, 864)), [-3, 864]);
  assert.equal(packOffset(0, -864), 0xfca00000);
});

test('a device tells whether it refuses a viewport outside its attachment', async () => {
  assert.equal(await refusesOutsideViewport(recorder().device), true);
  assert.equal(await refusesOutsideViewport(recorder({ strict: false }).device), false);
});

test('a pass whose viewports stay inside is encoded as it was called', () => {
  const { device, passes } = recorder();
  legalizeViewports(device);
  const color = multisampled(device, target);
  const view = color.createView();
  const pass = device.createCommandEncoder().beginRenderPass({
    colorAttachments: [{ view, loadOp: 'clear', storeOp: 'discard' }],
  });
  const offsets = new Uint32Array([7, 16, 32, 9]);
  pass.setViewport(0, 0, ...target, 0, 1);
  pass.setBindGroup(1, 'uniforms', offsets, 1, 2);
  pass.draw(6, 2, 0, 5);
  // The window on the module's memory has other numbers by the time the pass ends.
  offsets.fill(0);
  assert.equal(passes.length, 0);
  pass.end();
  assert.equal(passes.length, 1);
  assert.equal(passes[0].descriptor.colorAttachments[0].view, view);
  assert.deepEqual(passes[0].calls, [
    ['setViewport', 0, 0, ...target, 0, 1],
    ['setBindGroup', 1, 'uniforms', new Uint32Array([16, 32]), 0, 2],
    ['draw', 6, 2, 0, 5],
    ['end'],
  ]);
});

test('a pass with a viewport outside is encoded on a texture that holds it', async () => {
  const { device, passes, destroyed } = recorder();
  legalizeViewports(device);
  const top = 864;
  const color = multisampled(device, [target[0], target[1] - top]);
  const depth = depthOf(device, [target[0], target[1] - top]);
  device.pushErrorScope('validation');
  const encoder = drawPart(device, color, depth, top);
  assert.equal(await device.popErrorScope(), null);

  const [part, back] = passes;
  const spare = part.descriptor.colorAttachments[0].view.texture;
  assert.notEqual(spare, color);
  assert.deepEqual(
    [spare.width, spare.height, spare.format, spare.sampleCount, spare.usage],
    [...target, 'bgra8unorm', 4, 20],
  );
  assert.equal(part.descriptor.colorAttachments[0].loadOp, 'load');
  const depthSpare = part.descriptor.depthStencilAttachment.view.texture;
  assert.deepEqual(
    [depthSpare.width, depthSpare.height, depthSpare.format],
    [...target, 'depth24plus-stencil8'],
  );
  assert.deepEqual(part.calls, [
    ['setViewport', 0, top, target[0], target[1] - top, 0, 1],
    ['setScissorRect', 0, top, target[0], target[1] - top],
    ['draw', 3, 1, 0, 0],
    ['setViewport', 0, 0, ...target, 0, 1],
    ['setScissorRect', 52, top, 584, 156],
    ['drawIndexed', 96, 1, 0, 0, 0],
    ['end'],
  ]);
  // The triangle that draws the part back reads the spare, where the part is in place.
  const [[, slot, group], scissor, draw] = back.calls;
  assert.equal(slot, 0);
  assert.equal(group.descriptor.layout, 'resolve');
  assert.equal(group.descriptor.entries[0].resource.texture, spare);
  assert.deepEqual(scissor, ['setScissorRect', 0, top, target[0], target[1] - top]);
  assert.deepEqual(draw, ['draw', 3, 1, 0, 0]);

  // The same part again draws on the same textures and makes no bind group anew.
  const again = drawPart(device, color, depth, top);
  assert.equal(passes[2].descriptor.colorAttachments[0].view.texture, spare);
  assert.equal(passes[3].calls[0][2].descriptor.entries[0].resource.texture, spare);

  // A larger part takes larger textures. The smaller go once nothing unsubmitted names them.
  const wide = [2400, 1200];
  const larger = device.createCommandEncoder();
  const pass = larger.beginRenderPass({
    colorAttachments: [{ view: multisampled(device, [600, 200]).createView(), loadOp: 'load' }],
  });
  pass.draw(3, 1, 0, packOffset(-100, 0));
  pass.setViewport(-100, 0, ...wide, 0, 1);
  pass.end();
  const grown = passes[4].descriptor.colorAttachments[0].view.texture;
  assert.deepEqual([grown.width, grown.height], [2400, 2097]);
  assert.deepEqual(passes[4].calls, [
    ['draw', 3, 1, 0, 0],
    ['setViewport', 0, 0, ...wide, 0, 1],
    ['end'],
  ]);
  assert.deepEqual(destroyed, []);
  device.queue.submit([encoder.finish()]);
  assert.deepEqual(destroyed, []);
  device.queue.submit([again.finish()]);
  assert.deepEqual(destroyed, [spare]);
  device.queue.submit([larger.finish()]);
  assert.deepEqual(destroyed, [spare]);
  assert.equal(device.queue.submitted.length, 3);
});

test('a pass that is not one of Skia is encoded as it was called', () => {
  const { device, passes } = recorder();
  legalizeViewports(device);
  const color = multisampled(device, [600, 200]);
  const view = color.createView();
  const pass = device.createCommandEncoder().beginRenderPass({
    colorAttachments: [{ view, loadOp: 'clear' }],
  });
  pass.setViewport(0, -50, 600, 400, 0, 1);
  pass.draw(6, 1, 0, 0);
  pass.end();
  assert.equal(passes[0].descriptor.colorAttachments[0].view, view);
  assert.deepEqual(passes[0].calls, [
    ['setViewport', 0, -50, 600, 400, 0, 1],
    ['draw', 6, 1, 0, 0],
    ['end'],
  ]);
});

test('a pass on a texture of one sample is the device\u2019s own', () => {
  const { device, passes } = recorder();
  legalizeViewports(device);
  const canvas = device.createTexture({ size: target, format: 'bgra8unorm', usage: 21 });
  const pass = device.createCommandEncoder().beginRenderPass({
    colorAttachments: [{ view: canvas.createView(), loadOp: 'clear' }],
  });
  assert.equal(passes.length, 1);
  pass.draw(3, 1, 0, packOffset(0, 864));
  pass.end();
  assert.deepEqual(passes[0].calls, [['draw', 3, 1, 0, packOffset(0, 864)], ['end']]);
});
