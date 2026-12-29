// SPDX-License-Identifier: BSD-3-Clause
// The journal of render pipelines a femtovg surface compiles ahead (`pipelines.ts`), with a
// device that only counts what is asked of it.
import assert from 'node:assert/strict';
import test from 'node:test';

const { compileAhead, forgetPipelineJournals, pipelineCounts } = await import(
  new URL('../engine/femtovg-web/dist/pipelines.js', import.meta.url).href
);

/** A device that hands out an object for each call and remembers the descriptors. */
function fakeDevice({ refuse = () => false } = {}) {
  const calls = { shaders: [], groups: [], layouts: [], made: [], ahead: [], scopes: 0 };
  let compiling = 0;
  const device = {
    calls,
    /** The most pipelines that were being compiled at one time. */
    most: 0,
    /** Compiles of `createRenderPipelineAsync` that have not finished. */
    pending: [],
    createShaderModule: (descriptor) => (calls.shaders.push(descriptor), { shader: descriptor }),
    createBindGroupLayout: (descriptor) => (calls.groups.push(descriptor), { group: descriptor }),
    createPipelineLayout: (descriptor) => (calls.layouts.push(descriptor), { layout: descriptor }),
    createRenderPipeline: (descriptor) => (calls.made.push(descriptor), { pipeline: descriptor }),
    createRenderPipelineAsync(descriptor) {
      calls.ahead.push(descriptor);
      device.most = Math.max(device.most, ++compiling);
      return new Promise((resolve, reject) =>
        device.pending.push(() => {
          compiling--;
          if (refuse(descriptor))
            reject(Object.assign(new Error('refused'), { reason: 'validation' }));
          else resolve({ pipeline: descriptor });
        }),
      );
    },
    pushErrorScope: () => void calls.scopes++,
    popErrorScope: () => (calls.scopes--, Promise.resolve(null)),
  };
  return device;
}

/** Makes what a renderer makes: one shader, one layout, and a pipeline for each blend. */
function draw(device, blends, code = 'fn vs_main() {}') {
  const module = device.createShaderModule({ label: 'renderer', code });
  const group = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2 }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] });
  return blends.map((blend) =>
    device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: 'vs_main', buffers: [null] },
      fragment: { module, entryPoint: 'fs_main', targets: [{ format: 'bgra8unorm', blend }] },
      label: undefined,
    }),
  );
}

/** A store of one string, and the writes the journal asked to be made later. */
function memory(text = null) {
  const store = { text, read: () => store.text, write: (written) => (store.text = written) };
  const later = [];
  return {
    store,
    defer: (write) => later.push(write),
    flush: () => later.splice(0).map((w) => w()),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function finish(device) {
  await settle();
  while (device.pending.length) {
    device.pending.shift()();
    await settle();
  }
}

test('a journal keeps the pipelines a device made and compiles them ahead on the next', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer };
  const first = fakeDevice();
  compileAhead(first, options);
  const made = draw(first, ['over', 'plus', 'over']);
  // The device's own methods still make what was asked.
  assert.equal(first.calls.made.length, 3);
  assert.equal(made[1].pipeline.fragment.targets[0].blend, 'plus');
  await finish(first);
  assert.equal(first.calls.ahead.length, 0, 'nothing is compiled ahead of an empty journal');
  kept.flush();
  const journal = JSON.parse(kept.store.text);
  assert.equal(journal.identity, 'runtime');
  assert.equal(journal.pipelines.length, 2, 'one for each content');
  assert.deepEqual(
    Object.keys(journal.objects)
      .map((name) => name[0])
      .sort(),
    ['b', 'l', 'm'],
  );
  // The members two pipelines share are kept once.
  assert.equal(journal.parts.filter((part) => part.startsWith('"vertex"')).length, 1);
  assert.deepEqual(pipelineCounts('runtime'), {
    compiled: 0,
    refused: 0,
    ahead: 0,
    late: 0,
    unseen: 2,
  });

  // The next visit: the pipelines are asked of the device before it draws.
  forgetPipelineJournals();
  const second = fakeDevice();
  compileAhead(second, options);
  await finish(second);
  assert.equal(second.calls.ahead.length, 2);
  assert.equal(second.calls.scopes, 0, 'every error scope was closed');
  const [ahead] = second.calls.ahead;
  // The shaders and layouts are made from what the journal holds, each once.
  assert.equal(second.calls.shaders.length, 1);
  assert.deepEqual(second.calls.shaders[0], { label: 'renderer', code: 'fn vs_main() {}' });
  assert.equal(second.calls.layouts.length, 1);
  assert.deepEqual(ahead.layout.layout.bindGroupLayouts[0].group, {
    entries: [{ binding: 0, visibility: 2 }],
  });
  assert.equal(ahead.vertex.module.shader.code, 'fn vs_main() {}');
  assert.equal(ahead.vertex.module, ahead.fragment.module);
  assert.deepEqual(ahead.vertex.buffers, [null]);
  draw(second, ['plus', 'screen']);
  assert.deepEqual(pipelineCounts('runtime'), {
    compiled: 2,
    refused: 0,
    ahead: 1,
    late: 0,
    unseen: 1,
  });
});

test('a pipeline no surface makes for eight visits leaves, and what a visit made comes first', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer };
  const device = fakeDevice();
  compileAhead(device, options);
  draw(device, ['a', 'b', 'c']);
  kept.flush();
  const order = () => {
    const { parts, pipelines } = JSON.parse(kept.store.text);
    return pipelines.map(([age, ...members]) => [
      age,
      /"blend":"(\w)"/.exec(members.map((member) => parts[member]).join())[1],
    ]);
  };
  assert.deepEqual(order(), [
    [0, 'a'],
    [0, 'b'],
    [0, 'c'],
  ]);
  for (let visit = 1; visit <= 9; visit++) {
    forgetPipelineJournals();
    const next = fakeDevice();
    compileAhead(next, options);
    await finish(next);
    // Each visit draws with `c` and then `b`, and never with `a`.
    draw(next, ['c', 'b']);
    kept.flush();
    assert.deepEqual(
      order(),
      visit < 9
        ? [
            [0, 'c'],
            [0, 'b'],
            [visit, 'a'],
          ]
        : [
            [0, 'c'],
            [0, 'b'],
          ],
    );
    assert.equal(next.calls.ahead.length, visit < 9 ? 3 : 2);
  }
});

test('the first pipelines are compiled at once and the rest a few at a time', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer, atOnce: 3 };
  const first = fakeDevice();
  compileAhead(first, options);
  draw(
    first,
    Array.from({ length: 30 }, (_, index) => 'blend' + index),
  );
  kept.flush();
  forgetPipelineJournals();
  const device = fakeDevice();
  compileAhead(device, options);
  await settle();
  // The twenty the first frame of the last visit drew with, all together.
  assert.equal(device.calls.ahead.length, 20);
  assert.equal(device.calls.ahead[0].fragment.targets[0].blend, 'blend0');
  for (let done = 0; done < 18; done++) device.pending.shift()();
  await settle();
  assert.equal(device.calls.ahead.length, 21, 'the next starts once fewer than three are left');
  await finish(device);
  assert.equal(device.calls.ahead.length, 30);
  assert.equal(device.most, 20);
  assert.equal(pipelineCounts('runtime').compiled, 30);
});

test('a runtime starts with its seed, moved to the canvas format of the browser', async () => {
  forgetPipelineJournals();
  const recorded = memory();
  const recorder = fakeDevice();
  compileAhead(recorder, { identity: 'recorded', store: recorded.store, defer: recorded.defer });
  draw(recorder, ['over']);
  recorded.flush();
  const seed = { ...JSON.parse(recorded.store.text), screen: 'bgra8unorm' };

  forgetPipelineJournals();
  const kept = memory(JSON.stringify({ ...seed, identity: 'another runtime' }));
  const options = {
    identity: 'runtime',
    store: kept.store,
    defer: kept.defer,
    seed: async () => seed,
    screen: 'rgba8unorm',
  };
  const device = fakeDevice();
  compileAhead(device, options);
  await finish(device);
  assert.equal(device.calls.ahead.length, 1);
  assert.equal(device.calls.ahead[0].fragment.targets[0].format, 'rgba8unorm');
  kept.flush();
  const journal = JSON.parse(kept.store.text);
  // The journal of the other runtime is gone, and a seed pipeline nothing drew with is one
  // visit old.
  assert.equal(journal.identity, 'runtime');
  assert.deepEqual(
    journal.pipelines.map(([age]) => age),
    [1],
  );
  assert.equal(journal.screen, undefined);
});

test('a pipeline the browser refuses leaves the journal, and a surface opens without one', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer };
  const first = fakeDevice();
  compileAhead(first, options);
  draw(first, ['over', 'plus']);
  kept.flush();
  forgetPipelineJournals();
  const device = fakeDevice({
    refuse: (descriptor) => descriptor.fragment.targets[0].blend === 'plus',
  });
  compileAhead(device, options);
  await finish(device);
  kept.flush();
  assert.equal(JSON.parse(kept.store.text).pipelines.length, 1);
  assert.equal(pipelineCounts('runtime').refused, 1);

  // A store that throws, text that is no journal, and a device without the methods.
  forgetPipelineJournals();
  const broken = {
    read() {
      throw new Error('closed');
    },
    write() {
      throw new Error('full');
    },
  };
  const plain = fakeDevice();
  compileAhead(plain, { identity: 'runtime', store: broken, defer: (write) => write() });
  assert.equal(draw(plain, ['over']).length, 1);
  forgetPipelineJournals();
  compileAhead(fakeDevice(), {
    identity: 'runtime',
    store: memory('{"identity":"runtime"}').store,
  });
  const bare = {};
  compileAhead(bare, { identity: 'runtime' });
  assert.deepEqual(Object.keys(bare), []);
});

test('a second device of the page compiles what the first one made', async () => {
  forgetPipelineJournals();
  const options = { identity: 'runtime' };
  const first = fakeDevice();
  compileAhead(first, options);
  draw(first, ['over', 'plus']);
  const second = fakeDevice();
  compileAhead(second, options);
  await finish(second);
  assert.equal(second.calls.ahead.length, 2);
  // A shader too long to keep is made by the renderer alone: its pipelines are not kept.
  const third = fakeDevice();
  compileAhead(third, { identity: 'long' });
  draw(third, ['over'], 'x'.repeat(70 * 1024));
  const fourth = fakeDevice();
  compileAhead(fourth, { identity: 'long' });
  await finish(fourth);
  assert.equal(fourth.calls.ahead.length, 0);
});
