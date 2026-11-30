// SPDX-License-Identifier: BSD-3-Clause
import { OsDragSender } from '../../os-drop.ts';
import type { OsDragData } from '../../os-drop.ts';
import type { DeviceScope } from '../../runtime/device-scope.ts';
import { externalUrl } from '../../runtime/device-values.ts';
import { dropPosition } from './file-drops.ts';

type AppKitDrag = (text: string | undefined, uris: readonly string[]) => Promise<void>;

export function browserOsDrag(
  surface: HTMLElement,
  scope: DeviceScope,
  startAppKitDrag?: AppKitDrag,
): OsDragSender {
  const sender = new OsDragSender();
  const document = surface.ownerDocument;
  const { HTMLCanvasElement } = document.defaultView!;
  let preview: HTMLCanvasElement | undefined;
  let pending:
    | {
        canvas: HTMLCanvasElement;
        previous: string | null;
        pointer: number;
        read: () => OsDragData | undefined;
        origin?: { x: number; y: number };
      }
    | undefined;
  const reset = () => {
    if (!pending) return;
    const { canvas, previous } = pending;
    pending = undefined;
    if (previous === null) canvas.removeAttribute('draggable');
    else canvas.setAttribute('draggable', previous);
  };
  const end = () => {
    preview?.remove();
    preview = undefined;
  };
  const down = (event: PointerEvent) => {
    reset();
    if (
      scope.signal.aborted ||
      !event.isTrusted ||
      event.button !== 0 ||
      event.pointerType !== 'mouse' ||
      !(event.target instanceof HTMLCanvasElement)
    )
      return;
    const read = sender.prepare(dropPosition(surface, event.clientX, event.clientY));
    if (!read) return;
    const canvas = event.target;
    const appKit = startAppKitDrag && read()?.uris?.length;
    pending = {
      canvas,
      previous: canvas.getAttribute('draggable'),
      pointer: event.pointerId,
      read,
      ...(appKit ? { origin: { x: event.clientX, y: event.clientY } } : {}),
    };
    canvas.draggable = !appKit;
  };
  const release = (event: PointerEvent) => {
    if (pending?.pointer === event.pointerId) reset();
  };
  const move = (event: PointerEvent) => {
    const drag = pending;
    if (
      !startAppKitDrag ||
      !drag?.origin ||
      !event.isTrusted ||
      scope.signal.aborted ||
      drag.pointer !== event.pointerId ||
      !(event.buttons & 1) ||
      Math.hypot(event.clientX - drag.origin.x, event.clientY - drag.origin.y) < 4
    )
      return;
    reset();
    const data = drag.read();
    if (!data?.uris?.length) return;
    try {
      const uris = data.uris.map(externalUrl);
      // AppKit owns the remainder of this pointer stream.
      if (drag.canvas.hasPointerCapture(drag.pointer))
        drag.canvas.releasePointerCapture(drag.pointer);
      void startAppKitDrag(data.text, uris).catch((error: unknown) => {
        if (!scope.signal.aborted && (error as { code?: string } | null)?.code !== 'unavailable')
          console.error(error);
      });
    } catch (error) {
      console.error(error);
    }
  };
  const start = (event: DragEvent) => {
    if (!pending || event.target !== pending.canvas) return;
    const read = pending.read;
    reset();
    const transfer = event.dataTransfer;
    const data = event.isTrusted && !scope.signal.aborted && transfer ? read() : undefined;
    if (transfer && data) {
      try {
        const uris = (data.uris ?? []).map(externalUrl);
        if (uris.length || data.text !== undefined) {
          end();
          preview = document.createElement('canvas');
          preview.width = preview.height = 1;
          preview.style.cssText = 'position:fixed;top:0;left:0;pointer-events:none';
          preview.setAttribute('aria-hidden', 'true');
          // WebKitGTK needs the drag image in the document when it starts the OS drag.
          surface.append(preview);
          transfer.setDragImage(preview, 0, 0);
          transfer.effectAllowed = 'copy';
          if (data.text !== undefined) transfer.setData('text/plain', data.text);
          if (uris.length) transfer.setData('text/uri-list', uris.join('\r\n'));
          return;
        }
      } catch (error) {
        end();
        console.error(error);
      }
    }
    event.preventDefault();
  };
  surface.addEventListener('pointerdown', down, true);
  if (startAppKitDrag) surface.addEventListener('pointermove', move, true);
  surface.addEventListener('pointerup', release, true);
  surface.addEventListener('pointercancel', release, true);
  surface.addEventListener('dragstart', start, true);
  surface.addEventListener('dragend', end, true);
  scope.own(() => {
    reset();
    end();
    sender.close();
    surface.removeEventListener('pointerdown', down, true);
    if (startAppKitDrag) surface.removeEventListener('pointermove', move, true);
    surface.removeEventListener('pointerup', release, true);
    surface.removeEventListener('pointercancel', release, true);
    surface.removeEventListener('dragstart', start, true);
    surface.removeEventListener('dragend', end, true);
  });
  return sender;
}
