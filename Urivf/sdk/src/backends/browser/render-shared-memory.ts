// SPDX-License-Identifier: BSD-3-Clause

export function sharedArrayBufferConstructor(
  realm: Pick<typeof globalThis, 'SharedArrayBuffer' | 'WebAssembly'>,
): SharedArrayBufferConstructor {
  const constructor = realm.SharedArrayBuffer;
  if (typeof constructor === 'function') return constructor;

  // Some isolated WebViews hide the global constructor. Shared Wasm memory still exposes it.
  const { buffer } = new realm.WebAssembly.Memory({ initial: 0, maximum: 0, shared: true });
  if (Object.prototype.toString.call(buffer) !== '[object SharedArrayBuffer]')
    throw new Error('WebAssembly shared memory is unavailable');
  return buffer.constructor as SharedArrayBufferConstructor;
}

/** Check both allocation and structured cloning, including WebKit's shared Wasm memory path. */
export function canShareArrayBuffer(
  realm: Pick<
    typeof globalThis,
    'isSecureContext' | 'crossOriginIsolated' | 'structuredClone' | 'WebAssembly'
  >,
): boolean {
  if (!realm.isSecureContext || !realm.crossOriginIsolated) return false;
  try {
    const { buffer } = new realm.WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    if (Object.prototype.toString.call(buffer) !== '[object SharedArrayBuffer]') return false;
    const word = new Int32Array(buffer, 0, 1);
    const copy = new Int32Array(realm.structuredClone(word.buffer));
    Atomics.store(word, 0, 1);
    return Atomics.load(copy, 0) === 1;
  } catch {
    return false;
  }
}
