// SPDX-License-Identifier: BSD-3-Clause
import { Channel, invoke } from '@tauri-apps/api/core';
import type {
  NativeSelectionMenuItem,
  NativeTextSelectionUi,
} from '@urivf/core/hosting/interaction';
import type { Offset } from '@urivf/core/ui/geometry';

const command = 'plugin:urivf-platform|text_selection';
type MenuEvent = { revision: number; index: number };

export async function appleTextSelection(
  releaseCallback: (id: number) => void,
  signal: AbortSignal,
) {
  const capabilities = await invoke<{
    menu: boolean;
    prefersSystemMenu: boolean;
    dictionary: boolean;
    share: boolean;
  }>(command, { request: { kind: 'capabilities' } });
  signal.throwIfAborted();
  let pending = Promise.resolve();
  function enqueue(operation: () => Promise<void>) {
    pending = pending.then(operation).catch((error) => {
      if (!signal.aborted) console.error('Apple text selection', error);
    });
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
      systemMenu: capabilities.menu,
      prefersSystemMenu: capabilities.prefersSystemMenu,
      ...(capabilities.dictionary
        ? {
            textActions: {
              share: capabilities.share,
              hasDefinition: (text) =>
                invoke<boolean>(command, { request: { kind: 'hasDefinition', text } }),
              async perform(action, text, anchor) {
                const shown = await invoke<boolean>(command, {
                  request: { kind: 'textAction', action, text, anchor: toPhysical(anchor) },
                });
                if (!shown) throw new Error('The selected text action could not be presented');
              },
            },
          }
        : {}),
      createMenu(onDismiss, onUnavailable = onDismiss, isCurrent = () => true) {
        const owner = crypto.randomUUID();
        let revision = 0;
        let geometry = '';
        let labels = '';
        let actions: readonly NativeSelectionMenuItem[] = [];
        let opened = false;
        const channel = new Channel<MenuEvent>(({ index, revision: version }) => {
          if (!sessions.has(close)) return;
          if (index >= 0 && version !== revision) return;
          const action = index >= 0 && isCurrent() ? actions[index]?.onPressed : undefined;
          close();
          if (index === -2) onUnavailable();
          else {
            // Retire the toolbar before a callback starts an asynchronous cut or paste.
            onDismiss();
            action?.();
          }
        });
        function close() {
          if (!sessions.delete(close)) return;
          releaseCallback(channel.id);
          if (opened) enqueue(() => invoke(command, { request: { kind: 'closeMenu', owner } }));
        }
        sessions.add(close);
        return {
          dispose: close,
          update(above, below, items, selectedText) {
            actions = items;
            const points = { above: toPhysical(above), below: toPhysical(below) };
            const text = capabilities.prefersSystemMenu ? selectedText : undefined;
            const entries = items.map(({ label, onPressed, type }) => ({
              label,
              enabled: !!onPressed,
              ...(type ? { type } : {}),
            }));
            const nextGeometry = JSON.stringify(points),
              nextLabels = JSON.stringify([entries, text]);
            if (geometry === nextGeometry && labels === nextLabels) return;
            if (labels !== nextLabels) revision++;
            labels = nextLabels;
            geometry = nextGeometry;
            const version = revision;
            enqueue(async () => {
              if (!sessions.has(close) || version !== revision || geometry !== nextGeometry) return;
              const open = !opened;
              opened = true;
              try {
                const accepted = await invoke<boolean>(command, {
                  request: {
                    kind: 'menu',
                    owner,
                    open,
                    revision: version,
                    items: entries,
                    ...(text ? { selectedText: text } : {}),
                    ...points,
                  },
                  ...(open ? { onEvent: channel } : {}),
                });
                if (accepted) return;
              } catch (error) {
                if (!signal.aborted) console.warn('Native selection menu unavailable', error);
              }
              if (sessions.has(close)) {
                close();
                onUnavailable();
              }
            });
          },
        };
      },
    };
  };
}
