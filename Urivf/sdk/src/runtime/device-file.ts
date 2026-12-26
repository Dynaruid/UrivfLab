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

/** The file behind a DeviceFile: what the browser gave, or a path that the native host opens. */
const origins = new WeakMap<DeviceFile, Blob | string>();

export function isDeviceFile(value: unknown): value is DeviceFile {
  return typeof value === 'object' && value !== null && 'readRange' in value;
}

export function nativePath(file: DeviceFile): string | undefined {
  const origin = origins.get(file);
  return typeof origin === 'string' ? origin : undefined;
}

export async function browserBody(file: DeviceFile): Promise<Blob | Uint8Array<ArrayBuffer>> {
  const origin = origins.get(file);
  return origin instanceof Blob ? origin : new Uint8Array(await file.read());
}

export function pickedFile(
  scope: DeviceScope,
  name: string,
  size: number | null,
  read: () => Promise<Uint8Array>,
  range: (offset: number, length: number) => Promise<Uint8Array>,
  origin: Blob | string,
): DeviceFile {
  const file = Object.freeze({
    name,
    size,
    read: () => scope.run(read),
    readRange: (offset: number, length: number, user?: AbortSignal) =>
      scope.cancelWith(user, async (signal) => {
        const count = boundedFileRange(size, offset, length);
        return count === 0 ? new Uint8Array() : abortable(range(offset, count), signal);
      }),
  });
  origins.set(file, origin);
  return file;
}
