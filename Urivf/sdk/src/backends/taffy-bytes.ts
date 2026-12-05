// SPDX-License-Identifier: BSD-3-Clause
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
  type Counters = {
    calls: number;
    requestBytes: number;
    responseBytes: number;
    roundTripMs: number;
    failures: number;
  };
  const empty = (): Counters => ({
    calls: 0,
    requestBytes: 0,
    responseBytes: 0,
    roundTripMs: 0,
    failures: 0,
  });
  const captures = new Set<{ total: Counters; commands: Record<string, Counters> }>();

  return {
    measureHost() {
      const capture = { total: empty(), commands: Object.create(null) as Record<string, Counters> };
      captures.add(capture);
      return {
        finish() {
          captures.delete(capture);
          return {
            ...capture.total,
            commands: Object.fromEntries(
              Object.entries(capture.commands).map(([name, value]) => [name, { ...value }]),
            ),
          };
        },
      };
    },
    send(command: string, packet: Uint8Array) {
      if (!captures.size) return send(command, packet);
      const name = command.slice(command.indexOf('|') + 1);
      const active: Counters[] = [];
      for (const capture of captures)
        active.push(capture.total, (capture.commands[name] ??= empty()));
      const began = performance.now();
      for (const counters of active) {
        counters.calls++;
        counters.requestBytes += packet.byteLength;
      }
      const finish = (bytes: number, failed: boolean) => {
        const elapsed = performance.now() - began;
        for (const counters of active) {
          counters.responseBytes += bytes;
          counters.roundTripMs += elapsed;
          if (failed) counters.failures++;
        }
      };
      return send(command, packet).then(
        (result) => {
          const bytes =
            result instanceof ArrayBuffer || ArrayBuffer.isView(result)
              ? result.byteLength
              : Array.isArray(result)
                ? result.length
                : 0;
          finish(bytes, false);
          return result;
        },
        (error) => {
          finish(0, true);
          throw error;
        },
      );
    },
  };
}
