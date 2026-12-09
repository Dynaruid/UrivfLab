// SPDX-License-Identifier: BSD-3-Clause
import { onBackButtonPress } from '@tauri-apps/api/app';
import { Channel, invoke, type PluginListener } from '@tauri-apps/api/core';
import { backendFailure } from './backend-contract.ts';
import type {
  AndroidBackHandler,
  AndroidBackMotion,
  AndroidBackSource,
} from './backend-contract.ts';

type Event =
  | ({ readonly phase: 'start' } & AndroidBackMotion)
  | ({ readonly phase: 'progress' } & AndroidBackMotion)
  | { readonly phase: 'commit' | 'button'; readonly canGoBack: boolean }
  | { readonly phase: 'cancel' };

export function createAndroidBack(
  view: Window,
  dispatchDefault: () => Promise<void>,
  releaseCallback: (id: number) => void,
  signal: AbortSignal,
): AndroidBackSource {
  const handlers = new Set<AndroidBackHandler>();
  const subscription = crypto.randomUUID();
  const command = 'plugin:urivf-platform|set_android_back_handler';
  let listener: PluginListener | undefined;
  let channel: Channel<Event> | undefined;
  let gesture: AndroidBackHandler | undefined;
  let transitions = Promise.resolve();
  let inputs = Promise.resolve();
  let replaying = false;

  const live = () => !signal.aborted && !view.closed;
  const report = (error: unknown) => {
    if (live()) console.error('Urivf Android back', error);
  };
  function update(action: () => Promise<void>) {
    const result = transitions.then(action);
    transitions = result.catch(() => {});
    return result;
  }
  async function unregisterLegacy() {
    if (!listener) return;
    await listener.unregister();
    releaseCallback(listener.channelId);
    listener = undefined;
  }
  async function reconcile() {
    if (live() && handlers.size) {
      if (channel || listener) return;
      const native = new Channel<Event>((event) => {
        if (channel === native) receive(event);
      });
      try {
        const { predictive } = await invoke<{ predictive: boolean }>(command, {
          subscription,
          onEvent: native,
        });
        if (predictive) {
          channel = native;
          return;
        }
      } finally {
        if (channel !== native) releaseCallback(native.id);
      }
      listener = await onBackButtonPress(({ canGoBack }) =>
        receive({ phase: 'button', canGoBack }),
      );
      return;
    }
    if (channel) {
      await invoke(command, { subscription, onEvent: null });
      releaseCallback(channel.id);
      channel = undefined;
    }
    await unregisterLegacy();
  }

  async function completeButton(handler: AndroidBackHandler, canGoBack: boolean) {
    const active = () => live() && handlers.has(handler);
    if (!active() || (await handler.pop()) || !active()) return;
    if (canGoBack) {
      view.history.back();
      return;
    }
    if (channel) {
      await dispatchDefault();
      return;
    }
    await update(async () => {
      if (!active()) return;
      replaying = true;
      try {
        // Tauri's legacy default dispatcher takes its default path without a listener.
        await unregisterLegacy();
        if (active()) await dispatchDefault();
      } finally {
        replaying = false;
        await reconcile();
      }
    });
  }

  function enqueue(action: () => Promise<void>) {
    inputs = inputs.then(action).catch(report);
  }

  function receive(event: Event) {
    if (!live() || replaying) return;
    const handler = [...handlers].at(-1);
    if (!handler) return;
    enqueue(async () => {
      if (!live()) return;
      if (event.phase === 'start') {
        const previous = gesture;
        gesture = undefined;
        if (previous) await previous.gesture('cancelBackGesture');
        if (!handlers.has(handler)) return;
        const { progress, swipeEdge, touchOffset } = event;
        if (await handler.gesture('startBackGesture', { progress, swipeEdge, touchOffset })) {
          if (live() && handlers.has(handler)) gesture = handler;
          else if (live()) await handler.gesture('cancelBackGesture');
        }
      } else if (event.phase === 'progress') {
        const { progress, swipeEdge, touchOffset } = event;
        await gesture?.gesture('updateBackGestureProgress', { progress, swipeEdge, touchOffset });
      } else if (event.phase === 'cancel') {
        const owner = gesture;
        gesture = undefined;
        await owner?.gesture('cancelBackGesture');
      } else {
        const owner = gesture;
        gesture = undefined;
        if (event.phase === 'commit' && owner) await owner.gesture('commitBackGesture');
        else {
          if (owner) await owner.gesture('cancelBackGesture');
          await completeButton(handler, event.canGoBack);
        }
      }
    });
  }

  signal.addEventListener(
    'abort',
    () => {
      handlers.clear();
      gesture = undefined;
      void update(reconcile).catch(report);
    },
    { once: true },
  );
  return {
    async setHandler(handler, enabled) {
      if (enabled && live()) handlers.add(handler);
      else {
        handlers.delete(handler);
        if (gesture === handler) {
          gesture = undefined;
          if (live())
            enqueue(async () => {
              await handler.gesture('cancelBackGesture');
            });
        }
      }
      try {
        await update(reconcile);
      } catch (error) {
        throw backendFailure(error);
      }
    },
  };
}
