// SPDX-License-Identifier: BSD-3-Clause
import type { DroppedDeviceFile } from '../devices.ts';
import { abortable, deviceError } from './device-scope.ts';
import type { DeviceScope } from './device-scope.ts';
import { boundedFileRange, fileRangeLimit } from './device-file.ts';

const wholeReadLimit = 64 * fileRangeLimit;

export function droppedFile(
  scope: DeviceScope,
  name: string,
  size: number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
  release: () => void | Promise<void>,
): DroppedDeviceFile {
  const lifetime = new AbortController();
  const lease = scope.own(() => {
    lifetime.abort();
    return release();
  });
  const readRange = (offset: number, length: number, signal?: AbortSignal) =>
    scope.cancelWith(signal, async (operation) => {
      const count = boundedFileRange(size, offset, length);
      if (lifetime.signal.aborted) throw deviceError('cancelled', 'The dropped file was released');
      if (count === 0) return new Uint8Array();
      return abortable(abortable(read(offset, count), lifetime.signal), operation);
    });
  return Object.freeze({
    name,
    size,
    readRange,
    async read() {
      if (lifetime.signal.aborted || scope.signal.aborted)
        throw deviceError('cancelled', 'The dropped file was released');
      if (size > wholeReadLimit)
        throw deviceError('file-too-large', 'Use readRange to read a dropped file above 64 MiB');
      const bytes = new Uint8Array(size);
      let offset = 0;
      while (offset < size) {
        const next = await readRange(offset, Math.min(fileRangeLimit, size - offset));
        if (next.length === 0) break;
        bytes.set(next, offset);
        offset += next.length;
      }
      return offset === size ? bytes : bytes.subarray(0, offset);
    },
    release() {
      lifetime.abort();
      return lease.dispose();
    },
  });
}
