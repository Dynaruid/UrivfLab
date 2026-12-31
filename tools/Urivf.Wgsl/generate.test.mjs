// SPDX-License-Identifier: BSD-3-Clause
// Runs the generator an installed CLI has: the JavaScript `build.ts` writes, not this folder's.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const compiler = path.resolve(import.meta.dirname, '../../Urivf/sdk/tooling/cli/compiler');
const { appEffects, generateEffects, staleEffect, watchEffects } = await import(
  pathToFileURL(path.join(compiler, 'generate.js')).href
);

const shader = (body) =>
  `@fragment fn shade(@location(0) p:vec2f)->@location(0) vec4f {\n  return ${body};\n}\n`;
const red = shader('vec4f(p.x, 0.0, 0.0, 1.0)');
const green = shader('vec4f(0.0, p.y, 0.0, 1.0)');

/** An app folder with what the tests ask of it. */
function app(t) {
  const directory = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-effects-')),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const owner = appEffects(directory);
  const file = (name) => path.join(directory, name);
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), text);
  };
  const stages = [];
  return {
    directory,
    owner,
    file,
    write,
    read: (name) => fs.readFileSync(file('src/effects/' + name), 'utf8'),
    modules: () => (fs.existsSync(file('src/effects')) ? fs.readdirSync(file('src/effects')) : []),
    source: (name, text) => write('assets/shaders/' + name, text),
    define: (name, value) =>
      write(
        'assets/shaders/' + name + '.effect.json',
        JSON.stringify({
          schema: 1,
          assetId: name,
          entryPoint: 'shade',
          requiredBackends: ['webgl2-fragment'],
          ...value,
        }),
      ),
    remove: (name) => fs.rmSync(file('assets/shaders/' + name)),
    /** Generates and returns what the build log says it did. */
    async generate() {
      const { write } = process.stderr;
      stages.length = 0;
      process.stderr.write = (text) => stages.push(text);
      try {
        await generateEffects(owner, AbortSignal.timeout(1_200_000));
      } finally {
        process.stderr.write = write;
        // Nothing half made may stay behind, whether the effects compiled or not.
        if (fs.existsSync(file('.urivf')))
          assert.deepEqual(
            fs.readdirSync(file('.urivf')).filter((name) => name !== 'effects.json'),
            [],
          );
      }
      if (!stages.length) return;
      const { compiled, written, removed } = JSON.parse(stages[0].replace('[urivf:build] ', ''));
      return { compiled, written, removed };
    },
  };
}

test('an app without effects needs no output folder and loads no compiler', async (t) => {
  const empty = app(t);
  assert.equal(await empty.generate(), undefined);
  assert.deepEqual(fs.readdirSync(empty.directory), []);
  const loaded = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { registerHooks } from 'node:module';
const loaded = [];
registerHooks({ load: (url, context, next) => (loaded.push(url), next(url, context)) });
const { appEffects, generateEffects } = await import(${JSON.stringify(pathToFileURL(path.join(compiler, 'generate.js')).href)});
await generateEffects(appEffects(${JSON.stringify(empty.directory)}), new AbortController().signal);
console.log(JSON.stringify(loaded));`,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(loaded.status, 0, loaded.stderr);
  assert.doesNotMatch(loaded.stdout, /compiler\.js|sksl\.js|wgsl_reflect|\.wasm/);
});

test('only an effect whose inputs changed is compiled, and only a changed module is written', async (t) => {
  const it = app(t);
  it.source('red.wgsl', red);
  it.define('red');
  it.source('both_ways.wgsl', green);
  it.define('both_ways');
  assert.deepEqual(await it.generate(), { compiled: ['both_ways', 'red'], written: 2, removed: 0 });
  assert.deepEqual(it.modules(), ['both-ways.effect.ts', 'red.effect.ts']);
  const { default: made } = await import(pathToFileURL(it.file('src/effects/red.effect.ts')).href);
  assert.equal(made.assetId, 'red');
  assert.equal(made.wgsl, red);
  assert.match(made.webgl2.fragment, /^#version 300 es/);

  const old = new Date(1_000_000_000_000);
  const age = () => fs.utimesSync(it.file('src/effects/red.effect.ts'), old, old);
  const written = () => fs.statSync(it.file('src/effects/red.effect.ts')).mtimeMs !== +old;
  age();
  assert.deepEqual(await it.generate(), { compiled: [], written: 0, removed: 0 });
  assert.equal(staleEffect(it.owner), undefined);

  // What a killed build left is gone after the next one; `generate` checks the folder.
  it.write('.urivf/.effects-killed/0', red);
  assert.equal((await it.generate()).written, 0);

  it.source('red.wgsl', green);
  assert.equal(staleEffect(it.owner), 'assets/shaders/red.effect.json');
  assert.deepEqual(await it.generate(), { compiled: ['red'], written: 1, removed: 0 });
  assert.match(it.read('red.effect.ts'), /p\.y/);

  // Another spelling of the same definition compiles, and leaves the module alone.
  age();
  it.define('red', { requiredBackends: ['webgl2-fragment', 'webgpu-fragment'] });
  assert.deepEqual(await it.generate(), { compiled: ['red'], written: 0, removed: 0 });
  assert.equal(written(), false);
  it.define('red', { assetId: 'Renamed' });
  assert.deepEqual(await it.generate(), { compiled: ['red'], written: 1, removed: 0 });
  assert.match(it.read('red.effect.ts'), /Renamed/);

  // A module someone edited or deleted is made again.
  fs.appendFileSync(it.file('src/effects/red.effect.ts'), '// edited\n');
  assert.deepEqual(await it.generate(), { compiled: ['red'], written: 1, removed: 0 });
  assert.doesNotMatch(it.read('red.effect.ts'), /edited/);
  fs.rmSync(it.file('src/effects/red.effect.ts'));
  assert.deepEqual(await it.generate(), { compiled: ['red'], written: 1, removed: 0 });
});

test('effects of one source and users of a common file change together', async (t) => {
  const it = app(t);
  const tint = 'fn tint(v:f32)->vec4f { return vec4f(v, v, v, 1.0); }\n';
  it.source('common/tint.wgsl', tint);
  it.source(
    'pair.wgsl',
    red.replace('vec4f(p.x, 0.0, 0.0, 1.0)', 'tint(p.x)') + green.replace('fn shade', 'fn other'),
  );
  it.define('pair', { common: ['common/tint.wgsl'] });
  it.define('second', {
    source: 'pair.wgsl',
    common: ['common/tint.wgsl'],
    entryPoint: 'other',
  });
  it.source('alone.wgsl', red);
  it.define('alone');
  assert.equal((await it.generate()).written, 3);

  it.source('common/tint.wgsl', tint.replace('v, v, v', 'v, v, 0.0'));
  assert.deepEqual((await it.generate()).compiled, ['pair', 'second']);
  assert.match(it.read('pair.effect.ts'), /v, v, 0\.0/);
  it.source('pair.wgsl', fs.readFileSync(it.file('assets/shaders/pair.wgsl'), 'utf8') + '\n');
  assert.deepEqual((await it.generate()).compiled, ['pair', 'second']);

  // One mistake in what they share is one error.
  it.source('common/tint.wgsl', tint.replace('v, v, v', 'v, v, missing'));
  await assert.rejects(it.generate(), (error) => {
    assert.equal(error.message.match(/tint\.wgsl:1:\d+: \[/g).length, 1);
    return true;
  });
});

test('a deleted effect takes its own module along and nothing else', async (t) => {
  const it = app(t);
  for (const name of ['red', 'green']) {
    it.source(name + '.wgsl', name === 'red' ? red : green);
    it.define(name);
  }
  await it.generate();
  it.write('src/effects/own.effect.ts', 'export default {};\n');
  it.write('src/effects/own.ts', 'export {};\n');
  // A copy under another name is not what the generator wrote.
  fs.copyFileSync(it.file('src/effects/red.effect.ts'), it.file('src/effects/copy.effect.ts'));
  it.remove('red.effect.json');
  it.remove('red.wgsl');
  assert.deepEqual(await it.generate(), { compiled: [], written: 0, removed: 1 });
  assert.deepEqual(it.modules(), ['copy.effect.ts', 'green.effect.ts', 'own.effect.ts', 'own.ts']);

  // A source that goes without its definition is a mistake, and changes nothing.
  it.remove('green.wgsl');
  await assert.rejects(it.generate(), /green\.effect\.json:1:1 .*green\.wgsl/);
  assert.ok(it.modules().includes('green.effect.ts'));
  it.remove('green.effect.json');
  assert.deepEqual(await it.generate(), { compiled: [], written: 0, removed: 1 });
  assert.equal(await it.generate(), undefined);
});

test('an effect that fails keeps every module, names each error and recovers', async (t) => {
  const it = app(t);
  for (const name of ['first', 'second', 'third']) {
    it.source(name + '.wgsl', red);
    it.define(name);
  }
  await it.generate();
  const before = it.modules().map((name) => it.read(name));
  it.source('first.wgsl', green);
  it.source('second.wgsl', shader('missing'));
  it.source('third.wgsl', shader('unknown'));
  await assert.rejects(it.generate(), (error) => {
    assert.match(error.message, /second\.wgsl:2:\d+: .*missing/s);
    assert.match(error.message, /third\.wgsl:2:\d+: .*unknown/s);
    return true;
  });
  assert.deepEqual(
    it.modules().map((name) => it.read(name)),
    before,
  );
  it.source('second.wgsl', red);
  it.source('third.wgsl', green);
  assert.deepEqual(await it.generate(), {
    compiled: ['first', 'third'],
    written: 2,
    removed: 0,
  });

  const stopped = AbortSignal.abort(new Error('stopped'));
  it.source('first.wgsl', red);
  await assert.rejects(generateEffects(it.owner, stopped));
  assert.match(it.read('first.effect.ts'), /p\.y/);
  assert.deepEqual(fs.readdirSync(it.file('.urivf')), ['effects.json']);
});

test('files of others, names that meet and paths outside the folder are refused', async (t) => {
  const it = app(t);
  it.source('red.wgsl', red);
  it.define('red');
  it.write('src/effects/red.effect.ts', 'export default {};\n');
  await assert.rejects(it.generate(), /Refusing to replace a file/);
  assert.equal(it.read('red.effect.ts'), 'export default {};\n');
  fs.rmSync(it.file('src/effects/red.effect.ts'));

  it.source('a_b.wgsl', red);
  it.source('a-b.wgsl', red);
  it.define('a_b');
  it.define('a-b');
  await assert.rejects(it.generate(), /same module as a-b\.effect\.json: a-b\.effect\.ts/);
  it.remove('a_b.effect.json');

  it.write('outside.wgsl', red);
  for (const source of ['../../outside.wgsl', it.file('outside.wgsl'), 'missing.wgsl', 7]) {
    it.define('red', { source });
    await assert.rejects(it.generate(), /red\.effect\.json:1:1 \[effect definition\]/);
  }
  it.define('red', { common: ['../../outside.wgsl'] });
  await assert.rejects(it.generate(), /red\.effect\.json:1:1 \[effect definition\]/);
  assert.deepEqual(it.modules(), []);

  // A folder link out of the shaders, which Windows lets anyone make.
  it.write('elsewhere/red.wgsl', red);
  fs.symlinkSync(it.file('elsewhere'), it.file('assets/shaders/linked'), 'junction');
  it.define('red', { source: 'linked/red.wgsl' });
  await assert.rejects(it.generate(), /red\.effect\.json:1:1 \[effect definition\]/);
  it.define('red');
  fs.rmSync(it.file('src'), { recursive: true });
  fs.mkdirSync(it.file('src'));
  fs.symlinkSync(it.file('elsewhere'), it.file('src/effects'), 'junction');
  await assert.rejects(it.generate());
  assert.deepEqual(fs.readdirSync(it.file('elsewhere')), ['red.wgsl']);
});

test('the watcher takes sources and definitions, one run at a time, and reports a repair', async (t) => {
  const it = app(t);
  const stop = new AbortController();
  t.after(() => stop.abort());
  const events = [];
  let running = 0;
  let next = Promise.withResolvers();
  let failure;
  const settle = (event) => {
    events.push(event);
    next.resolve();
    next = Promise.withResolvers();
  };
  const changed = watchEffects(it.owner, {
    async generate() {
      assert.equal(++running, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running--;
      events.push('generate');
      if (failure) throw failure;
    },
    report: (error) => settle(error.message),
    clear: () => settle('clear'),
    signal: stop.signal,
  });
  for (const other of ['src/effects/red.effect.ts', 'src/red.wgsl', 'assets/shaders/red.sksl'])
    changed(it.file(other));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(events, []);

  let settled = next.promise;
  changed(it.file('assets/shaders/red.wgsl'));
  changed(it.file('assets/shaders/red.effect.json'));
  changed(it.file('assets/shaders/common/tint.wgsl'));
  await settled;
  assert.deepEqual(events, ['generate', 'clear']);

  failure = new Error('broken');
  settled = next.promise;
  changed(it.file('assets/shaders/red.wgsl'));
  await settled;
  failure = undefined;
  settled = next.promise;
  changed(it.file('assets/shaders/red.wgsl'));
  await settled;
  assert.deepEqual(events.slice(2), ['generate', 'broken', 'generate', 'clear']);

  stop.abort();
  changed(it.file('assets/shaders/red.wgsl'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(events.length, 6);
});
