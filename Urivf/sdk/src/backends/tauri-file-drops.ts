// SPDX-License-Identifier: BSD-3-Clause
import { Channel, invoke } from '@tauri-apps/api/core';
import { OsDropReceiver } from '../os-drop.ts';
import type { DeviceScope } from '../runtime/device-scope.ts';
import { droppedFile } from '../runtime/dropped-file.ts';
import { dropPosition } from './browser/file-drops.ts';

type NativeDrop =
  | { kind: 'leave' }
  | { kind: 'enter' | 'over'; position: { x: number; y: number } }
  | {
      kind: 'drop';
      position: { x: number; y: number };
      files: {
        token: string;
        name: string;
        size: number;
      }[];
    };
const formats = Object.freeze(['files'] as const);
const backend = 'plugin:urivf-platform|';

export function tauriFileDrops(
  view: Window,
  surface: HTMLElement,
  scope: DeviceScope,
  releaseCallback: (id: number) => void,
): OsDropReceiver {
  const receiver = new OsDropReceiver(formats);
  const subscription = Array.from(view.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const channel = new Channel<NativeDrop>();
  const release = (token: string) =>
    invoke<void>(backend + 'release_dropped_file', { subscription, token });
  channel.onmessage = (event) => {
    if (scope.signal.aborted) return;
    if (event.kind === 'leave') {
      receiver.leave();
      return;
    }
    const scale = view.devicePixelRatio || 1;
    const position = dropPosition(surface, event.position.x / scale, event.position.y / scale);
    if (event.kind !== 'drop') {
      receiver.dispatch(position, formats);
      return;
    }
    const files = event.files.map(({ token, name, size }) =>
      droppedFile(
        scope,
        name,
        size,
        async (offset, length) => {
          const bytes = await invoke<ArrayBuffer | number[]>(backend + 'read_dropped_file', {
            subscription,
            token,
            offset,
            length,
          });
          return Array.isArray(bytes) ? Uint8Array.from(bytes) : new Uint8Array(bytes);
        },
        () => release(token),
      ),
    );
    let ownsFiles = false;
    try {
      if (files.length) ownsFiles = receiver.dispatch(position, formats, { files, uris: [] });
      else receiver.leave();
    } finally {
      if (!ownsFiles) for (const file of files) void file.release().catch(console.error);
    }
  };
  const ready = invoke<void>(backend + 'watch_file_drops', { subscription, channel });
  void ready.catch((error: unknown) => {
    receiver.close();
    if (!scope.signal.aborted) console.error(error);
  });
  scope.own(async () => {
    receiver.close();
    channel.onmessage = () => {};
    try {
      await ready.then(
        () => invoke(backend + 'unwatch_file_drops', { subscription }),
        () => {},
      );
    } finally {
      releaseCallback(channel.id);
    }
  });
  return receiver;
}
