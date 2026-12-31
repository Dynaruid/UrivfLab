// SPDX-License-Identifier: BSD-3-Clause
// Page half of render-backends.browser.mjs: opens views through the SDK's own app start, as a
// build that supplies one renderer alone would. The driver calls the functions on `window`.
import { Canvas } from '@urivf/core/ui/canvas';
import { Offset } from '@urivf/core/ui/offset';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { PictureRecorder } from '@urivf/core/ui/picture-recorder';
import { Rect } from '@urivf/core/ui/rect';
import { openApplication } from '/Urivf/sdk/dist/frontend/dom/application.js';

const query = new URL(location.href).searchParams;
const build = query.get('build');
const palettev = {
  renderProfiles: ['palettev-webgpu', 'palettev-webgl2'],
  palettevRoot: new URL('/Urivf/engine/palettev-web/dist/runtime/', location.href),
};
const ganesh = {
  renderProfiles: ['ganesh-webgl2'],
  canvasKitRoot: new URL('/canvaskit/', location.href),
};
const graphite = {
  renderProfiles: ['graphite-webgpu'],
  graphiteRoot: new URL('/Urivf/engine/graphite-web/runtime/', location.href),
};
/** What the build supplies: the runtime of one renderer alone, or of every one. */
const supply = {
  palettev,
  ganesh,
  graphite,
  every: {
    ...ganesh,
    ...palettev,
    ...graphite,
    renderProfiles: [ganesh, palettev, graphite].flatMap(({ renderProfiles }) => renderProfiles),
  },
}[build];
/**
 * The fonts of a build that shows text: fixed files, Latin first and Korean after it, each
 * with the digest a build writes into its manifest.
 */
const fonts = [];
if (build !== 'ganesh')
  for (const [id, fontFamily, path] of [
    ['roboto', 'Roboto', 'sample/urivf-testbed-app-3/assets/fonts/Roboto-regular.ttf'],
    ['korean', 'Noto Sans KR', 'Urivf/sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf'],
  ]) {
    const bytes = await (await fetch('/' + path)).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    fonts.push({ id, kind: 'font', path, fontFamily, sha256 });
  }

const colors = { ground: 0xff102040, first: 0xffff0000, last: 0xff00ff00 };
const views = new Map();

/** Shapes, and what `useResources` and `useText` add to them. */
function definition(view) {
  return {
    id: 'render-backends-' + view.name,
    accessibilityEnabled: false,
    startup(context) {
      view.services = context;
    },
    createScene: () => (context) => {
      const { logicalWidth: width, logicalHeight: height } = context.token.metrics;
      const canvas = new Canvas();
      canvas.drawRect(Rect.fromLTWH(0, 0, width, height), new Paint({ color: colors.ground }));
      canvas.drawRect(Rect.fromLTWH(10, 10, 40, 40), new Paint({ color: colors.first }));
      canvas.drawRect(
        Rect.fromLTWH(width - 50, height - 50, 40, 40),
        new Paint({ color: colors.last }),
      );
      view.extras?.(canvas);
      view.words?.(canvas);
      view.scenes++;
      return canvas.commands;
    },
  };
}

const described = (error) => ({
  name: error?.name,
  stage: error?.stage,
  service: error?.service,
  profile: error?.profile,
  message: String(error?.message ?? error),
  // What an AggregateError gathers, such as the assets that did not resolve.
  ...(error?.errors ? { causes: error.errors.map(String) } : {}),
});

window.openView = async (name, width, height, profile, renderMode) => {
  const frame = document.createElement('div');
  frame.style.cssText = `position:relative;width:${width}px;height:${height}px`;
  const viewport = document.createElement('div');
  viewport.style.cssText = 'width:100%;height:100%;position:relative;overflow:clip';
  let canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block';
  const input = document.createElement('input');
  const button = document.createElement('button');
  input.style.cssText = button.style.cssText = 'position:absolute;display:none';
  viewport.append(canvas);
  frame.append(viewport, input, button);
  document.body.append(frame);
  const view = { name, frame, scenes: 0, errors: [] };
  try {
    view.application = await openApplication(definition(view), {
      ...supply,
      ...(profile ? { profile } : {}),
      ...(renderMode ? { renderMode } : {}),
      canvas,
      canvasViewport: viewport,
      localeBoundary: frame,
      input,
      button,
      manifest: fonts,
      assetsRoot: new URL('/', location.href),
      replaceCanvas(previous) {
        const next = previous.cloneNode(false);
        previous.replaceWith(next);
        return (canvas = next);
      },
      onError: (error) => view.errors.push(described(error)),
    });
  } catch (error) {
    frame.remove();
    return { error: described(error) };
  }
  views.set(name, view);
  view.application.view.requestFrame();
  return {};
};

window.viewState = (name) => {
  const view = views.get(name);
  const { x, y, width, height } = view.frame.getBoundingClientRect();
  return {
    bounds: { x, y, width, height },
    scenes: view.scenes,
    errors: view.errors,
    rendering: view.application.rendering,
    canvas: { ...view.frame.querySelector('canvas').dataset },
  };
};

window.resizeView = (name, width, height) => {
  Object.assign(views.get(name).frame.style, { width: width + 'px', height: height + 'px' });
};

/** Asks the services of a view for what the shapes never needed. */
window.requestServices = (name) => {
  const { services } = views.get(name);
  const attempt = (call) => {
    try {
      call();
      return { ok: true };
    } catch (error) {
      return described(error);
    }
  };
  const path = new Path();
  path.addRect(Rect.fromLTWH(0, 0, 10, 10));
  return {
    text: attempt(() =>
      services.text.layout({
        text: 'text',
        width: 100,
        font: services.assets.get('roboto') ?? { id: 'font', generation: 1 },
        fontSize: 14,
        locale: 'en',
        direction: 'ltr',
        scale: 1,
      }),
    ),
    image: attempt(() => services.images.createRgbaImage(new Uint8Array(4), 1, 1).dispose?.()),
    path: attempt(() => services.paths.contains(path.snapshot(), { x: 5, y: 5 })),
  };
};

/**
 * Uses a view's images, captures and path queries through the app's own API, with no font:
 * an image decoded from a file, a picture captured both ways and disposed at once, bytes read
 * back from the captures, and a path hit test. The view then draws the image and the capture.
 */
window.useResources = async (name) => {
  const view = views.get(name);
  const { images, rasterizer, paths } = view.services;
  const bytes = new Uint8Array(await (await fetch('/Urivf/tests/images/quad.png')).arrayBuffer());
  const codec = await images.instantiateImageCodec(bytes);
  const { image } = await codec.getNextFrame();
  codec.dispose();

  const recorder = new PictureRecorder();
  const recording = new Canvas(recorder);
  recording.drawRect(Rect.fromLTWH(0, 0, 20, 20), new Paint({ color: 0xff0000ff }));
  recording.drawRect(Rect.fromLTWH(20, 0, 20, 20), new Paint({ color: 0x80ffffff }));
  recording.drawImageRect(
    image,
    Rect.fromLTWH(0, 0, 8, 6),
    Rect.fromLTWH(0, 20, 40, 30),
    new Paint(),
  );
  const picture = recorder.endRecording();
  const capture = picture.toImageSync(40, 50, rasterizer);
  const later = await picture.toImage(40, 50, rasterizer);
  // The captures keep the recording: the picture may go before anything is drawn.
  picture.dispose();

  const at = (pixels, width, x, y) =>
    Array.from(pixels.subarray((y * width + x) * 4).subarray(0, 4));
  const decoded = await image.toByteData();
  const raw = await capture.toByteData();
  const png = await later.toByteData({ format: 'png' });
  const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }));
  const path = new Path();
  path.addOval(Rect.fromLTWH(0, 0, 20, 20));
  const snapshot = path.snapshot();

  view.extras = (canvas) => {
    canvas.drawImage(capture, new Offset(70, 10), new Paint());
    canvas.drawImageRect(
      image,
      Rect.fromLTWH(0, 0, 8, 6),
      Rect.fromLTWH(120, 10, 40, 30),
      new Paint(),
    );
  };
  view.dispose = () => {
    for (const each of [image, capture, later]) each.dispose();
  };
  view.application.view.requestFrame();
  return {
    image: [image.width, image.height, at(decoded, 8, 6, 4)],
    capture: [capture.width, capture.height, raw.length],
    pixels: [at(raw, 40, 5, 5), at(raw, 40, 30, 5), at(raw, 40, 5, 25), at(raw, 40, 35, 45)],
    png: [bitmap.width, bitmap.height, Array.from(png.subarray(1, 4))],
    path: [paths.contains(snapshot, { x: 10, y: 10 }), paths.contains(snapshot, { x: 1, y: 1 })],
  };
};

/**
 * Lays out Korean and English with the fonts of the build and draws the paragraph in the
 * view from then on. Reports the layout and what its queries answer.
 */
window.useText = (name, width) => {
  const view = views.get(name);
  const { text, assets } = view.services;
  const content = '한글과 English text';
  const layout = text.layout({
    text: content,
    width,
    font: assets.get('roboto'),
    fontSize: 20,
    color: 0xffffffff,
    locale: 'ko',
    direction: 'ltr',
    scale: 1,
  });
  view.words = (canvas) => canvas.paragraph(layout.resource, 10, 70);
  view.application.view.requestFrame();
  // A point in each grapheme leads back to the offset the grapheme starts at.
  const returned = [];
  for (let offset = 0; offset < content.length; offset++) {
    const { bounds } = text.glyphAt(layout, offset);
    const hit = text.hit(layout, bounds.x + bounds.width * 0.25, bounds.y + bounds.height / 2);
    if (hit.position !== offset) returned.push([offset, hit.position]);
  }
  return {
    origin: [10, 70],
    lines: layout.lines.map(({ bounds, start, end }) => ({ bounds, start, end })),
    unresolved: layout.unresolvedGlyphs,
    selection: text.range(layout, 0, 3).map(({ x, y, width, height }) => ({ x, y, width, height })),
    returned,
  };
};

/** Closes the views named, or every view. */
window.closeViews = async (names = [...views.keys()]) => {
  for (const name of names) {
    const view = views.get(name);
    view.dispose?.();
    await view.application.dispose();
    view.frame.remove();
    views.delete(name);
  }
};

/**
 * Closes the views right after the page is hidden with a frame just submitted. A hidden page
 * calls no animation frame, so whatever still waits for the GPU has to end without one.
 */
window.hideAndClose = async () => {
  const { requestAnimationFrame } = window;
  for (const view of views.values()) view.application.view.requestFrame();
  const scenes = () => Array.from(views.values(), (view) => view.scenes);
  const before = scenes();
  while (scenes().some((count, index) => count === before[index]))
    await new Promise((resolve) => requestAnimationFrame(resolve));
  window.requestAnimationFrame = () => 0;
  const hide = (state) => {
    Object.defineProperties(document, {
      visibilityState: { configurable: true, get: () => state },
      hidden: { configurable: true, get: () => state === 'hidden' },
    });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  hide('hidden');
  await window.closeViews();
  return () => {
    window.requestAnimationFrame = requestAnimationFrame;
    hide('visible');
  };
};

window.pageReady = true;
