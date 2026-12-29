// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { create } from 'tar';
import { findWasiSdk, installArchive, wasiSdkProblem, wasiSdkRelease } from '../eng/wasi-sdk.mjs';

const clang = process.platform === 'win32' ? 'clang.exe' : 'clang';

function writeSdk(directory, version) {
  fs.mkdirSync(path.join(directory, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(directory, 'share/wasi-sysroot/include'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'VERSION'), version + '\nllvm: 0\n');
  fs.writeFileSync(path.join(directory, 'bin', clang), 'clang');
  fs.writeFileSync(path.join(directory, 'share/wasi-sysroot/include/errno.h'), '');
}

/** A folder, and a server of one archive that holds an SDK as its release does. */
async function fixture(context, respond, prepare) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-wasi-')));
  context.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  writeSdk(path.join(root, 'source/wasi-sdk-33.0-system'), '33.0+m');
  prepare?.(path.join(root, 'source/wasi-sdk-33.0-system'));
  const file = path.join(root, 'source.tar.gz');
  await create({ file, gzip: true, cwd: path.join(root, 'source') }, ['wasi-sdk-33.0-system']);
  const content = fs.readFileSync(file);
  const server = http.createServer((request, response) =>
    respond ? respond(response, content) : response.end(content),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const cache = path.join(root, 'cache');
  return {
    cache,
    destination: path.join(cache, 'wasi-sdk'),
    archive: {
      url: `http://127.0.0.1:${server.address().port}/`,
      bytes: content.byteLength,
      sha256: createHash('sha256').update(content).digest('hex'),
    },
  };
}

test('an archive is installed without its top folder and replaces a partial one', async (context) => {
  const { archive, cache, destination } = await fixture(context);
  fs.mkdirSync(path.join(destination, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(destination, 'bin/partial'), '');
  assert.equal(wasiSdkRelease(destination), undefined);
  await installArchive(archive, destination);
  assert.equal(wasiSdkRelease(destination), '33.0+m');
  assert.equal(fs.existsSync(path.join(destination, 'bin/partial')), false);
  assert.deepEqual(fs.readdirSync(cache), ['wasi-sdk']);
});

test('the links of an archive are made inside it, and one that leads outside is refused', async (context) => {
  // The tools of the SDK for Linux and macOS: a link to a link to the program.
  const chain = (sdk) => {
    fs.renameSync(path.join(sdk, 'bin', clang), path.join(sdk, 'bin/clang-22'));
    fs.symlinkSync('clang-22', path.join(sdk, 'bin', clang));
    fs.symlinkSync(clang, path.join(sdk, 'bin/clang++'));
  };
  let linked;
  try {
    linked = await fixture(context, undefined, chain);
  } catch (error) {
    // Windows makes links only for an administrator or in developer mode; its SDK has none.
    if (error.code === 'EPERM') return context.skip('this account cannot make symbolic links');
    throw error;
  }
  await installArchive(linked.archive, linked.destination);
  const bin = path.join(linked.destination, 'bin');
  assert.equal(fs.readlinkSync(path.join(bin, 'clang++')), clang);
  assert.equal(fs.readFileSync(path.join(bin, 'clang++'), 'utf8'), 'clang');

  for (const target of ['../..', '../../..', path.resolve('/'), 'absent']) {
    const { archive, cache, destination } = await fixture(context, undefined, (sdk) =>
      fs.symlinkSync(target, path.join(sdk, 'bin/out')),
    );
    await assert.rejects(installArchive(archive, destination), /holds a link/, target);
    assert.deepEqual(fs.readdirSync(cache), []);
  }
});

test('an archive that differs from its pinned digest is refused', async (context) => {
  const { archive, cache, destination } = await fixture(context);
  await assert.rejects(
    installArchive({ ...archive, sha256: '0'.repeat(64) }, destination),
    /does not match its pinned digest/,
  );
  await assert.rejects(
    installArchive({ ...archive, bytes: archive.bytes + 1 }, destination),
    /does not match its pinned digest/,
  );
  assert.deepEqual(fs.readdirSync(cache), []);
});

test('a refused or interrupted download leaves nothing behind', async (context) => {
  const missing = await fixture(context, (response) => {
    response.statusCode = 404;
    response.end();
  });
  await assert.rejects(installArchive(missing.archive, missing.destination), /status 404/);
  assert.deepEqual(fs.readdirSync(missing.cache), []);

  const controller = new AbortController();
  const stalled = await fixture(context, (response, content) => {
    response.write(content.subarray(0, 10));
    setTimeout(() => controller.abort(), 50);
  });
  await assert.rejects(
    installArchive(stalled.archive, stalled.destination, controller.signal),
    (error) => error.name === 'AbortError',
  );
  assert.deepEqual(fs.readdirSync(stalled.cache), []);
});

test('WASI_SDK_PATH names the SDK, and one it does not hold is not installed', (context) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-wasi-')));
  const previous = process.env.WASI_SDK_PATH;
  context.after(() => {
    if (previous === undefined) delete process.env.WASI_SDK_PATH;
    else process.env.WASI_SDK_PATH = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  process.env.WASI_SDK_PATH = root;
  assert.match(wasiSdkProblem(), /at WASI_SDK_PATH/);
  writeSdk(root, '32.0');
  assert.equal(findWasiSdk(), undefined);
  writeSdk(root, '33.0+m');
  assert.equal(findWasiSdk(), root);
  assert.equal(wasiSdkProblem(), undefined);
});
