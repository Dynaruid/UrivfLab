/// <reference lib="dom" />
// SPDX-License-Identifier: BSD-3-Clause
import { bentoVersion } from './bento.generated.ts';
import {
  createEngineSession,
  measureBentoTransport,
  BentoEngineError,
  type BentoEngine,
} from './bento.ts';

/** One engine instance. `observe` reports each call to the frame diagnostics. */
function bind(
  instance: WebAssembly.Instance,
  observe?: ReturnType<typeof measureBentoTransport>,
): BentoEngine {
  const exports = instance.exports;
  function endpoint(name: string): (argument?: number) => number {
    const fn = exports[name];
    if (typeof fn !== 'function') throw new Error('Web Bento missing WASM export ' + name);
    return fn as (argument?: number) => number;
  }
  if (endpoint('bento_version')() >>> 0 !== bentoVersion)
    throw new Error('Web Bento ABI version mismatch');
  const memory = exports.memory;
  if (!(memory instanceof WebAssembly.Memory)) throw new Error('Web Bento missing WASM memory');
  const reserve = endpoint('bento_reserve');
  const result = endpoint('bento_result');
  const errorLength = endpoint('bento_error_length');
  const failedNode = endpoint('bento_failed_node');
  return {
    call(operation, packet) {
      const finish = observe?.start(operation, packet.byteLength);
      try {
        const address = reserve(packet.length) >>> 0;
        if (!address) throw new Error('Web Bento request exceeds WASM memory limit');
        new Uint8Array(memory.buffer, address, packet.length).set(packet);
        const length = endpoint(operation)() >>> 0;
        const start = result() >>> 0;
        if (!length) {
          const error = new Uint8Array(memory.buffer, start, errorLength());
          throw new BentoEngineError(
            'Web Bento ' + operation + ': ' + new TextDecoder().decode(error),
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
export function webBentoEngine(module: WebAssembly.Module): BentoEngine {
  return bind(new WebAssembly.Instance(module));
}

export function webBentoSession(module: WebAssembly.Module) {
  const transport = measureBentoTransport(() => performance.now());
  const session = createEngineSession(bind(new WebAssembly.Instance(module), transport));
  return Object.assign(session, { measureHost: transport.measureHost });
}

/**
 * The layout engine for a view inside a native host's WebView. It is the only
 * engine of a native app: without it the app does not start.
 * A WebView main thread admits only asynchronous instantiation of this module.
 */
export async function loadWebViewBento(url: URL, signal?: AbortSignal) {
  let module: WebAssembly.Module;
  try {
    const response = await fetch(url, { redirect: 'error', ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    module = await WebAssembly.compile(await response.arrayBuffer());
  } catch (cause) {
    throw new Error('Urivf layout engine initialization failed at ' + url, { cause });
  }
  return async () => {
    const transport = measureBentoTransport(() => performance.now());
    const session = createEngineSession(bind(await WebAssembly.instantiate(module), transport));
    return Object.assign(session, { measureHost: transport.measureHost });
  };
}

export async function loadWebBento(url: URL, signal?: AbortSignal) {
  try {
    const response = await fetch(url, { redirect: 'error', ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const module = await WebAssembly.compile(await response.arrayBuffer());
    return () => webBentoSession(module);
  } catch (cause) {
    throw new Error('Web Bento initialization failed at ' + url, { cause });
  }
}
