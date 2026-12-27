// SPDX-License-Identifier: BSD-3-Clause
import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { ViewOwner } from '@urivf/core/ui/types';
import type {
  GeometryReceipt,
  NativePlatformViewSession,
  NativeViewEvent,
} from './browser/native-platform-views.ts';

/** The native UI thread applies geometry messages and acknowledges them in port order. */
class AndroidGeometryPort {
  readonly token = crypto.randomUUID();
  private port: MessagePort | undefined;
  private readonly acknowledgements: ((receipt: GeometryReceipt) => void)[] = [];
  private readonly decoder = new TextDecoder();

  constructor() {
    window.addEventListener('message', this.connect);
  }

  private connect = (event: MessageEvent) => {
    if (!event.isTrusted || event.data !== this.token || event.ports.length !== 1) return;
    window.removeEventListener('message', this.connect);
    this.port = event.ports[0]!;
    this.port.onmessage = ({ data }) =>
      this.acknowledgements.shift()?.(data === 'applied' || data === 'stale' ? data : 'fallback');
    this.port.onmessageerror = () => this.close();
  };

  present(packet: Uint8Array<ArrayBuffer>): Promise<GeometryReceipt> | undefined {
    const port = this.port;
    if (!port || packet.length < 8) return;
    const header = new DataView(packet.buffer, packet.byteOffset, 8);
    if (header.getUint32(0, true) !== 1 || header.getUint32(4, true) !== packet.length - 8) return;
    return new Promise((resolve) => {
      // A disappearing document can drop the acknowledgement. Replaying the same
      // sequence through the command path is idempotent.
      const timeout = setTimeout(() => this.close(), 500);
      this.acknowledgements.push((applied) => {
        clearTimeout(timeout);
        resolve(applied);
      });
      try {
        port.postMessage(this.decoder.decode(packet.subarray(8)));
      } catch {
        this.close();
      }
    });
  }

  close(): void {
    window.removeEventListener('message', this.connect);
    this.port?.close();
    this.port = undefined;
    for (const finish of this.acknowledgements.splice(0)) finish('fallback');
  }
}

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
  const geometry =
    platform === 'android' && typeof crypto.randomUUID === 'function'
      ? new AndroidGeometryPort()
      : undefined;
  const release = () => {
    geometry?.close();
    if (events) releaseCallback(events.id);
    unlisten?.();
  };
  const control = platform + '_platform_view';
  const command = (request: Record<string, unknown>) =>
    invoke<void>(control, { request: { owner, ...request } });
  let opened: {
    nativeBackdrop?: boolean;
    backdropScene?: boolean;
    renderNodeBackdrop?: boolean;
    shapeForeground?: boolean;
    geometryPort?: boolean;
  } | null;
  try {
    opened = await invoke(control, {
      request: { action: 'open', owner, ...(geometry ? { geometryPort: geometry.token } : {}) },
      ...(events ? { events } : {}),
    });
  } catch (error) {
    release();
    throw error;
  }
  if (!opened?.geometryPort) geometry?.close();
  return {
    nativeBackdrop: opened?.nativeBackdrop === true,
    backdropScene: opened?.backdropScene === true,
    renderNodeBackdrop: opened?.renderNodeBackdrop === true,
    shapeForeground: opened?.shapeForeground === true,
    create: (instanceId, viewType, text) =>
      command({ action: 'create', instanceId, viewType, text }),
    update: (instanceId, text) => command({ action: 'update', instanceId, text }),
    remove: (instanceId) => command({ action: 'remove', instanceId }),
    focus: (instanceId) => command({ action: 'focus', instanceId }),
    hide: (through) => command({ action: 'hide', through }),
    ...(geometry && opened?.geometryPort
      ? { presentGeometry: (packet: Uint8Array<ArrayBuffer>) => geometry.present(packet) }
      : {}),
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
      const receipt = await invoke<{ applied: boolean }>('android_platform_view_frame', {
        packet: btoa(serialized),
        size: packet.length,
      });
      return receipt.applied;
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
