// SPDX-License-Identifier: BSD-3-Clause
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export interface SkiaDefinition {
  coordinates: 'local' | 'mesh';
  entryPoint: string;
  children: { name: string; sample: string }[];
}

export interface SkiaOutput {
  coordinates: SkiaDefinition['coordinates'];
  entryPoint: string;
  source: string;
  bindings: {
    children: string[];
    floatCount: number;
    wgslSize: number;
    uniforms: {
      name: string;
      sourceName: string;
      type: string;
      wgslOffset: number;
      floatOffset: number;
      floatCount: number;
    }[];
  };
}

interface Compiler extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  input: (size: number) => number;
  compile: () => number;
  output_size: () => number;
}

let loaded: WebAssembly.Module | undefined;

// Source checkout only. Cargo checks the locked dependency graph and source
// freshness. A packaged compiler needs only the .wasm next to this module.
async function loadCompiler(signal: AbortSignal) {
  const cwd = path.join(import.meta.dirname, 'sksl');
  let file = path.join(import.meta.dirname, 'urivf_sksl.wasm');
  if (existsSync(path.join(cwd, 'Cargo.toml'))) {
    const target = 'wasm32-unknown-unknown';
    const dest = path.join(cwd, 'target');
    await promisify(execFile)(
      'cargo',
      ['build', '--locked', '--release', '--target', target, '--target-dir', dest],
      {
        cwd,
        signal,
        timeout: 1_200_000,
        windowsHide: true,
      },
    );
    file = path.join(dest, target, 'release', 'urivf_sksl.wasm');
  }
  return WebAssembly.compile(await readFile(file));
}

export async function compileNaga(
  source: string,
  fragment: string | undefined,
  skia: SkiaDefinition | undefined,
  signal: AbortSignal,
): Promise<SkiaOutput | undefined> {
  loaded ??= await loadCompiler(signal);
  signal.throwIfAborted();
  const wasm = new WebAssembly.Instance(loaded).exports as Compiler;
  const request = new TextEncoder().encode(JSON.stringify({ source, fragment, skia }));
  const start = wasm.input(request.byteLength);
  new Uint8Array(wasm.memory.buffer, start, request.byteLength).set(request);
  const result = wasm.compile();
  const reply = new Uint8Array(wasm.memory.buffer, result, wasm.output_size());
  const output = JSON.parse(new TextDecoder().decode(reply));
  if (output.error) throw new Error(output.error);
  return skia && { entryPoint: skia.entryPoint, coordinates: skia.coordinates, ...output };
}
