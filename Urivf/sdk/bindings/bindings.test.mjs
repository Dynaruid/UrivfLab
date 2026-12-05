// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { execute } from '../tooling/cli/src/commands.mjs';
import { generateBindings, generateTaffyBindings } from './generate.mjs';
import { invokeBinding } from './client.js';
import { tauriBuiltins, wasmBuiltins } from '../src/backends/generated/builtins.ts';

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
    declare('String');
    fs.appendFileSync(file, '\npub enum String { Text }');
    generateBindings(root);
    assert.match(fs.readFileSync(path.join(out, 'index.d.ts'), 'utf8'), /type String = "Text"/);
    declare('Payload');
    fs.appendFileSync(file, '\n#[cfg(windows)] use crate::native::Payload;');
    assert.throws(() => generateBindings(root), /echo: Conditional import of wire type Payload/);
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

test(
  'Serde models agree across the generated client, Rust registry and package checks',
  { timeout: 1_200_000 },
  async () => {
    const root = fs.mkdtempSync(path.join(import.meta.dirname, '.model-'));
    try {
      fs.mkdirSync(path.join(root, 'src'));
      const write = (file, contents) => fs.writeFileSync(path.join(root, file), contents);
      write(
        'Cargo.toml',
        [
          '[package]',
          'name = "binding-model-test"',
          'version = "0.1.0"',
          'edition = "2021"',
          '[workspace]',
          '[dependencies]',
          'serde = { version = "1", features = ["derive"] }',
          'urivf-platform-core = { path = "../../../platform/core" }',
        ].join('\n'),
      );
      write(
        'src/urivf_commands.rs',
        `
use crate::models::Record;
use urivf_platform_core::BackendError;
pub const NAMESPACE: &str = "test";
pub fn echo(value: Record) -> Result<Record, BackendError> { Ok(value) }
pub fn nonfinite(mut value: Record) -> Result<Record, BackendError> {
    value.weights.push(Some(f64::INFINITY)); Ok(value)
}
`,
      );
      const models = `
use serde::{Deserialize, Serialize};
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Host { NativeDesktop, #[serde(rename = "manual")] SomeOther }
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub read_api: Host,
    #[serde(rename = "items:list")] pub wire_items: Vec<Option<i64>>,
    pub weights: Vec<Option<f64>>,
}
`;
      write('src/models.rs', models);
      write(
        'src/lib.rs',
        `
mod urivf_commands;
mod models;
include!("../bindings/registry.rs");
#[test]
fn wire() {
    use urivf_platform_core::{json, Registry};
    let mut registry = Registry::default();
    register(&mut registry);
    let mut value = json!({"readApi":"native-desktop","items:list":[null,-42],"weights":[null,0.25]});
    assert_eq!(registry.invoke("test.echo", value.clone()).unwrap(), value);
    assert_eq!(registry.invoke("test.nonfinite", value.clone()).unwrap_err().code, "invalid-result");
    value["readApi"] = json!("manual");
    assert_eq!(registry.invoke("test.echo", value.clone()).unwrap(), value);
    value["items:list"] = json!([1u64 << 53]);
    assert_eq!(registry.invoke("test.echo", value.clone()).unwrap_err().code, "invalid-arguments");
    value["items:list"] = json!([]);
    value["readApi"] = json!("some-other");
    assert_eq!(registry.invoke("test.echo", value).unwrap_err().code, "invalid-arguments");
}
`,
      );
      const out = generateBindings(root);
      const ts = fs.readFileSync(path.join(out, 'index.d.ts'), 'utf8');
      assert.match(ts, /"readApi": Host/);
      assert.match(ts, /"items:list": Array<number \| null>/);
      assert.match(ts, /"native-desktop" \| "manual"/);
      const { commands } = await import(pathToFileURL(path.join(out, 'index.js')));
      const value = { readApi: 'manual', 'items:list': [42, null], weights: [null, 0.25] };
      assert.deepEqual(await commands.echo(value, async (_, input) => input), value);
      for (const invalid of [
        { ...value, readApi: 'some-other' },
        { ...value, 'items:list': [2 ** 53] },
        { ...value, weights: [NaN] },
        { ...value, weights: {} },
        { readApi: 'manual' },
      ]) {
        await assert.rejects(commands.echo(invalid, assert.fail), /test.echo input/);
        await assert.rejects(
          commands.echo(value, async () => invalid),
          /test.echo result/,
        );
      }
      await execute('cargo', ['test', '--offline', '--quiet'], { cwd: root });
      write(
        'src/models.rs',
        models.replace('wire_items: Vec<Option<i64>>', 'wire_items: Vec<Option<String>>'),
      );
      assert.throws(() => generateBindings(root, { check: true }), /stale/);
      for (const [before, after, expected] of [
        [
          'Vec<Option<i64>>',
          'Vec<Option<i128>>',
          /Record: wire_items: Unsupported Urivf wire type i128/,
        ],
        ['rename = "items:list"', 'skip', /Record: wire_items: serde/],
        ['NativeDesktop,', 'NativeDesktop(i32),', /Host: NativeDesktop: expected unit variant/],
      ]) {
        write('src/models.rs', models.replace(before, after));
        assert.throws(() => generateBindings(root), expected);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test('the policy client binds the platform entry point and validates both transports', async () => {
  const input = {
    host: 'native-desktop',
    readApi: true,
    writeApi: false,
    readPermission: 'granted',
    writePermission: 'unavailable',
  };
  const output = { read: true, write: false, preflight: 'read' };
  let reply = output,
    calls = 0,
    checks = 0;
  const wasm = wasmBuiltins(
    {
      clipboard_policy(json) {
        calls++;
        assert.deepEqual(JSON.parse(json), input);
        return JSON.stringify(reply);
      },
    },
    () => {
      checks++;
    },
  );
  const tauri = tauriBuiltins(async (route, args) => {
    calls++;
    assert.equal(route, 'plugin:urivf-platform|clipboard_policy');
    assert.deepEqual(args, { input });
    return reply;
  });
  for (const client of [wasm, tauri]) {
    reply = output;
    assert.deepEqual(await client.clipboard_policy(input), output);
    await assert.rejects(
      client.clipboard_policy({ ...input, host: 'NativeDesktop' }),
      /input.host/,
    );
    reply = { ...output, preflight: 'permission_required' };
    await assert.rejects(client.clipboard_policy(input), /result.preflight/);
  }
  assert.equal(calls, 4);
  assert.equal(checks, 2);
});

test('Taffy layout contract changes invalidate the generated packets and both target adapters', () => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'urivf-taffy-schema-')));
  try {
    for (const folder of [
      'engine/taffy/src',
      'src/hosting',
      'sdk/src/backends/generated',
      'platform/tauri',
      'sdk/tooling/cli/src',
    ])
      fs.mkdirSync(path.join(workspace, folder), { recursive: true });
    const input = path.join(workspace, 'engine/taffy/src/urivf_commands.rs');
    const declare = (field) =>
      fs.writeFileSync(
        input,
        'pub const NAMESPACE:&str="urivf.taffy";\n' +
          'pub struct Sample { pub ' +
          field +
          ': f64 }\n' +
          'pub fn measure(input:Sample)->Result<Sample,BackendError>{Ok(input)}\n',
      );
    declare('height');
    generateTaffyBindings({ workspace });
    generateTaffyBindings({ workspace, check: true });
    const read = (file) => fs.readFileSync(path.join(workspace, file), 'utf8');
    const old = read('src/hosting/taffy.generated.ts');
    declare('width');
    assert.throws(() => generateTaffyBindings({ workspace, check: true }), /stale/);
    generateTaffyBindings({ workspace });
    assert.notEqual(read('src/hosting/taffy.generated.ts'), old);
    assert.match(read('engine/taffy/bindings/packet.rs'), /width/);
    assert.match(read('platform/tauri/taffy_generated.rs'), /urivf_taffy::packet::measure/);
    assert.match(read('src/hosting/taffy-web.generated.ts'), /measure/);
    generateTaffyBindings({ workspace, check: true });
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
