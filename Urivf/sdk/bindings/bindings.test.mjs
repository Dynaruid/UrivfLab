// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { generateBindings } from './generate.mjs';
import { invokeBinding } from './client.js';

test('a Rust signature change updates both clients and invalidates the old package', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-bindings-')));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    const file = path.join(root, 'src/urivf_commands.rs');
    const declare = (type) =>
      fs.writeFileSync(
        file,
        [
          'pub const NAMESPACE: &str = "test.echo";',
          'pub fn echo(value: ' + type + ') -> Result<' + type + ', BackendError> { Ok(value) }',
        ].join('\n'),
      );
    declare('i32');
    const out = generateBindings(root);
    declare('Vec<Option<String>>');
    assert.throws(() => generateBindings(root, { check: true }), /stale/);
    generateBindings(root);
    assert.match(
      fs.readFileSync(path.join(out, 'index.d.ts'), 'utf8'),
      /input: Array<string \| null>/,
    );
    assert.match(
      fs.readFileSync(path.join(out, 'registry.rs'), 'utf8'),
      /std::vec::Vec<::std::option::Option<::std::string::String>>/,
    );
    generateBindings(root, { check: true });
    declare('u128');
    assert.throws(() => generateBindings(root), /echo: Unsupported Urivf wire type u128/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('typed calls validate both JSON boundaries and preserve backend errors', async () => {
  const call = (value, invoke) =>
    invokeBinding('test.echo', ['Vec', ['Option', 'i64']], 'bool', value, invoke);
  await assert.rejects(call([Number.MAX_SAFE_INTEGER + 1], assert.fail), RangeError);
  await assert.rejects(
    call([null], async () => null),
    TypeError,
  );
  const failure = new Error('backend rejected input');
  await assert.rejects(
    call([1], async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.equal(
    await call([null, -1], async (name, value) => {
      assert.equal(name, 'test.echo');
      assert.deepEqual(value, [null, -1]);
      return true;
    }),
    true,
  );
});
