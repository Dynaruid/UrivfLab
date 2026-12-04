// SPDX-License-Identifier: BSD-3-Clause
import { Channel, invoke } from '@tauri-apps/api/core';
import { ProcessTextAction } from '@urivf/core/services/process-text';
import type {
  NativeSelectionMenuItem,
  NativeTextSelectionUi,
} from '@urivf/core/hosting/interaction';
import type { Offset } from '@urivf/core/ui/geometry';

const command = 'plugin:urivf-platform|text_selection';
type MenuEvent = { owner: string } & (
  | { dismissed: true }
  | { revision: number; index: number }
  | { revision: number; smartIndex: number }
);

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
  let capabilities: { menu?: boolean; magnifier: boolean };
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
      systemMenu: !!capabilities.menu,
      prefersSystemMenu: !!capabilities.menu,
      ...(capabilities.menu
        ? {
            processText: {
              async queryTextActions() {
                const entries = await invoke<Record<string, string>>(command, {
                  request: { kind: 'queryProcessors' },
                });
                return Object.entries(entries).map(
                  ([id, label]) => new ProcessTextAction(id, label),
                );
              },
              async processTextAction(id: string, text: string, readOnly: boolean) {
                const result = await invoke<{ text?: string }>(command, {
                  request: { kind: 'processText', id, text, readOnly },
                });
                return result.text ?? null;
              },
            },
            textActions: {
              share: true,
              hasDefinition: async () => false,
              async perform(action: 'lookUp' | 'share', text: string) {
                if (action !== 'share') throw new Error('Unsupported Android text action');
                await invoke(command, { request: { kind: 'share', text } });
              },
            },
          }
        : {}),
      createMenu(onDismiss, onUnavailable = onDismiss, isCurrent = () => true) {
        const owner = crypto.randomUUID();
        let revision = 0;
        let actions: readonly NativeSelectionMenuItem[] = [];
        let geometry = '',
          content = '';
        let opened = false;
        menus.set(owner, (event) => {
          if (!sessions.has(close)) return;
          if ('dismissed' in event) {
            close();
            onDismiss();
          } else if (event.revision === revision && isCurrent()) {
            if ('smartIndex' in event) {
              enqueue(async () => {
                if (sessions.has(close) && event.revision === revision && isCurrent())
                  await invoke(command, {
                    request: { kind: 'smartAction', owner, revision, index: event.smartIndex },
                  });
              });
            } else {
              const action = actions[event.index]?.onPressed;
              if (action) {
                close();
                onDismiss();
                action();
              }
            }
          }
        });
        function close() {
          if (!sessions.delete(close)) return;
          menus.delete(owner);
          if (opened) enqueue(() => invoke(command, { request: { kind: 'closeMenu', owner } }));
        }
        sessions.add(close);
        return {
          dispose: close,
          update(above, below, items, selectedText) {
            actions = items;
            const menu = {
              above: toPhysical(above),
              below: toPhysical(below),
              items: items.map(({ label, onPressed }) => ({ label, enabled: onPressed !== null })),
              ...(selectedText ? { selectedText } : {}),
            };
            const nextGeometry = JSON.stringify([menu.above, menu.below]);
            const nextContent = JSON.stringify([menu.items, selectedText]);
            if (geometry === nextGeometry && content === nextContent) return;
            if (content !== nextContent) revision++;
            geometry = nextGeometry;
            content = nextContent;
            const version = revision;
            enqueue(async () => {
              if (!sessions.has(close) || version !== revision || geometry !== nextGeometry) return;
              const open = !opened;
              opened = true;
              try {
                await invoke(command, {
                  request: { kind: 'menu', owner, open, revision: version, ...menu },
                });
              } catch (error) {
                if (sessions.has(close)) {
                  close();
                  onUnavailable();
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
