// SPDX-License-Identifier: BSD-3-Clause
import type {
  PlatformBackdrop,
  PlatformViewDrawRange,
  PlatformViewHitRegion,
  PlatformViewPlacement,
  PlatformViewRegistry,
  PlatformViewScene,
  PlatformViewScenePart,
} from '@urivf/core/hosting/platform-views';
import { maxPlatformViewForegrounds } from '@urivf/core/hosting/platform-views';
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
  readonly nativeBackdrop?: boolean;
  readonly backdropScene?: boolean;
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
  readonly browserScene?: PlatformViewScene;
}

type NativeDraw = { range: PlatformViewDrawRange; clips: readonly Rect[] };
type NativeLayer =
  | {
      kind: 'draw';
      after: number;
      bytes: number;
      pixels?: readonly [number, number, number, number];
    }
  | ({ kind: 'backdrop'; after: number } & PlatformBackdrop);
type NativePlane = {
  wires: Uint8Array[];
  layers: NativeLayer[];
  rasterBounds?: readonly [number, number, number, number];
};
export type RasterPlatformView = (range: PlatformViewDrawRange, bounds: Rect) => Uint8Array;
type NativePlanePart = { after: number } & (
  | { range: PlatformViewDrawRange }
  | { effect: PlatformBackdrop }
);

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
const shapePacketBytes = 384 * 1024;
const rasterPacketBytes = 8 * 1024 * 1024;

function overlaps(a: Rect, b: Rect): boolean {
  const area = intersect(a, b);
  return area.width > 0 && area.height > 0;
}

function backdropInput({ bounds, sigma }: PlatformBackdrop): Rect {
  const padding = Math.ceil(sigma * 3) + 1;
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: bounds.width + 2 * padding,
    height: bounds.height + 2 * padding,
  };
}

export class NativePlatformViews {
  private readonly instances = new Map<
    number,
    { emit: (event: unknown) => void; projected: boolean }
  >();
  private readonly placementFailures = new Map<number, string>();
  private session: Promise<NativePlatformViewSession> | undefined;
  private nativeBackdrop = false;
  private keyboardEditor: number | undefined;
  private backdropScene = false;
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
          this.nativeBackdrop = session.nativeBackdrop === true;
          this.backdropScene = this.nativeBackdrop && session.backdropScene === true;
          this.instances.set(id, {
            emit: request.emit,
            projected:
              type === 'urivf.win32.edit' ||
              type === 'urivf.win32.button' ||
              type === 'urivf.android.edit' ||
              type === 'urivf.gtk.edit',
          });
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

  prepare(frame: PaintFrame, rasterize?: RasterPlatformView): NativeViewFrame | undefined {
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
    // A keyboard resize can clip the active editor for one frame. Send its
    // geometry so UIKit can keep the input session while removing its pixels.
    const clippedEditor =
      !shown.length &&
      native.find(
        (view) =>
          view.instanceId === this.keyboardEditor &&
          !view.unsupportedReason &&
          !this.placementFailures.has(view.instanceId) &&
          (!view.clip.width || !view.clip.height),
      );
    const placed = clippedEditor ? [clippedEditor] : shown;
    if (topologyReason || !placed.length) return blank;
    const afterSlot = scene.parts.slice(
      scene.parts.findIndex((part) => 'view' in part && part.view === placed[0]) + 1,
    );
    if (afterSlot.some((part) => 'barrier' in part)) return blank;
    const drawCount = afterSlot.filter((part) => 'draw' in part).length;
    if (!this.windowsComposition && !this.nativeBackdrop && drawCount > 1) {
      this.reject(shown, 'The native foreground requires one topmost drawing range');
      return blank;
    }
    try {
      const visible = new Set(shown);
      const parts: NativePlanePart[] = [];
      let after = 1;
      let backdrops = 0;
      for (const part of afterSlot) {
        if ('view' in part && visible.has(part.view)) after++;
        else if ('draw' in part) parts.push({ after, range: part.draw });
        else if (
          'effect' in part &&
          this.nativeBackdrop &&
          backdrops < maxPlatformViewForegrounds &&
          shown
            .slice(0, after)
            .some(
              (view) =>
                this.instances.get(view.instanceId)?.projected &&
                overlaps(view.clip, backdropInput(part.effect)),
            )
        ) {
          parts.push({ after, effect: part.effect });
          backdrops++;
        }
      }
      const { owner, sequence, metrics } = frame.token;
      const { x, y } = this.viewport.getBoundingClientRect();
      const ids = new Set(shown.map((slot) => slot.instanceId));
      const input = scene.input.filter((region) => ids.has(region.instanceId));
      const metadata = {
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
        placements: placed.map(({ instanceId, bounds, clip }) => ({ instanceId, bounds, clip })),
        input,
      };
      const packetFor = ({ wires, layers, rasterBounds }: NativePlane) => {
        const headerBytes = new TextEncoder().encode(
          JSON.stringify({
            ...metadata,
            ...(layers.length ? { layers } : {}),
            ...(rasterBounds ? { rasterBounds } : {}),
          }),
        );
        const prefixBytes = 8 + headerBytes.length;
        const packetBytes = prefixBytes + wires.reduce((sum, wire) => sum + wire.length, 0);
        if (
          prefixBytes > 64 * 1024 ||
          packetBytes >
            (rasterBounds || layers.some((layer) => layer.kind === 'draw' && layer.pixels)
              ? rasterPacketBytes
              : shapePacketBytes)
        )
          throw new Error('The native view scene exceeds the frame packet limit');
        const packet = new Uint8Array(packetBytes);
        const header = new DataView(packet.buffer);
        header.setUint32(0, 1, true);
        header.setUint32(4, headerBytes.length, true);
        packet.set(headerBytes, 8);
        let offset = prefixBytes;
        for (const wire of wires) {
          packet.set(wire, offset);
          offset += wire.length;
        }
        return packet;
      };
      if (clippedEditor) return { ...blank, packet: packetFor({ wires: [], layers: [] }) };
      if (!this.windowsComposition && this.nativeBackdrop && !this.backdropScene) {
        const live = this.liveBackdropPlane(frame, scene, shown[0]!, afterSlot, rasterize);
        if (live)
          return {
            token: frame.token,
            placements: shown,
            input: scene.input,
            packet: packetFor(live.plane),
            browserScene: live.browserScene,
          };
      }
      let packet: Uint8Array<ArrayBuffer>;
      if (backdrops && this.backdropScene && rasterize) {
        try {
          const plane = this.encodeBackdropScene(scene, shown, metrics, rasterize);
          if (plane)
            return {
              token: frame.token,
              placements: shown,
              input: scene.input,
              packet: packetFor(plane),
            };
        } catch {
          // Preserve the projection and shape foreground if the GPU copy is unavailable.
        }
      }
      try {
        packet = packetFor(
          this.encodePlane(frame, shown, parts, this.windowsComposition && backdrops > 0),
        );
      } catch (error) {
        if (!backdrops) throw error;
        // A staged draw can reveal resources hidden by a later control. Preserve the
        // existing foreground when the native shape wire cannot carry that backdrop.
        packet = packetFor(this.encodePlane(frame, shown, parts, false));
      }
      return { token: frame.token, placements: shown, input: scene.input, packet };
    } catch (error) {
      this.reject(shown, String(error));
      return blank;
    }
  }

  /** WebKit paints the background. The Apple host samples it together with the live editor.
   * Each later drawing is split between the two hosts so tint and children are
   * painted once, above the effect, including across the editor's edge. */
  private liveBackdropPlane(
    frame: PaintFrame,
    scene: PlatformViewScene,
    view: PlatformViewPlacement,
    afterSlot: readonly PlatformViewScenePart[],
    rasterize?: RasterPlatformView,
  ): { plane: NativePlane; browserScene: PlatformViewScene } | undefined {
    if (
      !afterSlot.some(
        (part) =>
          'effect' in part &&
          part.effect.sigma > 0 &&
          overlaps(view.clip, backdropInput(part.effect)),
      )
    )
      return;
    const browser = scene.parts.slice(0, scene.parts.length - afterSlot.length);
    const wires: Uint8Array[] = [];
    const layers: NativeLayer[] = [];
    let clips: readonly Rect[] = [view.clip];
    let effects = 0;
    for (const part of afterSlot) {
      if (
        'effect' in part &&
        part.effect.sigma > 0 &&
        clips.some((clip) => overlaps(clip, backdropInput(part.effect)))
      ) {
        if (++effects > maxPlatformViewForegrounds) throw new Error('Too many live backdrops');
        layers.push({ kind: 'backdrop', after: 1, ...part.effect });
        // Later WebKit drawings must also stay out of the blur's sampling margin.
        let added: readonly Rect[] = [backdropInput(part.effect)];
        for (const clip of clips) added = added.flatMap((rect) => subtract(rect, clip));
        clips = [...clips, ...added];
      } else if ('draw' in part) {
        try {
          const wire = encodePlatformViewForegrounds(
            frame,
            [{ range: part.draw, clips }],
            this.picture,
          );
          wires.push(wire);
          layers.push({ kind: 'draw', after: 1, bytes: wire.length });
        } catch (error) {
          if (!rasterize) throw error;
          const raster = this.rasterLiveDraw(frame.token.metrics, part.draw, clips, rasterize);
          if (raster) {
            wires.push(raster.bytes);
            layers.push({
              kind: 'draw',
              after: 1,
              bytes: raster.bytes.length,
              pixels: raster.bounds,
            });
          }
        }
        browser.push({ draw: { ...part.draw, exclude: clips } });
      } else {
        browser.push(part);
      }
    }
    return { plane: { wires, layers }, browserScene: { ...scene, parts: browser } };
  }

  private rasterLiveDraw(
    { scale, physicalWidth, physicalHeight }: FrameBuildToken['metrics'],
    range: PlatformViewDrawRange,
    clips: readonly Rect[],
    rasterize: RasterPlatformView,
  ) {
    const x = Math.max(0, Math.floor(Math.min(...clips.map((r) => r.x)) * scale));
    const y = Math.max(0, Math.floor(Math.min(...clips.map((r) => r.y)) * scale));
    const right = Math.min(
      physicalWidth,
      Math.ceil(Math.max(...clips.map((r) => r.x + r.width)) * scale),
    );
    const bottom = Math.min(
      physicalHeight,
      Math.ceil(Math.max(...clips.map((r) => r.y + r.height)) * scale),
    );
    const width = right - x,
      height = bottom - y;
    if (width <= 0 || height <= 0) return;
    if (width * height * 4 > rasterPacketBytes - 64 * 1024)
      throw new Error('Live foreground exceeds the raster budget');
    let outside: readonly Rect[] = [
      { x: x / scale, y: y / scale, width: width / scale, height: height / scale },
    ];
    for (const clip of clips) outside = outside.flatMap((rect) => subtract(rect, clip));
    const bytes = rasterize({ ...range, exclude: outside }, { x, y, width, height });
    if (bytes.length !== width * height * 4) throw new Error('Invalid live foreground raster');
    return { bounds: [x, y, right, bottom] as const, bytes };
  }

  private encodeBackdropScene(
    scene: PlatformViewScene,
    views: readonly PlatformViewPlacement[],
    { scale, physicalWidth, physicalHeight }: FrameBuildToken['metrics'],
    rasterize: RasterPlatformView,
  ): NativePlane | undefined {
    if (views.some((view) => !this.instances.get(view.instanceId)?.projected)) return;
    const effects = scene.parts.flatMap((part) => ('effect' in part ? [part.effect] : []));
    const draws = scene.parts.flatMap((part) => ('draw' in part ? [part.draw] : []));
    if (
      effects.length > maxPlatformViewForegrounds ||
      draws.length + effects.length > maximumWindowsViews + 2 * maxPlatformViewForegrounds ||
      draws[0]?.start !== 0
    )
      return;
    const inputs = [...views.map((view) => view.clip), ...effects.map(backdropInput)];
    const left = Math.max(0, Math.floor(Math.min(...inputs.map((rect) => rect.x)) * scale));
    const top = Math.max(0, Math.floor(Math.min(...inputs.map((rect) => rect.y)) * scale));
    const right = Math.min(
      physicalWidth,
      Math.ceil(Math.max(...inputs.map((rect) => rect.x + rect.width)) * scale),
    );
    const bottom = Math.min(
      physicalHeight,
      Math.ceil(Math.max(...inputs.map((rect) => rect.y + rect.height)) * scale),
    );
    const width = right - left;
    const height = bottom - top;
    const bytes = width * height * 4;
    if (width < 1 || height < 1 || bytes * draws.length > rasterPacketBytes - 64 * 1024) return;
    const logical = {
      x: left / scale,
      y: top / scale,
      width: width / scale,
      height: height / scale,
    };
    const visible = new Set(views);
    if (
      scene.parts.some(
        (part) =>
          'view' in part &&
          part.view.visible &&
          !visible.has(part.view) &&
          overlaps(part.view.clip, logical),
      )
    )
      return;
    // Rasterize the app slices before and after the native controls individually. The
    // native target places each slice between the same live views.
    let after = 0;
    const wires: Uint8Array[] = [];
    const layers: NativeLayer[] = [];
    for (const part of scene.parts) {
      if ('view' in part && visible.has(part.view)) {
        after++;
      } else if ('draw' in part) {
        const pixels = rasterize(part.draw, { x: left, y: top, width, height });
        if (!wires.length) {
          // A complete backdrop replaces the browser pixels beneath its clip.
          if (after !== 0) return;
          for (let alpha = 3; alpha < pixels.length; alpha += 4) if (pixels[alpha] !== 255) return;
        }
        wires.push(pixels);
        layers.push({ kind: 'draw', after, bytes });
      } else if ('effect' in part) {
        layers.push({ kind: 'backdrop', after, ...part.effect });
      }
    }
    return { wires, layers, rasterBounds: [left, top, right, bottom] };
  }

  private encodePlane(
    frame: PaintFrame,
    views: readonly PlatformViewPlacement[],
    parts: readonly NativePlanePart[],
    ordered: boolean,
  ): NativePlane {
    const wires: Uint8Array[] = [];
    const layers: NativeLayer[] = [];
    let draws: NativeDraw[] = [];
    let after = 0;
    const flush = () => {
      if (!draws.length) return;
      const wire = encodePlatformViewForegrounds(frame, draws, this.picture);
      wires.push(wire);
      if (ordered) layers.push({ kind: 'draw', after, bytes: wire.length });
      draws = [];
    };
    for (const part of parts) {
      if ('effect' in part) {
        if (ordered) {
          flush();
          layers.push({ kind: 'backdrop', after: part.after, ...part.effect });
        }
        continue;
      }
      if (ordered && part.after !== after) flush();
      after = part.after;
      // Later projected controls cover the draw in the native visual tree.
      const later = views
        .slice(after)
        .filter((view) => !ordered || !this.instances.get(view.instanceId)?.projected);
      const clips = coverage(views.slice(0, after), later);
      if (clips.length) draws.push({ range: part.range, clips });
    }
    flush();
    return { wires, layers };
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
      if (event.kind === 'keyboard' && this.nativeBackdrop && !this.windowsComposition) {
        if (event.bottom > 0) this.keyboardEditor = event.instanceId;
        else if (this.keyboardEditor === event.instanceId) this.keyboardEditor = undefined;
      }
      if (event.kind === 'tab') {
        if (this.isPresented(event.instanceId))
          this.tabFromControl(event.instanceId, event.backwards);
      } else this.instances.get(event.instanceId)?.emit(event);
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
