// SPDX-License-Identifier: BSD-3-Clause
// The render pipelines a palettev surface compiles ahead (`pipelines.ts`): those it declares
// and those of the journal, with a device that only counts what is asked of it.
import assert from 'node:assert/strict';
import test from 'node:test';

const { compileAhead, forgetPipelineJournals } = await import(
  new URL('../engine/palettev-web/dist/pipelines.js', import.meta.url).href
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

/**
 * Makes what a renderer makes: one module, one layout, and a pipeline for each blend, with the
 * fragment shader `shader` names for it: one of its own unless told.
 */
function draw(device, blends, code = 'fn vs_main() {}', shader = (blend) => 'fs_' + blend) {
  const module = device.createShaderModule({ label: 'renderer', code });
  const group = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2 }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] });
  return blends.map((blend) =>
    device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: 'vs_main', buffers: [null] },
      fragment: {
        module,
        entryPoint: shader(blend),
        targets: [{ format: 'bgra8unorm', blend }],
      },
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

/** How many of the pipelines a surface opens with a frame waits for (`pipelines.ts`). */
const FIRST = 41;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function finish(device) {
  await settle();
  while (device.pending.length) {
    device.pending.shift()();
    await settle();
  }
}

/** Opens a device as a surface does: one declaration of the pipelines of `blends`. */
function open(device, options, blends = []) {
  const ahead = compileAhead(device, options);
  ahead.declare(true);
  const handed = draw(device, blends);
  return { ahead, handed, declaration: ahead.declare(false) };
}

test('a declaration is compiled beside the frames and a draw is handed the compiled pipeline', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer };
  const device = fakeDevice();
  const { ahead, handed, declaration } = open(device, options, ['over', 'plus', 'over']);
  // Nothing is made where it is declared, and nothing draws with what the caller was handed.
  assert.equal(device.calls.made.length, 0);
  assert.deepEqual(handed, [{}, {}, {}]);
  assert.equal(device.calls.ahead.length, 2, 'one for each content');
  assert.equal(declaration, 1);
  assert.equal(ahead.waits(declaration), true, 'a frame waits while they are compiled');
  await finish(device);
  assert.equal(ahead.waits(declaration), false);
  assert.equal(device.calls.scopes, 0, 'every error scope was closed');

  const drawn = draw(device, ['plus', 'over', 'plus']);
  assert.equal(device.calls.made.length, 0, 'no draw compiles what was compiled ahead');
  assert.equal(drawn[0].pipeline.fragment.targets[0].blend, 'plus');
  assert.equal(drawn[0], drawn[2]);
  assert.deepEqual(ahead.counts(), {
    declared: 2,
    compiled: 2,
    refused: 0,
    ahead: 2,
    late: 0,
    unseen: 0,
  });
  // What a declaration names is in the code of every visit: the journal keeps none of it.
  kept.flush();
  assert.deepEqual(JSON.parse(kept.store.text).pipelines, []);

  // A declaration inside another is part of it, and one that asks for nothing new has no
  // number to wait for.
  ahead.declare(true);
  ahead.declare(true);
  draw(device, ['over']);
  assert.equal(ahead.declare(false), 0);
  assert.equal(ahead.declare(false), 0);
  assert.equal(ahead.declare(false), 0, 'closing none that is open');
  assert.equal(ahead.waits(7), false);
});

test('a draw that comes first makes its own, and what a frame made is kept for the next visit', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer };
  const first = fakeDevice();
  const { ahead } = open(first, options, ['over']);
  const [late] = draw(first, ['over']);
  assert.equal(first.calls.made.length, 1, 'made where it is drawn');
  await finish(first);
  assert.equal(draw(first, ['over'])[0], late, 'the one the frames drew with stays');
  const [unseen] = draw(first, ['plus', 'plus']);
  assert.equal(unseen.pipeline.fragment.targets[0].blend, 'plus');
  assert.equal(first.calls.made.length, 2);
  assert.deepEqual(ahead.counts(), {
    declared: 1,
    compiled: 1,
    refused: 0,
    ahead: 0,
    late: 1,
    unseen: 1,
  });
  kept.flush();
  const journal = JSON.parse(kept.store.text);
  assert.equal(journal.identity, 'runtime');
  assert.equal(journal.pipelines.length, 2, 'what was made inside a frame');
  assert.deepEqual(
    Object.keys(journal.objects)
      .map((name) => name[0])
      .sort(),
    ['b', 'l', 'm'],
  );

  // The next visit: the pipeline of the journal is compiled with what the surface declares.
  forgetPipelineJournals();
  const second = fakeDevice();
  const next = open(second, options, ['over']);
  assert.equal(second.calls.ahead.length, 2, 'what is declared and kept is compiled once');
  const kept2 = second.calls.ahead.find(
    (descriptor) => descriptor.fragment.targets[0].blend === 'plus',
  );
  // Its shaders and layouts are made from what the journal holds.
  assert.deepEqual(kept2.layout.layout.bindGroupLayouts[0].group, {
    entries: [{ binding: 0, visibility: 2 }],
  });
  assert.equal(kept2.vertex.module.shader.code, 'fn vs_main() {}');
  assert.equal(kept2.vertex.module, kept2.fragment.module);
  assert.deepEqual(kept2.vertex.buffers, [null]);
  assert.equal(next.ahead.waits(next.declaration), true, 'the first frame waits for both');
  await finish(second);
  assert.equal(next.ahead.waits(next.declaration), false);
  draw(second, ['plus', 'over', 'screen']);
  assert.equal(second.calls.made.length, 1);
  assert.deepEqual(next.ahead.counts(), {
    declared: 2,
    compiled: 2,
    refused: 0,
    ahead: 2,
    late: 0,
    unseen: 1,
  });
});

test('a pipeline no surface makes for eight visits leaves, and what a visit made comes first', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer };
  const device = fakeDevice();
  open(device, options);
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
    open(next, options);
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

test('the first pipelines a surface opens with are compiled at once, the rest a few at a time', async () => {
  forgetPipelineJournals();
  let time = 0;
  const options = { identity: 'runtime', atOnce: 3, now: () => time };
  const device = fakeDevice();
  const blends = Array.from({ length: FIRST + 10 }, (_, index) => 'blend' + index);
  const { ahead, declaration } = open(device, options, blends);
  await settle();
  // Those a first frame waits for, all together.
  assert.equal(device.calls.ahead.length, FIRST);
  assert.equal(device.calls.ahead[0].fragment.targets[0].blend, 'blend0');
  for (let done = 0; done < FIRST - 2; done++) device.pending.shift()();
  await settle();
  assert.equal(
    device.calls.ahead.length,
    FIRST + 1,
    'the next starts once fewer than three are left',
  );
  assert.equal(ahead.waits(declaration), true);

  // An effect registered later: its pipeline goes ahead of the rest, and at once when a frame
  // waits for it.
  ahead.declare(true);
  draw(device, ['effect']);
  const effect = ahead.declare(false);
  assert.equal(effect, 2);
  assert.equal(device.calls.ahead.length, FIRST + 1);
  assert.equal(ahead.waits(effect), true);
  assert.equal(device.calls.ahead.length, FIRST + 2);
  assert.equal(device.calls.ahead[FIRST + 1].fragment.targets[0].blend, 'effect');
  // The first of what the surface opened with are done after two more.
  device.pending.shift()();
  device.pending.shift()();
  await settle();
  assert.equal(ahead.waits(declaration), false);
  assert.equal(ahead.waits(effect), true);
  await finish(device);
  assert.equal(ahead.waits(effect), false);
  assert.equal(device.calls.ahead.length, FIRST + 11);
  assert.equal(device.most, FIRST);
  assert.equal(ahead.counts().compiled, FIRST + 11);

  // A frame does not wait for ever on a pipeline that is never done.
  ahead.declare(true);
  draw(device, ['stuck']);
  const stuck = ahead.declare(false);
  assert.equal(ahead.waits(stuck), true);
  time = 4000;
  assert.equal(ahead.waits(stuck), true);
  time = 5001;
  assert.equal(ahead.waits(stuck), false);
  assert.equal(ahead.waits(stuck), false);
  await finish(device);
});

test('a pipeline a frame came too early for is among the first the next visit waits for', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer, atOnce: 1 };
  const blends = Array.from({ length: FIRST + 10 }, (_, index) => 'blend' + index);
  const first = fakeDevice();
  const opened = open(first, options, blends);
  // Those a frame waits for are done, and the frame draws with two further down.
  await settle();
  for (let done = 0; done < FIRST; done++) first.pending.shift()();
  await settle();
  assert.equal(opened.ahead.waits(opened.declaration), false);
  draw(first, ['blend48', 'blend3', 'blend46']);
  assert.equal(first.calls.made.length, 2);
  assert.equal(opened.ahead.counts().late, 2);
  await finish(first);
  kept.flush();
  assert.equal(JSON.parse(kept.store.text).pipelines.length, 2);

  forgetPipelineJournals();
  const second = fakeDevice();
  const next = open(second, options, blends);
  await settle();
  const started = second.calls.ahead.map((descriptor) => descriptor.fragment.targets[0].blend);
  assert.equal(started.length, FIRST + 2, 'the first ones and the two the last visit drew with');
  assert.deepEqual(started.slice(FIRST), ['blend48', 'blend46']);
  for (let done = 0; done < FIRST; done++) second.pending.shift()();
  await settle();
  assert.equal(next.ahead.waits(next.declaration), true, 'the frame waits for those two as well');
  // One at a time from here on: the two are done before the next of the rest starts.
  assert.equal(second.calls.ahead.length, FIRST + 2);
  second.pending.shift()();
  second.pending.shift()();
  await settle();
  assert.equal(next.ahead.waits(next.declaration), false);
  draw(second, ['blend48', 'blend3', 'blend46']);
  assert.equal(second.calls.made.length, 0);
  await finish(second);
  assert.equal(second.calls.ahead.length, FIRST + 10, 'each is compiled once');
  assert.deepEqual(next.ahead.counts(), {
    declared: FIRST + 10,
    compiled: FIRST + 10,
    refused: 0,
    ahead: 3,
    late: 0,
    unseen: 0,
  });
  // They stay in the journal for as long as a visit draws with them.
  kept.flush();
  assert.deepEqual(
    JSON.parse(kept.store.text).pipelines.map(([age]) => age),
    [0, 0],
  );
});

test('of the pipelines of one fragment shader the first is compiled alone, then the others', async () => {
  forgetPipelineJournals();
  const options = { identity: 'runtime' };
  // The browser refuses the first pipeline of the shader `b`.
  const device = fakeDevice({
    refuse: (descriptor) => descriptor.fragment.targets[0].blend === 'b1',
  });
  const ahead = compileAhead(device, options);
  const code = 'fn vs_main() {}';
  const shader = (blend) => 'fs_' + blend[0];
  const asked = () => device.calls.ahead.map((descriptor) => descriptor.fragment.targets[0].blend);
  ahead.declare(true);
  draw(device, ['a1', 'a2', 'b1', 'a3', 'b2'], code, shader);
  const declaration = ahead.declare(false);
  await settle();
  assert.deepEqual(asked(), ['a1', 'b1'], 'one of each shader');
  assert.equal(ahead.waits(declaration), true, 'a frame waits for the others too');
  device.pending.shift()();
  await settle();
  assert.deepEqual(asked(), ['a1', 'b1', 'a2', 'a3'], 'all the others at once');
  // One that was refused holds the others of its shader back no longer.
  device.pending.shift()();
  await settle();
  assert.deepEqual(asked(), ['a1', 'b1', 'a2', 'a3', 'b2']);
  await finish(device);
  assert.equal(ahead.waits(declaration), false);
  assert.equal(ahead.counts().compiled, 4);

  // A shader that was compiled holds nothing back any more, on any device of the page.
  const second = fakeDevice();
  const next = compileAhead(second, options);
  next.declare(true);
  draw(second, ['a4', 'a5', 'a6'], code, shader);
  next.declare(false);
  assert.equal(second.calls.ahead.length, 3);
  await finish(second);
});

test('a pipeline the browser refuses leaves the journal, and a surface opens without one', async () => {
  forgetPipelineJournals();
  const kept = memory();
  const options = { identity: 'runtime', store: kept.store, defer: kept.defer };
  const first = fakeDevice();
  open(first, options);
  draw(first, ['over', 'plus']);
  kept.flush();
  forgetPipelineJournals();
  const device = fakeDevice({
    refuse: (descriptor) => descriptor.fragment.targets[0].blend === 'plus',
  });
  const { ahead } = open(device, options, ['screen']);
  await finish(device);
  kept.flush();
  assert.equal(JSON.parse(kept.store.text).pipelines.length, 1);
  assert.equal(ahead.counts().refused, 1);
  // A draw finds out itself what the browser has against it.
  assert.equal(draw(device, ['plus'])[0].pipeline.fragment.targets[0].blend, 'plus');
  assert.equal(ahead.counts().unseen, 1);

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
  assert.equal(compileAhead(bare, { identity: 'runtime' }), undefined);
  assert.deepEqual(Object.keys(bare), []);
});

test('a second device of the page compiles what the first one made', async () => {
  forgetPipelineJournals();
  const options = { identity: 'runtime' };
  const first = fakeDevice();
  open(first, options);
  draw(first, ['over', 'plus']);
  const second = fakeDevice();
  open(second, options);
  await finish(second);
  assert.equal(second.calls.ahead.length, 2);
  // A shader too long to keep is made by the renderer alone: its pipelines are not kept.
  const third = fakeDevice();
  open(third, { identity: 'long' });
  draw(third, ['over'], 'x'.repeat(70 * 1024));
  const fourth = fakeDevice();
  open(fourth, { identity: 'long' });
  await finish(fourth);
  assert.equal(fourth.calls.ahead.length, 0);
});
