// SPDX-License-Identifier: BSD-3-Clause
import { measureTaffyTransport } from '@urivf/core/hosting/taffy';
import { PurePacketCache } from '@urivf/core/hosting/taffy.generated';
export function responseBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data instanceof Uint8Array) return data;
  if (!Array.isArray(data) || data.length > 64 * 1024 * 1024)
    throw new Error('Invalid native Taffy byte response');
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (!Number.isInteger(value) || value < 0 || value > 255)
      throw new Error('Invalid native Taffy byte');
    bytes[i] = value;
  }
  return bytes;
}

type Send = (command: string, packet: Uint8Array) => Promise<unknown>;
type Decoder<T> = (bytes: Uint8Array, generation: number) => T;

/** One bounded cache per native view. Keys contain every payload byte and the exact operation. */
export function cachedGeometry(send: Send) {
  const cache = new PurePacketCache(4096, 2 * 1024 * 1024);
  return <T>(
    command: string,
    packet: Uint8Array,
    generation: number,
    decode: Decoder<T>,
  ): T | Promise<T> =>
    cache.execute(command, packet, generation, decode, () =>
      send(command, packet).then(responseBytes),
    );
}

/** Counts actual IPC after the per-view cache. Idle views do not read a clock. */
export function measuredHost(send: Send) {
  const transport = measureTaffyTransport(() => performance.now());
  return {
    measureHost: transport.measureHost,
    send(command: string, packet: Uint8Array) {
      const finish = transport.start(command, packet.byteLength);
      if (!finish) return send(command, packet);
      try {
        return send(command, packet).then(
          (result) => {
            const bytes =
              result instanceof ArrayBuffer || ArrayBuffer.isView(result)
                ? result.byteLength
                : Array.isArray(result)
                  ? result.length
                  : 0;
            finish(bytes);
            return result;
          },
          (error) => {
            finish(0, true);
            throw error;
          },
        );
      } catch (error) {
        finish(0, true);
        throw error;
      }
    },
  };
}
