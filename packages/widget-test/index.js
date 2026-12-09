// SPDX-License-Identifier: BSD-3-Clause
import { readFile } from 'node:fs/promises';
import CanvasKitInit from 'canvaskit-wasm';
import { sameKey } from '@urivf/core/foundation/key';
import { FoundationPlatform } from '@urivf/core/foundation/platform';
import { widgetApplication } from '@urivf/core/framework/widgets/root';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';
import { MethodCall } from '@urivf/core/services/message-codec';
import { JSONMethodCodec, StandardMethodCodec } from '@urivf/core/services/message-codecs';
import { bootstrapApplication } from '@urivf/sdk/runtime/bootstrap';
import { installOsServices } from '@urivf/sdk/runtime/os-services';
import { PluginPlatformMessagePort } from '@urivf/sdk/runtime/plugin-port';
import { WebSkiaLibrary } from '@urivf/skia-web/library';

const empty = () => {};
let wasm,
  skia,
  nextView = 0;

export async function mountWidget(widget, options = {}) {
  const module = await (wasm ??= readFile(
    new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm')),
  ).then(WebAssembly.compile));
  const ck = await (skia ??= CanvasKitInit());
  const owner = { id: `widget-test-${++nextView}`, generation: 1 };
  const library = new WebSkiaLibrary(
    ck,
    () => {
      throw new Error('Widget tests have no display canvas');
    },
    owner,
  );
  const taffy = options.openLayout?.() ?? webTaffySession(module);
  const originalPlatform = FoundationPlatform.hostEnvironment;
  const target = options.platform ?? { kind: 'web', operatingSystem: 'unknown' };
  const metrics = {
    logicalWidth: options.width ?? 400,
    logicalHeight: options.height ?? 320,
    physicalWidth: options.width ?? 400,
    physicalHeight: options.height ?? 320,
    scale: 1,
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
    ...(options.environment ? { environment: options.environment } : {}),
  };
  let time = 0,
    pointer = 0,
    nodes = [],
    font,
    handlesBack = false,
    submitted = 0;
  const ticks = new Set();
  const errors = [];
  const port = new PluginPlatformMessagePort({ androidBack: target.operatingSystem === 'android' });
  const navigationCodec = new JSONMethodCodec();
  const backCodec = new StandardMethodCodec();
  installOsServices(port, {
    readEnvironment: () => ({
      locales: ['en-US'],
      localeSource: 'runtime',
      brightness: 'light',
      lifecycle: 'resumed',
      textScale: 1,
      capabilities: {
        clipboardRead: 'unavailable',
        clipboardWrite: 'unavailable',
        navigation: 'available',
      },
    }),
    observe: () => ({ dispose: empty }),
    setFrameworkHandlesBack(enabled) {
      handlesBack = enabled;
    },
    pop: () => options.onUnhandledBack?.(),
  });

  const definition = widgetApplication({ id: owner.id, createRoot: () => widget });
  const application = await bootstrapApplication(definition, {
    identity: { target: 'web' },
    foundationPlatform: target,
    time: { now: () => time },
    clock: {
      request(callback) {
        ticks.add(callback);
        return {
          dispose: () => {
            ticks.delete(callback);
          },
        };
      },
    },
    taffy,
    assets: { resolve: async () => [], dispose: empty },
    surface: {
      owner,
      readMetrics: () => metrics,
      attach: () => ({ dispose: empty }),
      dispose: empty,
    },
    renderer: {
      create(_surface, resources) {
        library.bind(resources);
        if (options.font) font = library.registerFont(options.font.family, options.font.bytes);
        return {
          capabilities: { notifications: 'unavailable' },
          updateMetrics: empty,
          submit(frame, lease) {
            lease.transfer();
            lease.returnBy('renderer');
            submitted = frame.token.sequence;
            return { status: 'accepted', submission: submitted };
          },
          dispose: empty,
        };
      },
    },
    readDefaultFont: () => font,
    text: { create: () => library },
    paths: library,
    editing: {
      capabilities: {
        indexUnit: 'utf16',
        composing: 'unavailable',
        selectionDirection: 'observed',
      },
      bind(_owner, initial, _changed, metadata) {
        let value = initial;
        return {
          read: () => value,
          replace(next) {
            value = next;
          },
          focus() {
            metadata?.focusChanged?.(true);
          },
          blur() {
            metadata?.focusChanged?.(false);
          },
          dispose: empty,
        };
      },
      dispose: empty,
    },
    semantics: {
      capability: 'dom',
      captureTextGeometry: false,
      bind(initial) {
        nodes = initial;
        return {
          update(next) {
            nodes = next;
          },
          dispose() {
            nodes = [];
          },
        };
      },
      dispose: empty,
    },
    platformMessages: port,
    initializePlatformServices: true,
    reportError: (error) => errors.push(error),
  }).catch(async (error) => {
    await Promise.allSettled([
      Promise.resolve().then(() => taffy.close()),
      Promise.resolve().then(() => library.dispose()),
    ]);
    FoundationPlatform.configure(originalPlatform);
    throw error;
  });
  const view = application.view;
  const root = view.controller;
  const pump = async (elapsed = 0) => {
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new RangeError('Invalid elapsed test time');
    time += elapsed;
    await Promise.resolve();
    const due = [...ticks];
    for (const callback of due) {
      if (ticks.delete(callback))
        callback({ tick: time, dispatch: time, queueDelay: 0, clockUncertainty: 0 });
    }
    await view.waitForFrameBuild();
    if (errors.length) throw errors.shift();
    return submitted;
  };
  const dispose = async () => {
    try {
      await application.dispose();
    } finally {
      try {
        await taffy.close();
        await library.dispose();
      } finally {
        FoundationPlatform.configure(originalPlatform);
      }
    }
  };
  const dispatch = async (channel, codec, method, args = null) => {
    const result = await port.emit(channel, codec.encodeMethodCall(new MethodCall(method, args)));
    return result === null ? null : codec.decodeEnvelope(result);
  };
  const sendPointer = (kind, x, y, contact, device) =>
    view.dispatchPointer({
      kind,
      device,
      pointer: contact,
      buttons: kind === 'up' || kind === 'cancel' ? 0 : 1,
      x,
      y,
      timestamp: time,
      viewportGeneration: metrics.viewportGeneration,
    });

  try {
    view.requestFrame();
    await pump();
    return {
      pump,
      async pumpAndSettle(step = 16, limit = 30) {
        if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid frame limit');
        for (let i = 0; i < limit; i++) {
          const sequence = await pump(step);
          if (!ticks.size) return sequence;
        }
        throw new Error('The widget kept requesting frames');
      },
      findByKey(key) {
        const matches = [];
        root.visitElements((element) => {
          if (sameKey(element.widget.key, key)) matches.push(element);
        });
        return matches;
      },
      findSemantics(query) {
        const matches = [];
        const visit = (node) => {
          if (
            typeof query === 'string'
              ? query === node.semanticsIdentifier || query === node.name
              : query(node)
          )
            matches.push(node);
          for (const child of node.children ?? []) visit(child);
        };
        for (const node of nodes) visit(node);
        return matches;
      },
      pointer(kind, x, y, contact = 1, device = 'touch') {
        sendPointer(kind, x, y, contact, device);
      },
      tap(node, device = 'touch') {
        const { x, y, width, height } = node.bounds;
        if (width <= 0 || height <= 0) throw new Error('The semantics node has no touch area');
        const contact = ++pointer;
        sendPointer('down', x + width / 2, y + height / 2, contact, device);
        sendPointer('up', x + width / 2, y + height / 2, contact, device);
      },
      key(key, options = {}) {
        const event = {
          key,
          shift: false,
          control: false,
          alt: false,
          meta: false,
          repeat: false,
          ...options,
          timestamp: time,
        };
        const handled = view.dispatchKey({ ...event, kind: 'down' });
        view.dispatchKey({ ...event, kind: 'up', repeat: false });
        return handled;
      },
      get handlesBack() {
        return handlesBack;
      },
      popRoute: () => dispatch('flutter/navigation', navigationCodec, 'popRoute'),
      backGesture(method, motion) {
        return dispatch(
          'flutter/backgesture',
          backCodec,
          method,
          motion ? new Map(Object.entries(motion)) : null,
        );
      },
      dispose,
    };
  } catch (error) {
    try {
      await dispose();
    } catch (failure) {
      throw new AggregateError([error, failure], 'Mount and disposal failed');
    }
    throw error;
  }
}
