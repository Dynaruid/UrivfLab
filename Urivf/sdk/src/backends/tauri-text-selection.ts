// SPDX-License-Identifier: BSD-3-Clause
import { Channel, invoke } from '@tauri-apps/api/core';
import type {
  NativeSelectionMenuItem,
  NativeTextSelectionUi,
} from '@urivf/core/hosting/interaction';
import type { Offset } from '@urivf/core/ui/geometry';

const command = 'plugin:urivf-platform|text_selection';
type MenuEvent = { owner: string } & ({ dismissed: true } | { revision: number; index: number });

export async function androidTextSelection(
  releaseCallback: (id: number) => void,
  signal: AbortSignal,
) {
  const menus = new Map<string, (event: MenuEvent) => void>();
  const channel = new Channel<MenuEvent>((event) => menus.get(event.owner)?.(event));
  function release() {
    releaseCallback(channel.id);
    menus.clear();
  }
  let capabilities: { magnifier: boolean };
  try {
    capabilities = await invoke(command, { request: { kind: 'capabilities' }, onEvent: channel });
    signal.throwIfAborted();
  } catch (error) {
    release();
    throw error;
  }
  signal.addEventListener('abort', release, { once: true });
  let pending = Promise.resolve();
  // Preserve open/update/close order across Views sharing the same native WebView.
  function enqueue(operation: () => Promise<void>) {
    pending = pending
      .then(operation)
      .catch((error) => console.error('Android text selection', error));
  }
  return (toPhysical: (point: Offset) => Offset): NativeTextSelectionUi => {
    const sessions = new Set<() => void>();
    function dispose() {
      for (const close of sessions) close();
      signal.removeEventListener('abort', dispose);
    }
    signal.addEventListener('abort', dispose, { once: true });
    return {
      dispose,
      createMenu(onDismiss) {
        const owner = crypto.randomUUID();
        let revision = 0;
        let actions: readonly NativeSelectionMenuItem[] = [];
        let previous = '';
        let opened = false;
        menus.set(owner, (event) => {
          if (!sessions.has(close)) return;
          if ('dismissed' in event) {
            close();
            onDismiss();
          } else if (event.revision === revision) actions[event.index]?.onPressed?.();
        });
        function close() {
          if (!sessions.delete(close)) return;
          menus.delete(owner);
          if (opened) enqueue(() => invoke(command, { request: { kind: 'closeMenu', owner } }));
        }
        sessions.add(close);
        return {
          dispose: close,
          update(above, below, items) {
            actions = items;
            const menu = {
              above: toPhysical(above),
              below: toPhysical(below),
              items: items.map(({ label, onPressed }) => ({ label, enabled: onPressed !== null })),
            };
            const key = JSON.stringify(menu);
            if (previous === key) return;
            previous = key;
            const version = ++revision;
            enqueue(async () => {
              if (!sessions.has(close) || version !== revision) return;
              const open = !opened;
              opened = true;
              try {
                await invoke(command, {
                  request: { kind: 'menu', owner, open, revision: version, ...menu },
                });
              } catch (error) {
                if (sessions.has(close)) {
                  close();
                  onDismiss();
                }
                throw error;
              }
            });
          },
        };
      },
      ...(capabilities.magnifier
        ? {
            createMagnifier() {
              const owner = crypto.randomUUID();
              let latest: Offset | null = null;
              let shown = false;
              const close = () => {
                if (!sessions.delete(close)) return;
                if (shown)
                  enqueue(() => invoke(command, { request: { kind: 'closeMagnifier', owner } }));
              };
              sessions.add(close);
              return {
                dispose: close,
                update(point: Offset) {
                  const next = toPhysical(point);
                  if (latest?.x === next.x && latest.y === next.y) return;
                  latest = next;
                  enqueue(async () => {
                    if (!sessions.has(close) || latest !== next) return;
                    shown = true;
                    await invoke(command, { request: { kind: 'magnifier', owner, ...next } });
                  });
                },
              };
            },
          }
        : {}),
    };
  };
}
