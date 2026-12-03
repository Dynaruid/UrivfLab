// SPDX-License-Identifier: BSD-3-Clause
import { Channel, invoke } from '@tauri-apps/api/core';
import type { DesktopWindowEvent, DesktopWindowInfo, DesktopWindows } from '../devices.ts';
import type { DeviceScope } from '../runtime/device-scope.ts';
import { throwIfCancelled } from '../runtime/device-scope.ts';
import { desktopDetach } from '../runtime/desktop-detach.ts';

const backend = 'plugin:urivf-platform|';

export function tauriDesktopWindows(
  scope: DeviceScope,
  releaseCallback: (id: number) => void,
): DesktopWindows {
  const subscription = crypto.randomUUID().replaceAll('-', '');
  const events = new Set<(event: DesktopWindowEvent) => void>();
  const guards = new Set<() => boolean | Promise<boolean>>();
  const channel = new Channel<DesktopWindowEvent | { kind: 'closeRequested'; request: string }>();
  channel.onmessage = (event) => {
    if (scope.signal.aborted) return;
    if (event.kind === 'closeRequested') {
      void scope
        .run(async () => {
          let allow = true;
          try {
            for (const approve of guards) {
              if (!(await approve())) {
                allow = false;
                break;
              }
            }
          } catch (error) {
            allow = false;
            console.error(error);
          }
          throwIfCancelled(scope.signal);
          if (allow) {
            try {
              await desktopDetach.get(service)?.();
            } catch (error) {
              console.error(error);
            }
          }
          throwIfCancelled(scope.signal);
          await invoke(backend + 'desktop_window', {
            action: { kind: 'confirmClose', subscription, request: event.request, allow },
          });
        })
        .catch((error: unknown) => {
          if (!scope.signal.aborted) console.error(error);
        });
      return;
    }
    for (const listener of [...events]) {
      if (!events.has(listener) || scope.signal.aborted) continue;
      try {
        listener(event);
      } catch (error) {
        console.error(error);
      }
    }
  };
  const ready = invoke<DesktopWindowInfo>(backend + 'watch_desktop_window', {
    subscription,
    channel,
  });
  void ready.catch((error: unknown) => {
    if (!scope.signal.aborted) console.error(error);
  });
  scope.own(async () => {
    channel.onmessage = () => {};
    guards.clear();
    events.clear();
    try {
      await ready.then(
        () => invoke(backend + 'unwatch_desktop_window', { subscription }),
        () => {},
      );
    } finally {
      releaseCallback(channel.id);
    }
  });
  const action = (kind: 'open' | 'focus' | 'close', label?: string) =>
    scope.run(async () => {
      const info = await ready;
      throwIfCancelled(scope.signal);
      await invoke(backend + 'desktop_window', { action: { kind, label: label ?? info.label } });
    });
  const subscribe = <T>(listeners: Set<T>, listener: T) => {
    throwIfCancelled(scope.signal);
    listeners.add(listener);
    return scope.own(() => {
      listeners.delete(listener);
    });
  };
  const service: DesktopWindows = {
    info: ready,
    open: (label) => action('open', label),
    focus: (label) => action('focus', label),
    close: (label) => action('close', label),
    subscribe: (listener) => subscribe(events, listener),
    onCloseRequested: (approve) => subscribe(guards, approve),
  };
  return Object.freeze(service);
}
