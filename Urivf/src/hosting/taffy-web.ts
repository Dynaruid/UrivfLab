/// <reference lib="dom" />
// SPDX-License-Identifier: BSD-3-Clause
import { taffyVersion } from './taffy.generated.ts';
import {
  createEngineSession,
  measureTaffyTransport,
  TaffyEngineError,
  type TaffyEngine,
} from './taffy.ts';

/** One engine instance. `observe` reports each call to the frame diagnostics. */
function bind(
  instance: WebAssembly.Instance,
  observe?: ReturnType<typeof measureTaffyTransport>,
): TaffyEngine {
  const exports = instance.exports;
  function endpoint(name: string): (argument?: number) => number {
    const fn = exports[name];
    if (typeof fn !== 'function') throw new Error('Web Taffy missing WASM export ' + name);
    return fn as (argument?: number) => number;
  }
  if (endpoint('taffy_version')() >>> 0 !== taffyVersion)
    throw new Error('Web Taffy ABI version mismatch');
  const memory = exports.memory;
  if (!(memory instanceof WebAssembly.Memory)) throw new Error('Web Taffy missing WASM memory');
  const reserve = endpoint('taffy_reserve');
  const result = endpoint('taffy_result');
  const errorLength = endpoint('taffy_error_length');
  const failedNode = endpoint('taffy_failed_node');
  return {
    call(operation, packet) {
      const finish = observe?.start(operation, packet.byteLength);
      try {
        const address = reserve(packet.length) >>> 0;
        if (!address) throw new Error('Web Taffy request exceeds WASM memory limit');
        new Uint8Array(memory.buffer, address, packet.length).set(packet);
        const length = endpoint(operation)() >>> 0;
        const start = result() >>> 0;
        if (!length) {
          const error = new Uint8Array(memory.buffer, start, errorLength());
          throw new TaffyEngineError(
            'Web Taffy ' + operation + ': ' + new TextDecoder().decode(error),
            failedNode() >>> 0 || null,
          );
        }
        const bytes = new Uint8Array(memory.buffer, start, length);
        finish?.(length);
        return bytes;
      } catch (error) {
        finish?.(0, true);
        throw error;
      }
    },
  };
}

/** One engine instance without a session, for a caller that sends its own packets. */
export function webTaffyEngine(module: WebAssembly.Module): TaffyEngine {
  return bind(new WebAssembly.Instance(module));
}

export function webTaffySession(module: WebAssembly.Module) {
  const transport = measureTaffyTransport(() => performance.now());
  const session = createEngineSession(bind(new WebAssembly.Instance(module), transport));
  return Object.assign(session, { measureHost: transport.measureHost });
}

/**
 * The layout engine for a view inside a native host's WebView. It is the only
 * engine of a native app: without it the app does not start.
 * A WebView main thread admits only asynchronous instantiation of this module.
 */
export async function loadWebViewTaffy(url: URL, signal?: AbortSignal) {
  let module: WebAssembly.Module;
  try {
    const response = await fetch(url, { redirect: 'error', ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    module = await WebAssembly.compile(await response.arrayBuffer());
  } catch (cause) {
    throw new Error('Urivf layout engine initialization failed at ' + url, { cause });
  }
  return async () => {
    const transport = measureTaffyTransport(() => performance.now());
    const session = createEngineSession(bind(await WebAssembly.instantiate(module), transport));
    return Object.assign(session, { measureHost: transport.measureHost });
  };
}

export async function loadWebTaffy(url: URL, signal?: AbortSignal) {
  try {
    const response = await fetch(url, { redirect: 'error', ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const module = await WebAssembly.compile(await response.arrayBuffer());
    return () => webTaffySession(module);
  } catch (cause) {
    throw new Error('Web Taffy initialization failed at ' + url, { cause });
  }
}
