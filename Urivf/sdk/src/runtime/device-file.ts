// SPDX-License-Identifier: BSD-3-Clause
import type { DeviceFile } from '../devices.ts';
import { abortable, deviceError } from './device-scope.ts';
import type { DeviceScope } from './device-scope.ts';

export const fileRangeLimit = 1024 * 1024;

export function boundedFileRange(size: number | null, offset: number, length: number): number {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > fileRangeLimit
  ) {
    throw deviceError('invalid-arguments', 'A file read range must be within 1 MiB');
  }
  return size === null ? length : Math.max(0, Math.min(length, size - offset));
}

export function pickedFile(
  scope: DeviceScope,
  name: string,
  size: number | null,
  read: () => Promise<Uint8Array>,
  range: (offset: number, length: number) => Promise<Uint8Array>,
): DeviceFile {
  return Object.freeze({
    name,
    size,
    read: () => scope.run(read),
    readRange: (offset: number, length: number, user?: AbortSignal) =>
      scope.cancelWith(user, async (signal) => {
        const count = boundedFileRange(size, offset, length);
        return count === 0 ? new Uint8Array() : abortable(range(offset, count), signal);
      }),
  });
}
