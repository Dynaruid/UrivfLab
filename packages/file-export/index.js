// SPDX-License-Identifier: BSD-3-Clause
import { createPlatformPluginClient } from '@urivf/sdk/platform-plugin';

export const manifest = Object.freeze({ id: 'urivf.file-export', version: '1.0.0' });
const client = createPlatformPluginClient(manifest);
const maximumBytes = 800 * 1024;

export function validateExport(input) {
  if (
    typeof input?.name !== 'string' ||
    input.name.length === 0 ||
    input.name.length > 240 ||
    input.name.trim() !== input.name ||
    input.name.endsWith('.') ||
    /[<>:"/\\|?*\p{Cc}\p{Cs}]/u.test(input.name) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(input.name) ||
    !(input.bytes instanceof Uint8Array) ||
    input.bytes.byteLength > maximumBytes ||
    (input.mediaType !== undefined &&
      (typeof input.mediaType !== 'string' || input.mediaType.length > 128))
  )
    throw new TypeError('Expected a file name and no more than 800 KiB of export data');
  return input;
}

export async function exportFile(context, input) {
  const { name, bytes, mediaType } = validateExport(input);
  return await client.connect(context).invoke('save', [name, bytes, mediaType ?? null]);
}
