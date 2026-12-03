// SPDX-License-Identifier: BSD-3-Clause
import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { ViewOwner } from '@urivf/core/ui/types';
import type {
  NativePlatformViewSession,
  NativeViewEvent,
} from './browser/native-platform-views.ts';

export async function openNativePlatformViewSession(
  platform: 'windows' | 'android' | 'linux' | 'apple',
  owner: ViewOwner,
  onEvent: (event: NativeViewEvent) => void,
  releaseCallback: (id: number) => void,
): Promise<NativePlatformViewSession> {
  const events = platform === 'android' ? undefined : new Channel<NativeViewEvent>(onEvent);
  const unlisten = !events
    ? await getCurrentWebview().listen<{ owner: ViewOwner; event: NativeViewEvent }>(
        'urivf-android-platform-view',
        ({ payload }: { payload: { owner: ViewOwner; event: NativeViewEvent } }) => {
          if (payload.owner.id === owner.id && payload.owner.generation === owner.generation)
            onEvent(payload.event);
        },
      )
    : undefined;
  const release = () => {
    if (events) releaseCallback(events.id);
    unlisten?.();
  };
  const control = platform + '_platform_view';
  const command = (request: Record<string, unknown>) =>
    invoke<void>(control, { request: { owner, ...request } });
  let opened: { nativeBackdrop?: boolean; backdropScene?: boolean } | null;
  try {
    opened = await invoke(control, {
      request: { action: 'open', owner },
      ...(events ? { events } : {}),
    });
  } catch (error) {
    release();
    throw error;
  }
  return {
    nativeBackdrop: opened?.nativeBackdrop === true,
    backdropScene: opened?.backdropScene === true,
    create: (instanceId, viewType, text) =>
      command({ action: 'create', instanceId, viewType, text }),
    update: (instanceId, text) => command({ action: 'update', instanceId, text }),
    remove: (instanceId) => command({ action: 'remove', instanceId }),
    focus: (instanceId) => command({ action: 'focus', instanceId }),
    hide: (through) => command({ action: 'hide', through }),
    present: async (packet) => {
      if (platform !== 'android') return invoke<void>(control + '_frame', packet);
      // Cropped RGBA scene slices can be several MiB before mobile IPC encoding.
      let payload = packet;
      if (
        opened?.backdropScene &&
        packet.length > 64 * 1024 &&
        typeof CompressionStream !== 'undefined'
      ) {
        const gzip = new Blob([packet]).stream().pipeThrough(new CompressionStream('gzip'));
        const compressed = await new Response(gzip).arrayBuffer();
        if (compressed.byteLength < packet.length) payload = new Uint8Array(compressed);
      }
      let serialized = '';
      for (let offset = 0; offset < payload.length; offset += 16_384)
        serialized += String.fromCharCode(...payload.subarray(offset, offset + 16_384));
      return invoke<void>('android_platform_view_frame', {
        packet: btoa(serialized),
        size: packet.length,
      });
    },
    async close() {
      if (events) events.onmessage = () => {};
      try {
        await command({ action: 'close' });
      } finally {
        release();
      }
    },
  };
}
