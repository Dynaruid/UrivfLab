// SPDX-License-Identifier: BSD-3-Clause
import { measureTaffyTransport } from '@urivf/core/hosting/taffy';
import { PurePacketCache } from '@urivf/core/hosting/taffy.generated';
/** Android's message bridge carries JSON only. Its packets travel as base64 text. */
export function packetText(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(text);
}

export function responseBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data instanceof Uint8Array) return data;
  if (typeof data !== 'string' || data.length > 96 * 1024 * 1024)
    throw new Error('Invalid native Taffy byte response');
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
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
                : typeof result === 'string'
                  ? Math.floor((result.replace(/=+$/, '').length * 3) / 4)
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
