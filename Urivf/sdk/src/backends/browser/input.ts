// SPDX-License-Identifier: BSD-3-Clause
import type { ViewRuntime } from '@urivf/core/hosting/runtime';
import type { PointerEvent as FrameworkPointerEvent } from '@urivf/core/ui/input';
import { RawKeyEventDataWeb } from '@urivf/core/services/raw-keyboard-web';
import { getFrontendHost } from './platform.ts';
import type { ExpandableView } from './expandable-view.ts';
export function isArrowKey(key: string): boolean {
  return key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight';
}
export function isContextMenuClick(event: MouseEvent, macOS: boolean): boolean {
  return event.button === 2 || (macOS && event.button === 0 && event.ctrlKey);
}
/** Canvas captures its own streams; native overlays own their input. */
export function bindCanvasInput(
  canvas: HTMLCanvasElement,
  view: ViewRuntime,
  options: {
    readonly readBounds?: () => DOMRect;
    readonly expandable?: ExpandableView;
    readonly keySurface?: HTMLElement;
    readonly ownsEditingTarget?: (target: EventTarget | null) => boolean;
    readonly ownsSemanticsTarget?: (target: EventTarget | null) => boolean;
    readonly semanticsTabHandled?: (target: EventTarget | null) => void;
    readonly ownsSemanticsAdjustmentTarget?: (target: EventTarget | null) => boolean;
    readonly ownsReadOnlyTarget?: (target: EventTarget | null) => boolean;
    readonly beginReadOnlySelection?: (
      target: EventTarget | null,
      point: { x: number; y: number },
    ) => boolean;
    readonly ownsNativeSelectionTarget?: (target: EventTarget | null) => boolean;
    readonly usesNativeEditingMenu?: (target: EventTarget | null) => boolean;
    readonly usesNativeEditingSelection?: (target: EventTarget | null) => boolean;
    readonly beginNativeTouchSelection?: (
      target: EventTarget | null,
      position: { x: number; y: number },
    ) => boolean;
    readonly hitsNativeSelectionHandle?: (position: { x: number; y: number }) => boolean;
    readonly ownsPlatformViewHitTarget?: (target: EventTarget | null) => boolean;
    readonly ownsPlatformViewNativeTarget?: (target: EventTarget | null) => boolean;
    readonly handlePlatformViewTab?: (event: KeyboardEvent) => boolean;
    readonly platformViewInputMatchesPresentation?: () => boolean;
    readonly bindPlatformViewCancellation?: (cancel: (() => void) | undefined) => void;
  } = {},
): (replacing?: boolean) => void {
  const window = canvas.ownerDocument.defaultView!;
  const { HTMLElement, HTMLButtonElement, HTMLInputElement, HTMLTextAreaElement } = window;
  const { target, os } = getFrontendHost(window);
  const preventBrowserZoom = target === 'web' && os !== 'iOS' && os !== 'android';
  const readBounds = options.readBounds ?? (() => canvas.getBoundingClientRect());
  const { expandable } = options;
  let live = true;
  let rejectedTarget: EventTarget | null = null;
  let handleTouchTarget: EventTarget | null = null;
  let focusBeforeTouch: Element | null | undefined;
  /** The pointer of the last touch on the canvas. */
  let touched: number | undefined;
  /** A touch that the browser may scroll its document with, and whether it does. */
  let shared: { readonly touch: number; readonly pointer: number; taken: boolean } | undefined;
  const pointers = new Set<number>(),
    readingPointers = new Map<
      number,
      { x: number; y: number; start: number; scrolling: boolean }
    >(),
    handlePointers = new Set<number>(),
    controlClickPointers = new Set<number>(),
    menuPointers = new Set<number>(),
    platformPointers = new Set<number>(),
    keySurface = options.keySurface ?? canvas;
  const selectionStyles = ['user-select', '-webkit-user-select', '-webkit-touch-callout'];
  const previousSelectionStyles = selectionStyles.map((property) => ({
    property,
    value: keySurface.style.getPropertyValue(property),
    priority: keySurface.style.getPropertyPriority(property),
  }));
  for (const property of selectionStyles) keySurface.style.setProperty(property, 'none');
  canvas.tabIndex = 0;
  canvas.style.touchAction = 'none';
  // The canvas receives keyboard events; widgets draw their own focus indicators.
  canvas.style.outline = 'none';
  canvas.style.setProperty('-webkit-tap-highlight-color', 'transparent');
  const pointer = (kind: FrameworkPointerEvent['kind']) => (event: PointerEvent) => {
    if (!live) return;
    if (kind === 'down' && event.pointerType === 'touch')
      touched = event.target === canvas ? event.pointerId : undefined;
    const rect = readBounds(),
      metrics = view.currentMetrics;
    if (!rect.width || !rect.height) return;
    const x = ((event.clientX - rect.left) * metrics.logicalWidth) / rect.width,
      y = ((event.clientY - rect.top) * metrics.logicalHeight) / rect.height;
    if (kind === 'down') {
      rejectedTarget = null;
      menuPointers.delete(event.pointerId);
      controlClickPointers.delete(event.pointerId);
      if (
        isContextMenuClick(event, os === 'macOS') &&
        (options.ownsNativeSelectionTarget?.(event.target) ||
          (options.usesNativeEditingMenu?.(event.target) &&
            !options.usesNativeEditingSelection?.(event.target)))
      ) {
        // The browser needs the original menu target when it performs its hit test.
        // Cancel the text control's pointer default, keeping the contextmenu event.
        menuPointers.add(event.pointerId);
        event.preventDefault();
        return;
      }
    }
    if (menuPointers.has(event.pointerId)) {
      if (event.buttons && kind !== 'cancel') return;
      menuPointers.delete(event.pointerId);
      if (kind !== 'move') return;
    }
    if (kind === 'down' && options.beginReadOnlySelection?.(event.target, { x, y })) {
      readingPointers.set(event.pointerId, { x, y, start: event.timeStamp, scrolling: false });
      return;
    }
    const reading = readingPointers.get(event.pointerId);
    if (reading) {
      if (kind === 'up' || kind === 'cancel' || (kind === 'move' && !event.buttons))
        readingPointers.delete(event.pointerId);
      else if (kind === 'move' && event.pointerType === 'touch') {
        if (
          !reading.scrolling &&
          event.timeStamp - reading.start < 420 &&
          Math.hypot(x - reading.x, y - reading.y) > 5
        )
          reading.scrolling = true;
        if (reading.scrolling) {
          view.dispatchPointer({
            kind: 'wheel',
            pointer: event.pointerId,
            device: 'touch',
            buttons: 0,
            x,
            y,
            deltaX: reading.x - x,
            deltaY: reading.y - y,
            timestamp: event.timeStamp,
            viewportGeneration: metrics.viewportGeneration,
          });
          reading.x = x;
          reading.y = y;
        }
      }
      return;
    }
    if (kind === 'down' && os === 'iOS') {
      handlePointers.delete(event.pointerId);
      handleTouchTarget = null;
      if (
        event.pointerType === 'touch' &&
        (event.target === canvas || options.usesNativeEditingSelection?.(event.target)) &&
        options.hitsNativeSelectionHandle?.({ x, y })
      ) {
        handlePointers.add(event.pointerId);
        handleTouchTarget = event.target;
      }
    }
    if (handlePointers.has(event.pointerId)) {
      if (kind === 'up' || kind === 'cancel') handlePointers.delete(event.pointerId);
      return;
    }
    if (kind === 'down') {
      const nativeTouch = options.beginNativeTouchSelection?.(event.target, {
        x,
        y,
      });
      const keepInput =
        !(event.target === canvas && canvas.draggable) &&
        !options.ownsNativeSelectionTarget?.(event.target) &&
        options.ownsEditingTarget?.(canvas.ownerDocument.activeElement);
      // On touch WebViews the compatibility mouse-down can focus the canvas after pointer-up.
      // The widget may have focused its native editor during pointer-up.
      if (!nativeTouch) {
        if (options.ownsReadOnlyTarget?.(event.target) || options.ownsEditingTarget?.(event.target))
          rejectedTarget = event.target;
        if (
          options.ownsReadOnlyTarget?.(event.target) ||
          options.ownsEditingTarget?.(event.target) ||
          keepInput ||
          (event.pointerType === 'touch' && event.target === canvas)
        )
          event.preventDefault();
        if (!keepInput) canvas.focus({ preventScroll: true });
      }
      if (!live) return;
      pointers.add(event.pointerId);
      // WebKit reports Control-click on a canvas as the primary mouse button.
      if (
        !nativeTouch &&
        os === 'macOS' &&
        event.pointerType === 'mouse' &&
        event.button === 0 &&
        event.ctrlKey &&
        !options.usesNativeEditingSelection?.(event.target)
      )
        controlClickPointers.add(event.pointerId);
      if (
        !nativeTouch &&
        (!options.ownsNativeSelectionTarget?.(event.target) || event.button === 0)
      )
        canvas.setPointerCapture(event.pointerId);
      if (!live) return;
    }
    const samples =
      kind === 'move' && event.pointerType === 'touch' && pointers.has(event.pointerId)
        ? event.getCoalescedEvents?.()
        : undefined;
    view.dispatchPointer({
      kind: kind === 'move' && !pointers.has(event.pointerId) ? 'hover' : kind,
      pointer: event.pointerId,
      device:
        event.pointerType === 'mouse' ||
        event.pointerType === 'touch' ||
        event.pointerType === 'pen'
          ? event.pointerType
          : 'unknown',
      buttons:
        controlClickPointers.has(event.pointerId) && event.buttons & 1
          ? (event.buttons & ~1) | 2
          : event.buttons,
      x,
      y,
      timestamp: event.timeStamp,
      ...(samples && samples.length > 1
        ? {
            // Match the drag velocity tracker's sample capacity.
            coalescedSamples: samples.slice(-20).map((sample) => ({
              x: ((sample.clientX - rect.left) * metrics.logicalWidth) / rect.width,
              y: ((sample.clientY - rect.top) * metrics.logicalHeight) / rect.height,
              timestamp: sample.timeStamp,
            })),
          }
        : {}),
      viewportGeneration: metrics.viewportGeneration,
    });
    if (kind === 'up' || kind === 'cancel') {
      pointers.delete(event.pointerId);
      controlClickPointers.delete(event.pointerId);
      platformPointers.delete(event.pointerId);
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    }
  };
  const down = pointer('down'),
    move = pointer('move'),
    up = pointer('up'),
    cancel = pointer('cancel'),
    leave = pointer('leave');
  // The browser cancels the pointer of a touch that scrolls its document, and goes on sending the
  // touch. For the app the same pointer goes on, so that its list keeps following the finger.
  const canceled = (event: PointerEvent) => {
    if (shared?.pointer === event.pointerId && pointers.has(event.pointerId)) shared.taken = true;
    else cancel(event);
  };
  const lostCapture = (event: PointerEvent) => {
    if (shared?.taken && shared.pointer === event.pointerId) return;
    if (pointers.has(event.pointerId)) cancel(event);
  };
  const dispatchShared = (
    kind: 'move' | 'up' | 'cancel',
    point?: { readonly clientX: number; readonly clientY: number },
    timestamp = window.performance.now(),
  ) => {
    const { pointer } = shared!;
    if (kind !== 'move') shared = undefined;
    if (!live || !pointers.has(pointer)) return;
    if (kind !== 'move') pointers.delete(pointer);
    const rect = readBounds(),
      metrics = view.currentMetrics;
    view.dispatchPointer({
      kind,
      pointer,
      device: 'touch',
      buttons: kind === 'move' ? 1 : 0,
      x: point ? ((point.clientX - rect.left) * metrics.logicalWidth) / rect.width : 0,
      y: point ? ((point.clientY - rect.top) * metrics.logicalHeight) / rect.height : 0,
      timestamp,
      viewportGeneration: metrics.viewportGeneration,
    });
  };
  const sharedTouch = (event: TouchEvent) => {
    const touch = [...event.changedTouches].find(({ identifier }) => identifier === shared?.touch);
    if (!shared || !touch) return;
    if (!shared.taken) {
      if (event.type !== 'touchmove') shared = undefined;
    } else if (event.type === 'touchmove') dispatchShared('move', touch, event.timeStamp);
    else dispatchShared(event.type === 'touchend' ? 'up' : 'cancel', touch, event.timeStamp);
  };
  const mouseDown = (event: MouseEvent) => {
    if (rejectedTarget && event.target === rejectedTarget) {
      event.preventDefault();
      return;
    }
    if (options.usesNativeEditingMenu?.(event.target)) return;
    // iOS WebKit can still run mouse focus handling after a canceled touch pointer-down.
    if (
      options.ownsEditingTarget?.(event.target) ||
      (event.target === canvas &&
        !canvas.draggable &&
        options.ownsEditingTarget?.(canvas.ownerDocument.activeElement))
    )
      event.preventDefault();
  };
  // WebKit's selection gesture also observes touchstart on a focusable canvas.
  // Cancel it on framework hit surfaces while preserving their Pointer Events.
  const canvasTouchStart = (event: TouchEvent) => {
    // Elsewhere the canvas alone keeps the browser from scrolling, with its `touch-action`.
    if (os !== 'iOS' && !expandable?.active) return;
    focusBeforeTouch = undefined;
    if (handleTouchTarget === event.target) {
      handleTouchTarget = null;
      return;
    }
    if (
      event.target === canvas ||
      options.ownsPlatformViewHitTarget?.(event.target) ||
      options.ownsNativeSelectionTarget?.(event.target)
    ) {
      const doc = canvas.ownerDocument;
      if (event.touches.length === 1 && !doc.hasFocus()) focusBeforeTouch = doc.activeElement;
      if (event.touches.length === 1) {
        // The last touch went away without a word.
        if (shared?.taken) dispatchShared('cancel');
        shared = undefined;
        const pointer = touched;
        if (
          pointer !== undefined &&
          event.target === canvas &&
          pointers.has(pointer) &&
          expandable?.follow(event, () => view.scrollsPage(pointer))
        ) {
          shared = { touch: event.changedTouches[0]!.identifier, pointer, taken: false };
          return;
        }
      }
      event.preventDefault();
    }
  };
  const canvasTouchEnd = (event: TouchEvent) => {
    const previous = focusBeforeTouch;
    focusBeforeTouch = undefined;
    const editor = canvas.ownerDocument.activeElement;
    // On a newly opened WebView, pointerup can set activeElement without opening the keyboard.
    // Complete that tap's focus request while WebKit is handling the corresponding touchend.
    if (
      previous !== undefined &&
      event.touches.length === 0 &&
      editor !== previous &&
      (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) &&
      !editor.readOnly &&
      options.ownsEditingTarget?.(editor)
    )
      editor.focus({ preventScroll: true });
  };
  const selectStart = (event: Event) => {
    if (rejectedTarget && event.target === rejectedTarget) {
      event.preventDefault();
      return;
    }
    if (
      !options.ownsReadOnlyTarget?.(event.target) &&
      !options.ownsEditingTarget?.(event.target) &&
      !options.ownsNativeSelectionTarget?.(event.target) &&
      !options.ownsPlatformViewNativeTarget?.(event.target)
    )
      event.preventDefault();
  };
  const contextMenu = (event: Event) => {
    if (rejectedTarget && event.target === rejectedTarget) {
      event.preventDefault();
      return;
    }
    if (
      !options.usesNativeEditingMenu?.(event.target) &&
      (options.ownsEditingTarget?.(event.target) || options.ownsSemanticsTarget?.(event.target))
    )
      event.preventDefault();
  };
  const nativePointer = (handler: (event: PointerEvent) => void) => (event: PointerEvent) => {
    if (readingPointers.has(event.pointerId) && event.target !== canvas) {
      handler(event);
      return;
    }
    if (options.ownsPlatformViewHitTarget?.(event.target)) {
      if (handler === down) {
        if (options.platformViewInputMatchesPresentation?.() === false) return;
        platformPointers.add(event.pointerId);
      }
      if (
        handler === down ||
        pointers.has(event.pointerId) ||
        (!event.buttons && (handler === move || handler === leave))
      )
        handler(event);
      return;
    }
    if (
      options.ownsReadOnlyTarget?.(event.target) ||
      options.ownsEditingTarget?.(event.target) ||
      options.ownsNativeSelectionTarget?.(event.target) ||
      options.ownsPlatformViewHitTarget?.(event.target)
    )
      handler(event);
  };
  const nativeDown = nativePointer(down),
    nativeMove = nativePointer(move),
    nativeUp = nativePointer(up),
    nativeCancel = nativePointer(cancel),
    nativeLeave = nativePointer(leave);
  const cancelBrowserZoom = (event: Event) => {
    if (live) event.preventDefault();
  };
  const wheel = (event: WheelEvent) => {
    if (!live || (preventBrowserZoom && event.ctrlKey)) return;
    const rect = readBounds(),
      metrics = view.currentMetrics,
      unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? metrics.logicalHeight : 1;
    view.dispatchPointer({
      kind: 'wheel',
      pointer: 0,
      device: 'mouse',
      buttons: 0,
      x: ((event.clientX - rect.left) * metrics.logicalWidth) / rect.width,
      y: ((event.clientY - rect.top) * metrics.logicalHeight) / rect.height,
      deltaX: event.deltaX * unit,
      deltaY: event.deltaY * unit,
      timestamp: event.timeStamp,
      viewportGeneration: metrics.viewportGeneration,
      respondToSignal: (allowPlatformDefault) => {
        if (!allowPlatformDefault) event.preventDefault();
      },
    });
  };
  const nativeWheel = (event: WheelEvent) => {
    // Desktop browsers can report a trackpad pinch as Ctrl+wheel. Cancel zoom
    // in capture so the canvas and its DOM overlays share the same behavior.
    if (preventBrowserZoom && event.ctrlKey) {
      cancelBrowserZoom(event);
      return;
    }
    if (options.ownsPlatformViewHitTarget?.(event.target)) {
      if (options.platformViewInputMatchesPresentation?.() !== false) wheel(event);
      return;
    }
    if (
      options.ownsReadOnlyTarget?.(event.target) ||
      options.ownsEditingTarget?.(event.target) ||
      options.ownsNativeSelectionTarget?.(event.target)
    )
      wheel(event);
  };
  const key = (event: KeyboardEvent) => {
    if (live && options.handlePlatformViewTab?.(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const target = event.target,
      editing = !!options.ownsEditingTarget?.(target);
    if (
      editing &&
      (event.isComposing ||
        (target instanceof HTMLElement && target.dataset.urivfComposing === 'true'))
    )
      return;
    if (
      !live ||
      (target !== canvas &&
        !editing &&
        (!options.ownsSemanticsTarget?.(target) ||
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          (target instanceof HTMLElement && target.isContentEditable)))
    )
      return;
    if (
      editing &&
      ((options.usesNativeEditingMenu?.(target) &&
        (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) ||
        (options.usesNativeEditingSelection?.(target) &&
          (isArrowKey(event.key) ||
            ['Home', 'End'].includes(event.key) ||
            ((event.ctrlKey || event.metaKey) &&
              ['a', 'c', 'x', 'v'].includes(event.key.toLowerCase())))))
    )
      return;
    if (isArrowKey(event.key) && options.ownsSemanticsAdjustmentTarget?.(target)) return;
    const capsLock = event.getModifierState('CapsLock'),
      numLock = event.getModifierState('NumLock'),
      scrollLock = event.getModifierState('ScrollLock');
    const handled = view.controller?.rawKey
      ? view.dispatchRawKey(
          Object.freeze({
            type: event.type,
            keymap: 'web',
            code: event.code,
            key: event.key,
            location: event.location,
            keyCode: event.keyCode,
            metaState:
              (event.shiftKey ? RawKeyEventDataWeb.modifierShift : 0) |
              (event.altKey ? RawKeyEventDataWeb.modifierAlt : 0) |
              (event.ctrlKey ? RawKeyEventDataWeb.modifierControl : 0) |
              (event.metaKey ? RawKeyEventDataWeb.modifierMeta : 0) |
              (numLock ? RawKeyEventDataWeb.modifierNumLock : 0) |
              (capsLock ? RawKeyEventDataWeb.modifierCapsLock : 0) |
              (scrollLock ? RawKeyEventDataWeb.modifierScrollLock : 0),
          }),
        )
      : /* oxlint-disable no-control-regex -- Control code points are deliberately matched for input validation or normalization. */
        view.dispatchKey({
          kind: event.type === 'keydown' ? 'down' : 'up',
          key: event.key,
          character:
            [...event.key].length === 1 && !/^[\x00-\x1f\x7f-\x9f]$/.test(event.key)
              ? event.key
              : null,
          code: event.code,
          location: event.location,
          timestamp: event.timeStamp,
          platform: 'web',
          locks: { capsLock, numLock, scrollLock },
          shift: event.shiftKey,
          control: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
          repeat: event.repeat,
        });
    /* oxlint-enable no-control-regex */
    // A focused DOM semantics button has its own keyboard activation when
    // there is no Core shortcut. Handled Core commands still suppress it.
    const nativeActivation =
      target instanceof HTMLButtonElement &&
      options.ownsSemanticsTarget?.(target) &&
      (event.key === ' ' || event.key === 'Enter');
    if (
      handled &&
      event.type === 'keydown' &&
      event.key === 'Tab' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    )
      options.semanticsTabHandled?.(target);
    if (handled || (!editing && !nativeActivation && ['Tab', ' ', 'Enter'].includes(event.key)))
      event.preventDefault();
  };
  const focus = () => {
      if (live) view.dispatchKeyboardFocusGained();
    },
    blur = () => {
      if (live) view.dispatchKeyboardFocusLost();
    };
  const cancelPlatformPointers = () => {
    for (const pointer of platformPointers) {
      platformPointers.delete(pointer);
      if (!pointers.delete(pointer)) continue;
      view.dispatchPointer({
        kind: 'cancel',
        pointer,
        device: 'unknown',
        buttons: 0,
        x: 0,
        y: 0,
        timestamp: window.performance.now(),
        viewportGeneration: view.currentMetrics.viewportGeneration,
      });
      if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    }
  };
  options.bindPlatformViewCancellation?.(cancelPlatformPointers);
  canvas.addEventListener('focus', focus);
  canvas.addEventListener('blur', blur);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', canceled);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('lostpointercapture', lostCapture);
  canvas.addEventListener('wheel', wheel, { passive: false });
  keySurface.addEventListener('mousedown', mouseDown, true);
  const blocksTouch = os === 'iOS' || (os === 'android' && expandable !== undefined);
  if (blocksTouch) {
    keySurface.addEventListener('touchstart', canvasTouchStart, { capture: true, passive: false });
    keySurface.addEventListener('touchend', canvasTouchEnd, true);
  }
  if (expandable)
    for (const type of ['touchmove', 'touchend', 'touchcancel'] as const)
      canvas.addEventListener(type, sharedTouch, { passive: true });
  keySurface.addEventListener('keydown', key, true);
  keySurface.addEventListener('keyup', key, true);
  keySurface.addEventListener('selectstart', selectStart, true);
  keySurface.addEventListener('contextmenu', contextMenu, true);
  keySurface.addEventListener('pointerdown', nativeDown, true);
  keySurface.addEventListener('pointermove', nativeMove, true);
  keySurface.addEventListener('pointerup', nativeUp, true);
  keySurface.addEventListener('pointercancel', nativeCancel, true);
  keySurface.addEventListener('pointerleave', nativeLeave, true);
  keySurface.addEventListener('wheel', nativeWheel, { capture: true, passive: false });
  if (preventBrowserZoom) {
    // Safari can deliver the pinch as a gesture instead of a wheel event.
    keySurface.addEventListener('gesturestart', cancelBrowserZoom, {
      capture: true,
      passive: false,
    });
    keySurface.addEventListener('gesturechange', cancelBrowserZoom, {
      capture: true,
      passive: false,
    });
  }
  return (replacing = false) => {
    if (!live) return;
    live = false;
    options.bindPlatformViewCancellation?.(undefined);
    const errors: unknown[] = [];
    try {
      if (!replacing) view.dispatchKeyboardFocusLost();
    } catch (error) {
      errors.push(error);
    }
    for (const pointer of pointers)
      try {
        if (replacing)
          view.dispatchPointer({
            kind: 'cancel',
            pointer,
            device: 'unknown',
            buttons: 0,
            x: 0,
            y: 0,
            timestamp: canvas.ownerDocument.defaultView!.performance.now(),
            viewportGeneration: view.currentMetrics.viewportGeneration,
          });
        if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
      } catch (error) {
        errors.push(error);
      }
    pointers.clear();
    canvas.removeEventListener('focus', focus);
    canvas.removeEventListener('blur', blur);
    keySurface.removeEventListener('pointerdown', nativeDown, true);
    keySurface.removeEventListener('pointermove', nativeMove, true);
    keySurface.removeEventListener('pointerup', nativeUp, true);
    keySurface.removeEventListener('pointercancel', nativeCancel, true);
    keySurface.removeEventListener('pointerleave', nativeLeave, true);
    keySurface.removeEventListener('wheel', nativeWheel, true);
    if (preventBrowserZoom) {
      keySurface.removeEventListener('gesturestart', cancelBrowserZoom, true);
      keySurface.removeEventListener('gesturechange', cancelBrowserZoom, true);
    }
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', up);
    canvas.removeEventListener('pointercancel', canceled);
    canvas.removeEventListener('pointerleave', leave);
    canvas.removeEventListener('lostpointercapture', lostCapture);
    canvas.removeEventListener('wheel', wheel);
    keySurface.removeEventListener('mousedown', mouseDown, true);
    if (blocksTouch) {
      keySurface.removeEventListener('touchstart', canvasTouchStart, true);
      keySurface.removeEventListener('touchend', canvasTouchEnd, true);
    }
    if (expandable)
      for (const type of ['touchmove', 'touchend', 'touchcancel'] as const)
        canvas.removeEventListener(type, sharedTouch);
    keySurface.removeEventListener('keydown', key, true);
    keySurface.removeEventListener('keyup', key, true);
    keySurface.removeEventListener('selectstart', selectStart, true);
    keySurface.removeEventListener('contextmenu', contextMenu, true);
    for (const { property, value, priority } of previousSelectionStyles)
      keySurface.style.setProperty(property, value, priority);
    if (errors.length) throw new AggregateError(errors, 'Canvas input cleanup failed');
  };
}
