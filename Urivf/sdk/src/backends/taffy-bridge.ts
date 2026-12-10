// SPDX-License-Identifier: BSD-3-Clause
import type { TaffyEngine } from '@urivf/core/hosting/taffy';
import { packetText } from './taffy-bytes.ts';

type Observe = (
  operation: string,
  requestBytes: number,
) => ((bytes: number, failed?: boolean) => void) | undefined;

/** Raw bytes of one request. Larger packets continue over several calls. */
const chunkBytes = 24 * 1024;
const partial = 1;
const header = 'x-urivf-layout';
const names = new TextEncoder();

/**
 * The host's layout engine behind blocking requests to its custom protocol.
 * Each call returns the reply packet, as a WASM engine in this realm would.
 * The wire format is documented at `taffy_session::bridge`.
 */
export function openLayoutBridge(url: string, token: string, observe?: Observe): TaffyEngine {
  if (!/^[0-9a-f]{32}$/.test(token)) throw new Error('Invalid layout bridge token');
  const key = Uint8Array.from(token.match(/../g)!, (byte) => Number.parseInt(byte, 16));
  function send(flags: number, frames: Uint8Array): Uint8Array {
    const payload = new Uint8Array(17 + frames.length);
    payload.set(key);
    payload[16] = flags;
    payload.set(frames, 17);
    const request = new XMLHttpRequest();
    request.open('POST', url, false);
    // A blocking request has no binary response type. Each character carries one byte.
    request.overrideMimeType('text/plain; charset=x-user-defined');
    request.setRequestHeader(header, packetText(payload));
    request.send();
    if (request.status !== 200) throw new Error('Layout bridge HTTP ' + request.status);
    const text = request.responseText;
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  }
  return {
    call(operation, packet) {
      const finish = observe?.(operation, packet.byteLength);
      try {
        const name = names.encode(operation);
        const frames = new Uint8Array(1 + name.length + 4 + packet.length);
        frames[0] = name.length;
        frames.set(name, 1);
        new DataView(frames.buffer).setUint32(1 + name.length, packet.length, true);
        frames.set(packet, 5 + name.length);
        let offset = 0;
        for (; frames.length - offset > chunkBytes; offset += chunkBytes)
          send(partial, frames.subarray(offset, offset + chunkBytes));
        const reply = send(0, offset ? frames.subarray(offset) : frames);
        if (reply.length < 5) throw new Error('Truncated layout bridge reply');
        const length = new DataView(reply.buffer).getUint32(1, true);
        if (reply.length !== 5 + length) throw new Error('Invalid layout bridge reply');
        const body = reply.subarray(5);
        if (reply[0] !== 0)
          throw new Error('Native Taffy ' + operation + ': ' + new TextDecoder().decode(body));
        finish?.(length);
        return body;
      } catch (error) {
        finish?.(0, true);
        throw error;
      }
    },
  };
}
