// SPDX-License-Identifier: BSD-3-Clause
import { sha256 as portableSha256 } from '@noble/hashes/sha2.js';

/** Lowercase hexadecimal SHA-256 of `bytes`, by the browser where it offers one. */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = crypto.subtle
    ? new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          bytes.buffer instanceof ArrayBuffer
            ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            : new Uint8Array(bytes),
        ),
      )
    : portableSha256(bytes);
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
