// SPDX-License-Identifier: BSD-3-Clause
import { Offset } from '@urivf/core/ui/offset';
import { OsDropReceiver } from '../../os-drop.ts';
import type { OsDropFormat } from '../../os-drop.ts';
import { droppedFile } from '../../runtime/dropped-file.ts';
import type { DeviceScope } from '../../runtime/device-scope.ts';

export function dropPosition(surface: HTMLElement, clientX: number, clientY: number): Offset {
  const { left, top } = surface.getBoundingClientRect();
  return new Offset(clientX - left, clientY - top);
}

export function browserFileDrops(surface: HTMLElement, scope: DeviceScope): OsDropReceiver {
  const receiver = new OsDropReceiver(Object.freeze(['files', 'text', 'uri']));
  let entered = 0;
  const formats = (transfer: DataTransfer): OsDropFormat[] => {
    const types = transfer.types;
    const result: OsDropFormat[] = [];
    if (types.includes('Files')) result.push('files');
    if (types.includes('text/plain')) result.push('text');
    if (types.includes('text/uri-list')) result.push('uri');
    return result;
  };
  const move = (event: DragEvent) => {
    if (!event.dataTransfer || scope.signal.aborted) return;
    const offered = formats(event.dataTransfer);
    if (!offered.length) return;
    const accepted = receiver.dispatch(
      dropPosition(surface, event.clientX, event.clientY),
      offered,
    );
    event.preventDefault();
    event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
  };
  const enter = (event: DragEvent) => {
    entered++;
    move(event);
  };
  const leave = () => {
    entered = Math.max(0, entered - 1);
    if (!entered) receiver.leave();
  };
  const drop = (event: DragEvent) => {
    entered = 0;
    const transfer = event.dataTransfer;
    if (!transfer || scope.signal.aborted) return;
    const offered = formats(transfer);
    if (!offered.length) {
      receiver.leave();
      return;
    }
    event.preventDefault();
    const files = Array.from(transfer.files, (file) => {
      let blob: Blob | undefined = file;
      return droppedFile(
        scope,
        file.name,
        file.size,
        async (offset, length) =>
          new Uint8Array(await blob!.slice(offset, offset + length).arrayBuffer()),
        () => {
          blob = undefined;
        },
      );
    });
    const uris = transfer
      .getData('text/uri-list')
      .split(/\r?\n/)
      .flatMap((line) => {
        const value = line.trim();
        if (!value || value.startsWith('#')) return [];
        try {
          return [new URL(value).href];
        } catch {
          return [];
        }
      });
    const text = offered.includes('text') ? transfer.getData('text/plain') : undefined;
    const available = offered.filter((format) =>
      format === 'files'
        ? files.length > 0
        : format === 'uri'
          ? uris.length > 0
          : text !== undefined,
    );
    let ownsFiles = false;
    try {
      ownsFiles = receiver.dispatch(
        dropPosition(surface, event.clientX, event.clientY),
        available,
        {
          files,
          ...(text === undefined ? {} : { text }),
          uris,
        },
      );
    } finally {
      if (!ownsFiles) for (const file of files) void file.release();
    }
  };
  surface.addEventListener('dragenter', enter, true);
  surface.addEventListener('dragover', move, true);
  surface.addEventListener('dragleave', leave, true);
  surface.addEventListener('drop', drop, true);
  scope.own(() => {
    receiver.close();
    surface.removeEventListener('dragenter', enter, true);
    surface.removeEventListener('dragover', move, true);
    surface.removeEventListener('dragleave', leave, true);
    surface.removeEventListener('drop', drop, true);
  });
  return receiver;
}
