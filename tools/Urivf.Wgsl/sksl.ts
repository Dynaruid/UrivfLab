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

/** The crate that writes SkSL. The compiler inside the CLI has only its module. */
export const crate = path.join(import.meta.dirname, 'sksl');
export const wasmName = 'urivf_sksl.wasm';

/**
 * The compiler's module. In a source checkout Cargo builds it, and checks the locked dependency
 * graph and whether it is current.
 */
export async function compilerModule(signal: AbortSignal) {
  if (!existsSync(path.join(crate, 'Cargo.toml'))) return path.join(import.meta.dirname, wasmName);
  const target = 'wasm32-unknown-unknown';
  const dest = path.join(crate, 'target');
  await promisify(execFile)(
    'cargo',
    ['build', '--locked', '--release', '--target', target, '--target-dir', dest],
    { cwd: crate, signal, timeout: 1_200_000, windowsHide: true },
  );
  return path.join(dest, target, 'release', wasmName);
}

/** What Naga checks in a source, beside the source itself, and writes from it. */
export interface NagaRequest {
  /** The fragment entry point of an effect. */
  fragment?: string | undefined;
  skia?: SkiaDefinition | undefined;
  /** Every entry point of a module that is no effect. */
  entryPoints?: string[] | undefined;
}

export async function compileNaga(
  source: string,
  { fragment, skia, entryPoints }: NagaRequest,
  signal: AbortSignal,
): Promise<SkiaOutput | undefined> {
  loaded ??= await WebAssembly.compile(await readFile(await compilerModule(signal)));
  signal.throwIfAborted();
  const wasm = new WebAssembly.Instance(loaded).exports as Compiler;
  const request = new TextEncoder().encode(JSON.stringify({ source, fragment, skia, entryPoints }));
  const start = wasm.input(request.byteLength);
  new Uint8Array(wasm.memory.buffer, start, request.byteLength).set(request);
  const result = wasm.compile();
  const reply = new Uint8Array(wasm.memory.buffer, result, wasm.output_size());
  const output = JSON.parse(new TextDecoder().decode(reply));
  if (output.error) throw new Error(output.error);
  return skia && { entryPoint: skia.entryPoint, coordinates: skia.coordinates, ...output };
}
