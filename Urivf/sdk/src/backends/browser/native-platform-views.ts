// SPDX-License-Identifier: BSD-3-Clause
import type {
  PlatformViewHitRegion,
  PlatformViewPlacement,
  PlatformViewRegistry,
} from '@urivf/core/hosting/platform-views';
import type { ViewRuntime } from '@urivf/core/hosting/runtime';
import { encodePlatformViewForegrounds } from '@urivf/core/ui/platform-view-scene';
import { intersect } from '@urivf/core/ui/geometry';
import type {
  FrameBuildToken,
  PaintCommand,
  PaintFrame,
  ResourceId,
  Rect,
  ViewOwner,
} from '@urivf/core/ui/types';
import type { TauriWindowConfig } from '../../runtime/config.ts';
import type { WindowsWebViewEvent } from '../../windows-webview.ts';

export type WindowsPlatformViewType = NonNullable<
  TauriWindowConfig['windowsPlatformViews']
>[number];
export type NativePlatformViewType =
  | WindowsPlatformViewType
  | 'urivf.android.edit'
  | 'urivf.gtk.edit'
  | 'urivf.apple.edit';

export interface NativeViewPointer {
  readonly kind: 'down' | 'move' | 'up' | 'cancel' | 'hover';
  readonly sequence: number;
  readonly viewportGeneration: number;
  readonly x: number;
  readonly y: number;
  readonly device?: 'touch' | 'mouse';
}

export type NativeViewEvent =
  | NativeViewPointer
  | { readonly kind: 'input'; readonly instanceId: number; readonly value: string }
  | { readonly kind: 'click'; readonly instanceId: number }
  | (WindowsWebViewEvent & { readonly instanceId: number })
  | { readonly kind: 'tab'; readonly instanceId: number; readonly backwards: boolean }
  | { readonly kind: 'keyboard'; readonly instanceId: number; readonly bottom: number };

export interface NativePlatformViewSession {
  create(instanceId: number, viewType: NativePlatformViewType, text: string): Promise<void>;
  update(instanceId: number, text: string): Promise<void>;
  remove(instanceId: number): Promise<void>;
  focus(instanceId?: number): Promise<void>;
  hide(through: number): Promise<void>;
  present(packet: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
}

export type OpenNativePlatformViews = (
  owner: ViewOwner,
  onEvent: (event: NativeViewEvent) => void,
) => Promise<NativePlatformViewSession>;

export interface NativeViewFrame {
  readonly token: FrameBuildToken;
  readonly placements: readonly PlatformViewPlacement[];
  readonly input: readonly PlatformViewHitRegion[];
  readonly packet?: Uint8Array<ArrayBuffer>;
}

function subtract(rect: Rect, cut: Rect): readonly Rect[] {
  const middle = intersect(rect, cut);
  if (middle.width <= 0 || middle.height <= 0) return [rect];
  const right = middle.x + middle.width,
    bottom = middle.y + middle.height;
  return [
    { x: rect.x, y: rect.y, width: rect.width, height: middle.y - rect.y },
    { x: rect.x, y: bottom, width: rect.width, height: rect.y + rect.height - bottom },
    { x: rect.x, y: middle.y, width: middle.x - rect.x, height: middle.height },
    { x: right, y: middle.y, width: rect.x + rect.width - right, height: middle.height },
  ].filter(({ width, height }) => width > 0 && height > 0);
}

function coverage(
  earlier: readonly PlatformViewPlacement[],
  later: readonly PlatformViewPlacement[],
) {
  const disjoint: Rect[] = [];
  for (const slot of earlier) {
    let clips: readonly Rect[] = [slot.clip];
    for (const cut of [...later.map((view) => view.clip), ...disjoint]) {
      clips = clips.flatMap((clip) => subtract(clip, cut));
      if (clips.length + disjoint.length > 64)
        throw new Error('Native composition clip budget exceeded');
    }
    disjoint.push(...clips);
  }
  return disjoint;
}

const nativePointer = -1;
const maximumWindowsViews = 8;

export class NativePlatformViews {
  private readonly instances = new Map<number, (event: unknown) => void>();
  private readonly placementFailures = new Map<number, string>();
  private session: Promise<NativePlatformViewSession> | undefined;
  private queued: NativeViewFrame | undefined;
  private submitted: NativeViewFrame | undefined;
  private drain: Promise<void> | undefined;
  private closed = false;
  private enabledThrough = 0;
  private hiddenThrough = 0;
  private pointer: NativeViewPointer | undefined;
  private view: ViewRuntime | undefined;
  private picture: (id: ResourceId) => readonly PaintCommand[] | undefined = () => undefined;

  constructor(
    private readonly viewport: HTMLElement,
    private readonly registry: PlatformViewRegistry,
    private readonly open: OpenNativePlatformViews | undefined,
    types: readonly NativePlatformViewType[],
    private readonly tabFromControl: (instanceId: number, backwards: boolean) => void,
    private readonly windowsComposition = false,
  ) {
    for (const type of types) {
      registry.register(type, {
        unsupportedReason: () =>
          this.open ? undefined : 'This native control requires a configured Tauri window',
        create: async (request) => {
          const session = await (this.session ??= this.open!(registry.owner, this.onEvent));
          const id = request.instanceId;
          if (this.closed || request.signal.aborted) return { dispose() {} };
          this.instances.set(id, request.emit);
          try {
            await session.create(
              id,
              type,
              typeof request.creationParams === 'string' ? request.creationParams : '',
            );
          } catch (error) {
            this.instances.delete(id);
            throw error;
          }
          if (this.closed || request.signal.aborted) {
            this.instances.delete(id);
            if (!this.closed) await session.remove(id);
            return { dispose() {} };
          }
          return {
            update: (value) => {
              if (typeof value === 'string') void session.update(id, value).catch(() => {});
            },
            dispose: () => {
              this.instances.delete(id);
              this.placementFailures.delete(id);
              if (!this.closed) void session.remove(id).catch(() => {});
            },
          };
        },
      });
    }
  }

  attach(view: ViewRuntime | undefined): void {
    this.cancelPointer();
    this.view = view;
  }

  bindPictures(picture: (id: ResourceId) => readonly PaintCommand[] | undefined): void {
    this.picture = picture;
  }

  owns(instanceId: number): boolean {
    return this.instances.has(instanceId);
  }

  isPresented(instanceId: number): boolean {
    return this.submitted?.placements.some((slot) => slot.instanceId === instanceId) === true;
  }

  async focus(instanceId?: number): Promise<boolean> {
    if (this.closed || !this.session || (instanceId !== undefined && !this.isPresented(instanceId)))
      return false;
    try {
      await (await this.session).focus(instanceId);
      return true;
    } catch {
      return false;
    }
  }

  prepare(frame: PaintFrame): NativeViewFrame | undefined {
    const scene = frame.platformViews;
    if (!scene) return;
    const placements = scene.parts.flatMap((part) => ('view' in part ? [part.view] : []));
    const native = placements.filter((view) => this.instances.has(view.instanceId));
    if (!native.length) return;
    const blank = { token: frame.token, input: [], placements: [] };
    // Unavailable views still record their slot geometry. Reconsider scene
    // constraints when a caller moves or removes the conflicting view.
    const candidates = native.filter(
      (view) =>
        !view.unsupportedReason &&
        !this.placementFailures.has(view.instanceId) &&
        view.clip.width > 0 &&
        view.clip.height > 0,
    );
    const topologyReason = this.placementReason(placements, candidates);
    for (const view of native)
      this.registry.placementSupport(
        view.instanceId,
        view.unsupportedReason ??
          this.placementFailures.get(view.instanceId) ??
          (candidates.includes(view) ? topologyReason : undefined),
      );
    const shown = candidates.filter((view) => view.visible);
    if (topologyReason || !shown.length) return blank;
    const afterSlot = scene.parts.slice(
      scene.parts.findIndex((part) => 'view' in part && part.view === shown[0]) + 1,
    );
    if (afterSlot.some((part) => 'barrier' in part)) return blank;
    const drawCount = afterSlot.filter((part) => 'draw' in part).length;
    if (!this.windowsComposition && drawCount > 1) {
      this.reject(shown, 'The native foreground requires one topmost drawing range');
      return blank;
    }
    try {
      const visible = new Set(shown);
      const above: PlatformViewPlacement[] = [shown[0]!];
      const draws = afterSlot.flatMap((part) => {
        if ('view' in part && visible.has(part.view)) above.push(part.view);
        if (!('draw' in part)) return [];
        const clips = coverage(above, shown.slice(above.length));
        return clips.length ? [{ range: part.draw, clips }] : [];
      });
      const wire = draws.length
        ? encodePlatformViewForegrounds(frame, draws, this.picture)
        : undefined;
      const { owner, sequence, metrics } = frame.token;
      const { x, y } = this.viewport.getBoundingClientRect();
      const ids = new Set(shown.map((slot) => slot.instanceId));
      const input = scene.input.filter((region) => ids.has(region.instanceId));
      const metadata = new TextEncoder().encode(
        JSON.stringify({
          owner,
          sequence,
          viewportGeneration: metrics.viewportGeneration,
          rendererGeneration: metrics.rendererGeneration,
          contextGeneration: metrics.nativeContextGeneration ?? 0,
          surfaceGeneration: metrics.nativeSurfaceGeneration ?? 0,
          origin: [x, y],
          scale: metrics.scale,
          width: metrics.physicalWidth,
          height: metrics.physicalHeight,
          placements: shown.map(({ instanceId, bounds, clip }) => ({ instanceId, bounds, clip })),
          input,
        }),
      );
      const packet = new Uint8Array(8 + metadata.length + (wire?.length ?? 0));
      const header = new DataView(packet.buffer);
      header.setUint32(0, 1, true);
      header.setUint32(4, metadata.length, true);
      packet.set(metadata, 8);
      if (wire) packet.set(wire, 8 + metadata.length);
      return { token: frame.token, placements: shown, input: scene.input, packet };
    } catch (error) {
      this.reject(shown, String(error));
      return blank;
    }
  }

  private placementReason(
    placements: readonly PlatformViewPlacement[],
    candidates: readonly PlatformViewPlacement[],
  ): string | undefined {
    if (!candidates.length) return;
    if (candidates.length > (this.windowsComposition ? maximumWindowsViews : 1))
      return 'The native foreground exceeds its visible control limit';
    if (!this.windowsComposition)
      return placements.some((view) => view.visible && !this.owns(view.instanceId))
        ? 'This host cannot combine native controls with DOM views'
        : undefined;
    // The Win32 plane is above WebView2. A DOM slot may overlap it from behind.
    if (
      candidates.some((view) =>
        placements.slice(placements.indexOf(view) + 1).some((front) => {
          if (!front.visible || this.owns(front.instanceId)) return false;
          const overlap = intersect(front.clip, view.clip);
          return overlap.width > 0 && overlap.height > 0;
        }),
      )
    )
      return 'A DOM view overlaps the native plane from above';
  }

  commit(token: FrameBuildToken, frame: NativeViewFrame | undefined): void {
    if (this.closed || token.sequence <= this.hiddenThrough || !this.session) return;
    if (!frame?.packet) {
      this.hide(token.sequence);
      return;
    }
    this.enabledThrough = token.sequence;
    this.queued = frame;
    this.drain ??= this.flush(this.session).finally(() => {
      this.drain = undefined;
    });
  }

  invalidate(rendererReplaced: boolean): void {
    if (rendererReplaced) this.placementFailures.clear();
    this.hide(this.enabledThrough);
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.cancelPointer();
    this.view = undefined;
    this.queued = undefined;
    await this.drain;
    const session = await this.session?.catch(() => undefined);
    if (session) await session.close();
  }

  private async flush(session: Promise<NativePlatformViewSession>): Promise<void> {
    const native = await session.catch(() => undefined);
    if (!native) return;
    while (!this.closed && this.queued) {
      const frame = this.queued;
      this.queued = undefined;
      if (
        frame.token.sequence <= this.hiddenThrough ||
        frame.placements.some((slot) => !this.instances.has(slot.instanceId))
      )
        continue;
      try {
        await native.present(frame.packet!);
        if (frame.token.sequence > this.hiddenThrough) this.submitted = frame;
      } catch (error) {
        if (this.closed || frame.token.sequence <= this.hiddenThrough) continue;
        this.hide(frame.token.sequence);
        this.reject(frame.placements, String(error));
      }
    }
  }

  private hide(through: number): void {
    if (this.enabledThrough <= this.hiddenThrough || through <= this.hiddenThrough) return;
    this.hiddenThrough = through;
    this.submitted = undefined;
    if (this.queued && this.queued.token.sequence <= through) this.queued = undefined;
    this.cancelPointer();
    void this.session?.then((session) => session.hide(through)).catch(() => {});
  }

  private reject(placements: readonly PlatformViewPlacement[], reason: string): void {
    for (const { instanceId } of placements) {
      if (!this.instances.has(instanceId)) continue;
      this.placementFailures.set(instanceId, reason);
      this.registry.placementSupport(instanceId, reason);
    }
  }

  private onEvent = (event: NativeViewEvent): void => {
    if (this.closed) return;
    if ('instanceId' in event) {
      if (event.kind === 'tab') {
        if (this.isPresented(event.instanceId))
          this.tabFromControl(event.instanceId, event.backwards);
      } else this.instances.get(event.instanceId)?.(event);
      return;
    }
    const current = this.submitted;
    if (!current || !this.view) return;
    if (event.kind === 'cancel') {
      this.cancelPointer();
      return;
    }
    if (
      event.viewportGeneration !== this.view.currentMetrics.viewportGeneration ||
      event.sequence !== current.token.sequence
    ) {
      if (event.kind === 'up') this.cancelPointer();
      return;
    }
    if (event.kind === 'down') {
      if (!this.registry.matchesInput(current.input)) return;
      this.pointer = event;
    } else if (event.kind !== 'hover' && !this.pointer) return;
    if (event.kind === 'up') this.pointer = undefined;
    else if (event.kind === 'move') this.pointer = event;
    this.dispatch(event);
  };

  private cancelPointer(): void {
    const pointer = this.pointer;
    this.pointer = undefined;
    if (pointer) this.dispatch({ ...pointer, kind: 'cancel' });
  }

  private dispatch(event: NativeViewPointer): void {
    this.view?.dispatchPointer({
      kind: event.kind,
      pointer: nativePointer,
      device: event.device ?? 'mouse',
      buttons: event.kind === 'down' || event.kind === 'move' ? 1 : 0,
      x: event.x,
      y: event.y,
      timestamp: this.viewport.ownerDocument.defaultView!.performance.now(),
      viewportGeneration: this.view.currentMetrics.viewportGeneration,
    });
  }
}
