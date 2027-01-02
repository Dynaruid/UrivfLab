import type { AssetRef } from '@urivf/core/foundation/assets';
import type { FlutterErrorDetails } from '@urivf/core/foundation/assertions';
import { recoveredErrorReporter } from '@urivf/core/hosting/error-report';
import { FramePictureService } from '@urivf/core/hosting/pictures';
import { RasterizationService } from '@urivf/core/hosting/rasterization';
import type { ApplicationDefinition, ViewRuntime } from '@urivf/core/hosting/runtime';
import type { BackendServices, SurfaceEvent } from '@urivf/core/hosting/services';
import type { BackendIdentity } from '@urivf/core/hosting/platform';
import type { ResourceId, ViewOwner } from '@urivf/core/ui/types';
import type { WebSurfaceMetrics } from '@urivf/core/hosting/web-surface';
import type { WebRenderBackend } from './render-backend.ts';
import type { BrowserRenderer } from './renderer.ts';
import { superviseBlockedResources } from './blocked-resources.ts';
import { DomPlatformViews } from './platform-views.ts';
import type { DomPlatformViewFactories } from './platform-views.ts';
import type { BackendConnection } from '../backend-contract.ts';
import type { NativePlatformViewType, WindowsPlatformViewType } from './native-platform-views.ts';
import { ManifestAssetService, selectManifestAssets } from '../../runtime/assets.ts';
import type { ResolvedAppAsset as AppAsset } from '../../runtime/config.ts';
import { abortWhenAny } from '../../runtime/abort.ts';
import { appAssetCountLimit } from '../../runtime/config.ts';
import { createDomInteraction } from './interaction.ts';
import { BrowserFrameClock } from './frame-clock.ts';
import { BrowserMouseCursor } from './mouse-cursor.ts';
import { BrowserSelectionContextMenu } from './selection-context-menu.ts';
import { sha256 } from './digest.ts';
import { isAppUrl } from './local-url.ts';
import { bindCanvasInput } from './input.ts';
import {
  createBrowserEnvironment,
  nativeViewportInsetsChanged,
  readRetainedViewportLeft,
  retainedViewportLeftProperty,
} from './environment.ts';
import type { WebSafeAreaSource } from './environment.ts';
import type { ExpandableView } from './expandable-view.ts';
import { getBrowserPlatformEnvironment, getFrontendHost } from './platform.ts';
import { imageLimits, ImageService } from '@urivf/core/hosting/images';
import {
  readBoundedAssetResponse,
  readImageUrl,
  encodeImageAssetManifest,
} from '../../runtime/image-loading.ts';
import { bindViewLocale } from './view-locale.ts';
import { loadStylesheetFonts } from './stylesheet-fonts.ts';
type ResolvedWebDefinition = {
  -readonly [Key in keyof ApplicationDefinition]: ApplicationDefinition[Key];
} & { assets: readonly AssetRef[] };
/** Read only declared resources while CanvasKit starts. Integrity is checked at decode. */
export async function readBrowserAssets(
  manifest: readonly AppAsset[],
  root: URL,
  declarations: readonly AssetRef[],
  signal: AbortSignal,
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  if (manifest.length > appAssetCountLimit || !isAppUrl(root, root))
    throw new Error('Web asset root/count');
  const pending = selectManifestAssets(manifest, declarations).values();
  let total = 0;
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const local = new AbortController();
  const active = abortWhenAny(signal, local.signal);
  async function read(): Promise<void> {
    for (const asset of pending) {
      active.throwIfAborted();
      const url = new URL(asset.path, root);
      if (!isAppUrl(url, root)) throw new Error('Web asset escaped app root');
      const response = await fetch(url, { redirect: 'error', signal: active });
      if (!response.ok) throw new Error('Web asset HTTP ' + response.status);
      const bytes = await readBoundedAssetResponse(
        response,
        imageLimits.encodedBytes,
        'Web asset byte budget',
        active,
      );
      total += bytes.byteLength;
      if (total > 64 * 1024 * 1024) throw new Error('Web asset byte budget');
      files.set(asset.id, bytes);
    }
  }
  const readers = Array.from({ length: Math.min(4, declarations.length) }, () => read());
  try {
    await Promise.all(readers);
  } catch (error) {
    local.abort(error);
    await Promise.allSettled(readers);
    throw error;
  } finally {
    local.abort();
  }
  return files;
}
export function createWebServices(
  backend: WebRenderBackend,
  display: BrowserRenderer,
  canvas: HTMLCanvasElement,
  input: HTMLInputElement,
  button: HTMLButtonElement,
  identity: BackendIdentity,
  owner: ViewOwner,
  manifest: readonly AppAsset[],
  root: URL,
  definition: ResolvedWebDefinition,
  files: Map<string, Uint8Array<ArrayBuffer>>,
  safeArea?: WebSafeAreaSource,
  expandable?: ExpandableView,
  options?: {
    readonly canvasViewport?: HTMLElement;
    readonly maxRasterScale?: number;
    readonly localeBoundary?: HTMLElement;
    readonly ownsDocument?: boolean;
    readonly platformViews?: DomPlatformViewFactories;
    readonly windowsPlatformViews?: readonly WindowsPlatformViewType[];
    readonly androidPlatformViews?: boolean;
    readonly linuxPlatformViews?: boolean;
    readonly applePlatformViews?: boolean;
    readonly backend?: BackendConnection;
    readonly signal?: AbortSignal;
    readonly reportError?: (details: FlutterErrorDetails) => void;
  },
): {
  services: BackendServices & {
    readDefaultFont(assets: ReadonlyMap<string, ResourceId>): ResourceId | undefined;
  };
  registerFallbackFont(family: string | undefined, bytes: Uint8Array): Promise<boolean>;
  /** Lets the notice over a blocked page offer to open it outside the app. */
  bindOpenUrl(open: ((url: string) => Promise<void>) | undefined): void;
  cursor: BrowserMouseCursor;
  selectionContextMenu: BrowserSelectionContextMenu;
  definition: ResolvedWebDefinition;
} {
  const imageAssets = new Map<string, AppAsset>();
  for (const asset of manifest) {
    if (asset.kind !== 'image') continue;
    if (!imageAssets.has(asset.id)) imageAssets.set(asset.id, asset);
    if (!imageAssets.has(asset.path)) imageAssets.set(asset.path, asset);
  }
  const document = canvas.ownerDocument,
    window = document.defaultView!,
    frameTimeOffset = window.performance.timeOrigin - performance.timeOrigin;
  const inputHost = input.parentElement;
  if (!inputHost) throw new Error('Web controls require an attached input host');
  const canvasViewport = options?.canvasViewport;
  const isolation = canvasViewport?.style.isolation ?? '';
  const retainedViewport =
    canvasViewport !== undefined && readRetainedViewportLeft(document) !== undefined;
  const host = getFrontendHost(window);
  const nativeIosViewport = host.target === 'native' && host.os === 'iOS';
  const centerCanvas =
    canvasViewport !== undefined &&
    !retainedViewport &&
    options?.ownsDocument === true &&
    host.os === 'iOS';
  const readViewport = () => canvasViewport ?? canvas;
  const readBounds = () => {
    const element = readViewport();
    return expandable?.bounds(element) ?? element.getBoundingClientRect();
  };
  const nativeTypes: NativePlatformViewType[] = [...(options?.windowsPlatformViews ?? [])];
  if (options?.androidPlatformViews) nativeTypes.push('urivf.android.edit');
  if (options?.linuxPlatformViews) nativeTypes.push('urivf.gtk.edit');
  if (options?.applePlatformViews) nativeTypes.push('urivf.apple.edit');
  const platformViews =
    canvasViewport && (options?.platformViews || nativeTypes.length)
      ? new DomPlatformViews(
          canvasViewport,
          owner,
          options?.platformViews ?? {},
          options?.reportError,
          nativeTypes,
          options?.backend?.nativePlatformViews?.(window),
          options?.backend?.host.os === 'windows',
        )
      : undefined;
  const reportBlocked = recoveredErrorReporter(options?.reportError, 'urivf blocked resources');
  const stopBlockedResources = superviseBlockedResources(window, {
    ownsDocument: options?.ownsDocument === true,
    report: reportBlocked,
    ...(platformViews ? { blockFrame: (resource) => platformViews.blockFrame(resource) } : {}),
  });
  function bindOpenUrl(open: ((url: string) => Promise<void>) | undefined): void {
    if (platformViews && open)
      platformViews.openUrl = (url) => void Promise.resolve(open(url)).catch(reportBlocked);
  }
  let nativeSelectionContextMenu: BrowserSelectionContextMenu | undefined;
  const cursor = new BrowserMouseCursor(canvas),
    interaction = createDomInteraction(
      input,
      button,
      cursor,
      () => {
        const element = readViewport();
        return {
          bounds: readBounds(),
          width: element.clientWidth,
          height: element.clientHeight,
          generation: viewport,
        };
      },
      definition.accessibilityEnabled !== false,
      () => nativeSelectionContextMenu?.editingMenuEnabled === true,
      platformViews,
    ),
    cssFonts = new Set<FontFace>(),
    fontSet = document.fonts as FontFaceSet & {
      add(face: FontFace): void;
      delete(face: FontFace): boolean;
    };
  let closed = false,
    notify: ((event: SurfaceEvent) => void) | undefined,
    viewport = 1,
    renderer = 1,
    surface = 1,
    context = 1;
  async function registerFallbackFont(
    family: string | undefined,
    bytes: Uint8Array,
  ): Promise<boolean> {
    if (!backend.fonts.registerFallbackFont(family, bytes)) return false;
    try {
      const cssFamily = family ?? 'UrivfSystemFallback';
      const face = await new window.FontFace(cssFamily, new Uint8Array(bytes)).load();
      if (!closed) {
        fontSet.add(face);
        cssFonts.add(face);
        inputHost!.style.setProperty('--urivf-selection-fallback', window.CSS.escape(cssFamily));
      }
    } catch (error) {
      if (!(error instanceof window.DOMException) || error.name !== 'SyntaxError') throw error;
    }
    return true;
  }
  const environment = createBrowserEnvironment(readViewport, safeArea, expandable);
  let viewLocale: ReturnType<typeof bindViewLocale> | undefined;
  try {
    const selectionContextMenu = new BrowserSelectionContextMenu(
      canvas,
      owner,
      cursor,
      canvasViewport !== undefined,
      options?.backend?.textSelectionUi?.(window, (point) => {
        const element = readViewport();
        const rect = readBounds();
        const visual = window.visualViewport;
        const scale = window.devicePixelRatio * (visual?.scale ?? 1);
        return {
          x:
            (rect.left +
              (point.x * rect.width) / (element.clientWidth || 1) -
              (visual?.offsetLeft ?? 0)) *
            scale,
          y:
            (rect.top +
              (point.y * rect.height) / (element.clientHeight || 1) -
              (visual?.offsetTop ?? 0)) *
            scale,
        };
      }),
    );
    nativeSelectionContextMenu = selectionContextMenu;
    selectionContextMenu.observeMenuPolicy(interaction.refreshEditors);
    const frames = new BrowserFrameClock(
        window,
        (callback) => {
          if (closed) return;
          try {
            display.pollCompletedFrames();
            // Some hosts update DPR without a resize event for the layout box.
            if (current.scale !== (window.devicePixelRatio || 1)) resize();
            if (!closed) callback();
          } finally {
            interaction.refreshEditors();
            selectionContextMenu.refresh();
          }
        },
        frameTimeOffset,
      ),
      idleWork = new Set<number>();
    function metrics() {
      const element = readViewport(),
        width = element.clientWidth,
        height = element.clientHeight,
        scale = window.devicePixelRatio || 1;
      return Object.freeze({
        logicalWidth: width,
        logicalHeight: height,
        physicalWidth: Math.round(width * scale),
        physicalHeight: Math.round(height * scale),
        ...(retainedViewport
          ? { physicalRasterOffsetX: Math.round((readRetainedViewportLeft(document) ?? 0) * scale) }
          : {}),
        scale,
        viewportGeneration: viewport,
        rendererGeneration: renderer,
        nativeContextGeneration: context,
        nativeSurfaceGeneration: surface,
        environment: environment.read(),
      } satisfies WebSurfaceMetrics);
    }
    let current = metrics(),
      observer: ResizeObserver | undefined,
      media: MediaQueryList | undefined;
    const defaultCanvasPosition = nativeIosViewport ? 'center top' : 'center';
    let canvasPosition = centerCanvas ? defaultCanvasPosition : 'left top';
    function fitCanvas(scale: number, target = canvas): void {
      if (!canvasViewport) return;
      const rasterScale = Math.min(scale, options?.maxRasterScale ?? Infinity);
      const style = target.style;
      style.position = 'absolute';
      style.top = '0';
      // In the retained WebView the layout can move ahead of the displayed raster.
      // Keep the bitmap fixed in WebView coordinates and paint the offset with each frame.
      const left = `var(${retainedViewportLeftProperty}, 0px)`;
      style.left = retainedViewport ? `calc(-1 * ${left})` : '0';
      // The element fills the viewport after transforming. Its bitmap keeps its
      // intrinsic size under the same transform, independent of viewport changes.
      style.width = retainedViewport
        ? `calc((100% + ${left}) * ${rasterScale})`
        : `${100 * rasterScale}%`;
      style.height = `${100 * rasterScale}%`;
      style.objectFit = 'none';
      // Native rotation keeps the outgoing content at its original top edge.
      style.objectPosition = target === canvas ? canvasPosition : 'left top';
      style.transformOrigin = '0 0';
      style.transform = rasterScale === 1 ? '' : `scale(${1 / rasterScale})`;
    }
    fitCanvas(current.scale);
    let attachedView: ViewRuntime | undefined;
    let stopInput: ReturnType<typeof bindCanvasInput> | undefined,
      stopSafeArea: (() => void) | undefined;
    let scheduledResize: ReturnType<ViewRuntime['requestFrameAt']> | undefined;
    const updateSize = (deferUntilFrame: boolean): boolean => {
      if (closed || !notify) return false;
      const next = metrics(),
        backingChanged =
          next.logicalWidth !== current.logicalWidth ||
          next.logicalHeight !== current.logicalHeight ||
          next.physicalRasterOffsetX !== current.physicalRasterOffsetX ||
          next.scale !== current.scale,
        environmentChanged =
          JSON.stringify(next.environment) !== JSON.stringify(current.environment);
      if (!backingChanged && !environmentChanged) return false;
      const wasLandscape = current.logicalWidth > current.logicalHeight;
      const isLandscape = next.logicalWidth > next.logicalHeight;
      // UIKit supplies the destination at rotation start. Start that layout immediately.
      if (deferUntilFrame && attachedView && wasLandscape === isLandscape) {
        // Each published generation invalidates layout, including a layout awaiting native IPC.
        // Let it finish, then sample the latest size and safe area together before the next build.
        scheduledResize ??= attachedView.requestFrameAt(0, () => {
          scheduledResize = undefined;
          updateSize(false);
        });
        return backingChanged;
      }
      const scaleChanged = next.scale !== current.scale;
      current = Object.freeze({
        ...next,
        environment: environmentChanged ? next.environment : current.environment,
        viewportGeneration: ++viewport,
        nativeSurfaceGeneration: backingChanged ? ++surface : surface,
      });
      if (scaleChanged) {
        fitCanvas(next.scale);
        platformViews?.refitCanvases();
        watchDpi();
      }
      notify({ kind: 'metrics', metrics: current });
      return backingChanged;
    };
    // Native hosts lay out through IPC. A generation published while that layout
    // waits discards it, so a continuous window resize would never present.
    const resize = () => updateSize(host.target === 'native');
    const resizeViewport = () => {
      if (resize()) frames.offerResize();
    };
    const scrolled = (event: Event) => {
      // An expanded view stays where it is on the screen.
      if (!expandable?.active || event.target !== document) resize();
    };
    const watchDpi = () => {
      media?.removeEventListener('change', resize);
      media = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      media.addEventListener('change', resize);
    };
    const lostCanvases = new Set<EventTarget>();
    const canDisplay = () => !document.hidden && !lostCanvases.size;
    const lost = (event: Event) => {
      event.preventDefault();
      if (closed || !event.currentTarget || lostCanvases.has(event.currentTarget)) return;
      lostCanvases.add(event.currentTarget);
      if (lostCanvases.size !== 1) return;
      display.lose();
      display.setVisible(false);
      notify?.({ kind: 'visibility', visible: false });
    };
    const restored = (event: Event) => {
      if (
        closed ||
        !event.currentTarget ||
        !lostCanvases.delete(event.currentTarget) ||
        lostCanvases.size
      )
        return;
      display.restore();
      display.setVisible(canDisplay());
      publishGeneration();
      notify?.({ kind: 'visibility', visible: canDisplay() });
    };
    function publishGeneration(): void {
      if (closed) return;
      renderer++;
      context++;
      surface++;
      viewport++;
      current = metrics();
      fitCanvas(current.scale);
      notify?.({ kind: 'metrics', metrics: current });
    }
    const visibility = () => {
      const visible = canDisplay();
      if (visible) resize();
      display.setVisible(visible);
      notify?.({ kind: 'visibility', visible });
    };
    function attachCanvas(view: ViewRuntime): void {
      let keySurface: HTMLElement | null = canvas.parentElement;
      // Semantics may move or remove the seed editor while the view stays mounted.
      while (keySurface && !keySurface.contains(inputHost)) keySurface = keySurface.parentElement;
      if (!keySurface) throw new Error('Web controls require an attached common input surface');
      stopInput = bindCanvasInput(canvas, view, {
        readBounds,
        ...(expandable ? { expandable } : {}),
        keySurface,
        ownsSemanticsTarget: interaction.ownsSemanticsTarget,
        semanticsTabHandled: interaction.semanticsTabHandled,
        ownsSemanticsAdjustmentTarget: interaction.ownsSemanticsAdjustmentTarget,
        ownsEditingTarget: interaction.ownsEditingTarget,
        ownsReadOnlyTarget: (target) => !!selectionContextMenu.readOnlyTarget(target),
        beginReadOnlySelection: (target, point) =>
          !!target &&
          (selectionContextMenu.readOnlyTarget(target)?.begin(target as Node, point) ?? false),
        ownsNativeSelectionTarget: (target) => selectionContextMenu.ownsTarget(target),
        usesNativeEditingMenu: interaction.usesNativeEditingMenu,
        usesNativeEditingSelection: interaction.usesNativeEditingSelection,
        beginNativeTouchSelection: interaction.beginNativeTouchSelection,
        hitsNativeSelectionHandle: interaction.hitsNativeSelectionHandle,
        ...(platformViews
          ? {
              ownsPlatformViewHitTarget: platformViews.ownsHitTarget,
              ownsPlatformViewNativeTarget: platformViews.ownsNativeTarget,
              handlePlatformViewTab: platformViews.handleTab,
              platformViewInputMatchesPresentation: platformViews.inputMatchesPresentation,
              bindPlatformViewCancellation: (cancel) => platformViews.bindInputCancellation(cancel),
            }
          : {}),
      });
      observer?.observe(readViewport());
    }
    function listenForContext(): void {
      canvas.addEventListener('webglcontextlost', lost);
      canvas.addEventListener('webglcontextrestored', restored);
    }
    function detachCanvas(replacing = false): void {
      stopInput?.(replacing);
      stopInput = undefined;
      observer?.unobserve(readViewport());
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
    }
    const stop = () => {
      scheduledResize?.dispose();
      scheduledResize = undefined;
      detachCanvas();
      attachedView = undefined;
      stopSafeArea?.();
      stopSafeArea = undefined;
      observer?.disconnect();
      observer = undefined;
      media?.removeEventListener('change', resize);
      media = undefined;
      window.removeEventListener('resize', resizeViewport);
      if (nativeIosViewport)
        window.removeEventListener(nativeViewportInsetsChanged, resizeViewport);
      window.removeEventListener('scroll', scrolled, true);
      if (expandable) {
        expandable.onStatusBarTap = null;
        document.removeEventListener('focusin', resize);
        document.removeEventListener('focusout', resize);
      }
      window.visualViewport?.removeEventListener('resize', resizeViewport);
      window.visualViewport?.removeEventListener('scroll', resize);
      document.removeEventListener('visibilitychange', visibility);
      notify = undefined;
    };
    display.bindSurface({
      ...(centerCanvas && platformViews
        ? {
            setPlatformViewComposition(active: boolean) {
              // Platform views and their foregrounds use the same top-left origin.
              const position = active ? 'left top' : defaultCanvasPosition;
              if (canvasPosition === position) return;
              canvasPosition = position;
              canvas.style.objectPosition = position;
            },
          }
        : {}),
      replace(create) {
        const previous = canvas,
          previousParent = previous.parentElement,
          focus = document.activeElement === previous;
        detachCanvas(true);
        cursor.remove(previous);
        const replacement = create(previous);
        if (
          replacement === previous ||
          replacement.parentElement !== previousParent ||
          replacement.ownerDocument !== document ||
          !replacement.isConnected
        )
          throw new Error('Invalid Web display canvas replacement');
        canvas = replacement;
        fitCanvas(current.scale);
        cursor.replaceCanvas(canvas);
        selectionContextMenu.replaceCanvas(canvas);
        listenForContext();
        if (attachedView) attachCanvas(attachedView);
        if (focus) canvas.focus({ preventScroll: true });
        return canvas;
      },
      publishGeneration,
      closeFailedView: () => notify?.({ kind: 'context-lost' }),
    });
    if (platformViews) {
      canvasViewport!.style.isolation = 'isolate';
      platformViews.bindGraphics(
        (target) => fitCanvas(current.scale, target),
        (target) => display.releasePlatformViewCanvas(target),
        lost,
        restored,
        (target) => display.parkPlatformViewCanvas(target),
      );
      display.bindPlatformViews(platformViews);
    }
    const assets = new ManifestAssetService(
      manifest,
      {
        async load(ref) {
          const bytes = files.get(ref.id);
          if (!bytes) throw new Error('Missing prepared Web asset');
          files.delete(ref.id);
          return bytes;
        },
      },
      {
        async decode(asset, bytes) {
          const decoded = backend.images.decode(asset, bytes);
          let face: FontFace | undefined;
          try {
            if (asset.kind === 'font') {
              try {
                face = await new window.FontFace(
                  asset.fontFamily!,
                  bytes.buffer instanceof ArrayBuffer
                    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
                    : new Uint8Array(bytes),
                ).load();
              } catch (error) {
                // CanvasKit can read font formats that the browser rejects, such as bitmap emoji.
                if (!(error instanceof window.DOMException) || error.name !== 'SyntaxError')
                  throw error;
              }
            }
            if (face) {
              fontSet.add(face);
              cssFonts.add(face);
            }
            return {
              descriptor: decoded.descriptor,
              retire() {
                if (face) {
                  fontSet.delete(face);
                  cssFonts.delete(face);
                }
                decoded.retire();
              },
            };
          } catch (error) {
            decoded.retire();
            throw error;
          }
        },
      },
      sha256,
    );
    viewLocale = bindViewLocale(
      () => options?.localeBoundary ?? canvas,
      options?.ownsDocument === true,
    );
    let stylesheetFont: ResourceId | undefined;
    // Graphite captures use RGBA. On a BGRA canvas they would compile different pipelines.
    const gpu = (window.navigator as { gpu?: { getPreferredCanvasFormat(): string } }).gpu;
    const warmUp =
      identity.renderer === 'skia-graphite' && gpu?.getPreferredCanvasFormat() === 'rgba8unorm';
    const services: ReturnType<typeof createWebServices>['services'] = {
      identity,
      readDefaultFont(assets: ReadonlyMap<string, ResourceId>) {
        const bundled = manifest.find((asset) => asset.kind === 'font' && assets.has(asset.id));
        return stylesheetFont ?? (bundled && assets.get(bundled.id));
      },
      ...(platformViews ? { platformViews: platformViews.registry } : {}),
      setViewLocale: viewLocale.update,
      foundationPlatform: getBrowserPlatformEnvironment(),
      clock: {
        ...(typeof window.requestIdleCallback === 'function' &&
        typeof window.cancelIdleCallback === 'function'
          ? {
              requestIdle(callback: (timeRemaining: () => number) => void) {
                if (closed) throw new Error('Web clock closed');
                const id = window.requestIdleCallback((deadline) => {
                  if (idleWork.delete(id) && !closed) callback(() => deadline.timeRemaining());
                });
                idleWork.add(id);
                return {
                  dispose() {
                    if (idleWork.delete(id)) window.cancelIdleCallback(id);
                  },
                };
              },
            }
          : {}),
        request(callback, inputDriven) {
          return frames.request(callback, inputDriven);
        },
      },
      assets,
      images: {
        create(resources, clock, time) {
          return new ImageService(
            resources,
            {
              assetManifestBytes: encodeImageAssetManifest(manifest),
              createRgbaFrame: (bytes, width, height) =>
                backend.images.createRgbaFrame(bytes, width, height),
              instantiateCodec: (bytes, options) => backend.images.instantiateCodec(bytes, options),
              async loadAsset(key, signal, progress) {
                const asset = imageAssets.get(key);
                if (!asset) throw new Error('Unknown image asset: ' + key);
                const url = new URL(asset.path, root);
                if (!isAppUrl(url, root)) throw new Error('Image asset escaped app root');
                const bytes = await readImageUrl(url.href, {}, signal, progress, (url, init) =>
                  fetch(url, { ...init, redirect: 'error' }),
                );
                if ((await sha256(bytes)) !== asset.sha256)
                  throw new Error('Image asset content hash mismatch: ' + key);
                return bytes;
              },
              loadNetwork: (url, headers, signal, progress) =>
                readImageUrl(
                  new URL(url, root).href,
                  headers,
                  signal,
                  progress,
                  options?.backend?.fetch,
                ),
            },
            clock,
            time,
          );
        },
      },
      pictures: {
        create(resources) {
          const pictures = new FramePictureService(
            resources,
            backend.pictures.framePictures,
            owner,
          );
          platformViews?.native?.bindPictures((resource) => pictures.commands(resource));
          return pictures;
        },
      },
      rasterization: {
        create: (resources) =>
          new RasterizationService(
            resources,
            {
              ...(warmUp && services.clock.requestIdle
                ? {
                    scheduleShaderWarmUp(work: () => Promise<void>) {
                      // The first opportunity can be the tail of the frame that mounted
                      // the menu. Give it a few idle opportunities without forcing a frame.
                      let attempts = 0;
                      const run = (remaining: () => number) => {
                        if (document.hidden) return;
                        if (remaining() < 4) {
                          if (++attempts < 3) services.clock.requestIdle?.(run);
                          return;
                        }
                        void work().catch(
                          recoveredErrorReporter(options?.reportError, 'shader warm-up'),
                        );
                      };
                      services.clock.requestIdle?.(run);
                    },
                  }
                : {}),
              rasterize: (capture, width, height) =>
                backend.pictures.rasterize(capture, width, height),
              ...(backend.pictures.rasterizeAsync
                ? {
                    rasterizeAsync: (capture, width, height) =>
                      backend.pictures.rasterizeAsync!(capture, width, height),
                  }
                : {}),
              dispose: () => backend.pictures.retirePictures(),
            },
            // A capture drawn later keeps its recording, and a cache of captures by recording
            // would then keep every recording it has seen alive.
            { bitmapCache: !backend.pictures.rasterizeAsync },
          ),
      },
      renderer: {
        async create(_surface, resources) {
          backend.bind(resources);
          stylesheetFont = await loadStylesheetFonts(document, backend.fonts, options?.signal);
          if (options?.backend?.readFallbackFont) {
            try {
              const font = await options.backend.readFallbackFont(window);
              if (font) await registerFallbackFont(font.family, font.bytes);
            } catch (error) {
              window.console.warn('Could not load the configured system fallback font', error);
            }
          }
          return display;
        },
      },
      paths: backend.paths,
      text: { create: () => backend.text },
      editing: interaction.editing,
      semantics: interaction.semantics,
      nativeSelectionContextMenu: selectionContextMenu,
      surface: {
        owner,
        readMetrics: () => current,
        attach(view: ViewRuntime, callback) {
          if (closed || notify) throw new Error('Web surface closed/already attached');
          notify = callback;
          attachedView = view;
          platformViews?.native?.attach(view);
          observer = new window.ResizeObserver(resizeViewport);
          attachCanvas(view);
          window.addEventListener('resize', resizeViewport);
          if (nativeIosViewport)
            window.addEventListener(nativeViewportInsetsChanged, resizeViewport);
          window.addEventListener('scroll', scrolled, true);
          if (expandable) {
            expandable.onStatusBarTap = () => view.handleStatusBarTap();
            // What the keyboard covers counts only while a field has the focus.
            document.addEventListener('focusin', resize);
            document.addEventListener('focusout', resize);
          }
          window.visualViewport?.addEventListener('resize', resizeViewport);
          window.visualViewport?.addEventListener('scroll', resize);
          document.addEventListener('visibilitychange', visibility);
          watchDpi();
          stopSafeArea = safeArea?.subscribe(resize);
          updateSize(false);
          let alive = true;
          return {
            dispose() {
              if (!alive) return;
              alive = false;
              stop();
            },
          };
        },
        async dispose() {
          if (closed) return;
          closed = true;
          stopBlockedResources();
          platformViews?.dispose();
          if (platformViews) canvasViewport!.style.isolation = isolation;
          viewLocale?.dispose();
          stop();
          environment.dispose();
          frames.dispose();
          for (const id of idleWork) window.cancelIdleCallback(id);
          idleWork.clear();
          interaction.dispose();
          selectionContextMenu.dispose();
          cursor.dispose();
          assets.dispose();
          for (const face of cssFonts) fontSet.delete(face);
          cssFonts.clear();
          inputHost.style.removeProperty('--urivf-selection-fallback');
          try {
            await platformViews?.native?.dispose();
          } finally {
            await display.dispose();
          }
        },
      },
    };
    display.setVisible(!document.hidden);
    listenForContext();
    return {
      services,
      registerFallbackFont,
      bindOpenUrl,
      cursor,
      selectionContextMenu,
      definition,
    };
  } catch (error) {
    const errors = [error];
    for (const close of [
      stopBlockedResources,
      () => {
        platformViews?.dispose();
        if (platformViews) canvasViewport!.style.isolation = isolation;
      },
      () => viewLocale?.dispose(),
      () => nativeSelectionContextMenu?.dispose(),
      () => environment.dispose(),
      () => interaction.dispose(),
      () => cursor.dispose(),
    ])
      try {
        close();
      } catch (failure) {
        errors.push(failure);
      }
    if (errors.length > 1)
      throw new AggregateError(errors, 'Web service initialization cleanup failed');
    throw error;
  }
}
