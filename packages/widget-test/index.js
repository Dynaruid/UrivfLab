// SPDX-License-Identifier: BSD-3-Clause
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { sameKey } from '@urivf/core/foundation/key';
import { FoundationPlatform } from '@urivf/core/foundation/platform';
import { widgetApplication } from '@urivf/core/framework/widgets/root';
import { ImageService } from '@urivf/core/hosting/images';
import { FramePictureService } from '@urivf/core/hosting/pictures';
import { webBentoSession } from '@urivf/core/hosting/bento-web';
import { MethodCall } from '@urivf/core/services/message-codec';
import { JSONMethodCodec, StandardMethodCodec } from '@urivf/core/services/message-codecs';
import { bootstrapApplication } from '@urivf/sdk/runtime/bootstrap';
import { installOsServices } from '@urivf/sdk/runtime/os-services';
import { PluginPlatformMessagePort } from '@urivf/sdk/runtime/plugin-port';

const empty = () => {};
const unavailable = (what) => async () => {
  throw new Error('Widget tests have no ' + what);
};
// A widget may read the platform before mountWidget configures it, for example in the
// constructor of a MaterialApp built outside the call.
const defaultPlatform = Object.freeze({ kind: 'web', operatingSystem: 'unknown' });
if (FoundationPlatform.hostEnvironment.operatingSystem === 'unknown')
  FoundationPlatform.configure(defaultPlatform);
const noDisplay = () => {
  throw new Error('Widget tests have no display canvas');
};
let wasm,
  renderer,
  nextView = 0;

const installed = (specifier) => {
  try {
    import.meta.resolve(specifier);
    return true;
  } catch {
    return false;
  }
};

/**
 * The text and path services of the renderer the app installs, without a display. An app that
 * lists a Ganesh profile, or none, has CanvasKit; one that lists only palettev or Graphite
 * profiles has the module of that renderer, which answers the same way. Its text is laid out
 * with Parley or SkParagraph.
 */
function openRenderer() {
  if (renderer) return renderer;
  const engine = Object.keys(engines).find((name) => installed(`@urivf/${name}/loader`));
  if (installed('@urivf/skia-web/library')) renderer = openSkia();
  else if (engine) renderer = openEngine(engine);
  else
    throw new Error(
      'Widget tests need the renderer of the app: @urivf/skia-web, @urivf/palettev-web or @urivf/graphite-web',
    );
  return renderer;
}

async function openSkia() {
  const { WebSkiaLibrary } = await import('@urivf/skia-web/library');
  // CanvasKit is a dependency of the Ganesh package, not of this one.
  const load = createRequire(import.meta.resolve('@urivf/skia-web/library'));
  const ck = await load('canvaskit-wasm')();
  return (owner) => {
    const library = new WebSkiaLibrary(ck, noDisplay, owner);
    return {
      bind: (resources) => library.bind(resources),
      registerFont: (family, bytes) => library.registerFont(family, bytes),
      text: library,
      paths: library,
      images: {
        createRgbaFrame: (bytes, width, height) => library.createRgbaFrame(bytes, width, height),
        instantiateCodec: (bytes, options) => library.instantiateBrowserImageCodec(bytes, options),
      },
      dispose: () => library.dispose(),
    };
  };
}

/**
 * The renderers that ship as a Wasm module: how each starts the files beside the manifest at
 * `at`, read from the installed package, and opens its services.
 */
const engines = {
  'palettev-web': async () => {
    const [{ bindPalettevModule }, { palettevBackend }] = await Promise.all([
      import('@urivf/palettev-web/loader'),
      import('@urivf/sdk/testing/palettev-backend'),
    ]);
    return {
      start: async (manifest, at) => {
        const glue = await import(new URL('palettev-web.mjs', at).href);
        await glue.default({ module_or_path: await readFile(new URL('palettev-web.wasm', at)) });
        return bindPalettevModule(glue, manifest, 'widget-test');
      },
      open: (options) => palettevBackend('webgpu', async () => noDisplay(), options),
    };
  },
  'graphite-web': async () => {
    const [{ startGraphite }, { graphiteBackend }] = await Promise.all([
      import('@urivf/graphite-web/loader'),
      import('@urivf/sdk/testing/graphite-backend'),
    ]);
    return {
      start: async (manifest, at) => {
        const files = new Map(
          await Promise.all(
            manifest.files.map(async (file) => [
              file.id,
              new Uint8Array(await readFile(new URL(file.path, at))),
            ]),
          ),
        );
        return startGraphite(
          {
            root: new URL('.', at),
            manifest,
            identity: 'widget-test',
            bytes: (id) => files.get(id),
          },
          // Node imports no script from memory, so each is imported where it is installed.
          (id) => import(new URL(id, at).href),
        );
      },
      open: (options) => graphiteBackend(async () => noDisplay(), options),
    };
  },
};

async function openEngine(name) {
  const { start, open } = await engines[name]();
  const manifestUrl = new URL(import.meta.resolve(`@urivf/${name}/runtime/manifest.json`));
  const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
  const runtime = await start(manifest, manifestUrl);
  return (owner) => {
    const backend = open({ runtime, browserDecoders: false })({ owner, createCanvas: noDisplay });
    return {
      bind: (resources) => backend.bind(resources),
      registerFont: (family, bytes) => backend.fonts.registerFont(family, bytes),
      text: backend.text,
      paths: backend.paths,
      images: backend.images,
      dispose: () => backend.dispose(),
    };
  };
}

export async function mountWidget(widget, options = {}) {
  const module = await (wasm ??= readFile(
    new URL(import.meta.resolve('@urivf/core/hosting/bento.wasm')),
  ).then(WebAssembly.compile));
  const owner = { id: `widget-test-${++nextView}`, generation: 1 };
  const library = (await openRenderer())(owner);
  const bento = options.openLayout?.() ?? webBentoSession(module);
  const originalPlatform = FoundationPlatform.hostEnvironment;
  const target = options.platform ?? defaultPlatform;
  let metrics = {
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
  let notify,
    time = 0,
    pointer = 0,
    nodes = [],
    font,
    handlesBack = false,
    clipboard = '',
    submitted = 0;
  const ticks = new Set();
  const errors = [];
  const port = new PluginPlatformMessagePort({ androidBack: target.operatingSystem === 'android' });
  const navigationCodec = new JSONMethodCodec();
  const backCodec = new StandardMethodCodec();
  installOsServices(port, {
    readEnvironment: () => ({
      locales: options.locales ?? ['en-US'],
      localeSource: 'runtime',
      brightness: 'light',
      lifecycle: 'resumed',
      textScale: 1,
      capabilities: {
        clipboardRead: 'available',
        clipboardWrite: 'available',
        navigation: 'available',
      },
    }),
    observe: () => ({ dispose: empty }),
    setFrameworkHandlesBack(enabled) {
      handlesBack = enabled;
    },
    pop: () => options.onUnhandledBack?.(),
    playSystemSound: empty,
    vibrateHapticFeedback: empty,
    systemChrome: empty,
    readText: async () => clipboard,
    async writeText(text) {
      clipboard = text;
    },
    hasStrings: async () => clipboard !== '',
  });

  const definition = widgetApplication({
    id: owner.id,
    createRoot: () => (typeof widget === 'function' ? widget() : widget),
  });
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
    bento,
    assets: { resolve: async () => [], dispose: empty },
    surface: {
      owner,
      readMetrics: () => metrics,
      attach(_view, callback) {
        notify = callback;
        return { dispose: empty };
      },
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
    text: { create: () => library.text },
    paths: library.paths,
    // Scenes are divided into pictures as in the browser. Nothing is drawn.
    pictures: {
      create: (resources) =>
        new FramePictureService(resources, { compile: () => ({ bytes: 0, retire: empty }) }, owner),
    },
    images: {
      create: (resources, clock, time) =>
        new ImageService(
          resources,
          {
            createRgbaFrame: library.images.createRgbaFrame,
            instantiateCodec: library.images.instantiateCodec,
            loadAsset: options.loadAsset
              ? async (key) => options.loadAsset(key)
              : unavailable('image assets'),
            loadNetwork: unavailable('network'),
          },
          clock,
          time,
        ),
    },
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
    onError: (error) => errors.push(error),
    reportError: options.reportError ?? (({ exception }) => errors.push(exception)),
  }).catch(async (error) => {
    await Promise.allSettled([
      Promise.resolve().then(() => bento.close()),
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
        await bento.close();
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
      view,
      pump,
      setEnvironment(environment) {
        metrics = { ...metrics, environment, viewportGeneration: metrics.viewportGeneration + 1 };
        notify({ kind: 'metrics', metrics });
      },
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
      get clipboard() {
        return clipboard;
      },
      set clipboard(text) {
        clipboard = text;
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
