// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';

const editorType = '[data-urivf-platform-view="testbed.composited-editor"]';
const frameType = '[data-urivf-platform-view="testbed.composited-frame"]';
const foreground = 'canvas[data-urivf-platform-foreground]';
const backdrop = '[data-urivf-platform-effect]';
const labelContaining = (page, text) =>
  page.locator('[aria-label*=' + JSON.stringify(text) + ']').first();

function enableWorkerContextProbe() {
  const contexts = new Set();
  const getContext = OffscreenCanvas.prototype.getContext;
  OffscreenCanvas.prototype.getContext = function (type, ...options) {
    const context = getContext.call(this, type, ...options);
    if (type === 'webgl2' && context) contexts.add(context);
    return context;
  };
  self.addEventListener(
    'message',
    (event) => {
      if (event.data?.testbedLoseWorkerContext !== true) return;
      event.stopImmediatePropagation();
      const drawing = [...contexts].find((gl) => gl.drawingBufferWidth > 64 && !gl.isContextLost());
      drawing?.getExtension('WEBGL_lose_context')?.loseContext();
    },
    true,
  );
}

export const workerContextProbeScript = '(' + enableWorkerContextProbe.toString() + ')();\n';

export function trackTestbedWorkers() {
  const WorkerConstructor = window.Worker;
  window.testbedRenderWorkers = [];
  window.Worker = class extends WorkerConstructor {
    constructor(url, options) {
      super(url, options);
      if (String(url).includes('urivf-render-worker')) window.testbedRenderWorkers.push(this);
    }
  };
}

export async function recoverWorkerContext(page, mode) {
  const selector = 'canvas[data-urivf-frame-ready="true"][data-urivf-render-path="' + mode + '"]';
  const workers = await page
    .locator(selector)
    .first()
    .evaluate((canvas) => {
      window.testbedLostCanvas = canvas;
      window.testbedRenderWorkers.at(-1).postMessage({ testbedLoseWorkerContext: true });
      return window.testbedRenderWorkers.length;
    });
  await page.waitForFunction(
    ({ selector, workers }) =>
      !window.testbedLostCanvas.isConnected &&
      window.testbedRenderWorkers.length > workers &&
      document.querySelector(selector),
    { selector, workers },
    { timeout: 15_000 },
  );
}

export async function recoverDirectContext(page) {
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-urivf-render-path="direct"]');
    const extension = canvas?.getContext('webgl2')?.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('Missing WebGL context loss extension');
    window.urivfWorkContextRestored = false;
    canvas.addEventListener(
      'webglcontextrestored',
      () => {
        window.urivfWorkContextRestored = true;
      },
      { once: true },
    );
    canvas.addEventListener(
      'webglcontextlost',
      () => {
        setTimeout(() => extension.restoreContext(), 100);
      },
      { once: true },
    );
    extension.loseContext();
  });
  await page.waitForFunction(() => window.urivfWorkContextRestored);
}

export async function clickCanvasControl(page, locator) {
  await locator.waitFor({ state: 'visible' });
  const box = await locator.boundingBox();
  assert(box && box.width > 0 && box.height > 0, 'Missing Urivf hit bounds');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  return box;
}

export async function pixel(page, x, y) {
  const png = await page.screenshot({ scale: 'css' });
  return page.evaluate(
    async ({ image, x, y }) => {
      const bytes = Uint8Array.from(atob(image), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      try {
        const canvas = new OffscreenCanvas(1, 1);
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, -Math.floor(x), -Math.floor(y));
        return [...context.getImageData(0, 0, 1, 1).data];
      } finally {
        bitmap.close();
      }
    },
    { image: png.toString('base64'), x, y },
  );
}

async function checkLiveBackdrop(page, iframe, frame, addFrame) {
  const frameBox = await iframe.boundingBox();
  const buttonBox = await addFrame.boundingBox();
  assert(frameBox && buttonBox);
  const setBackground = (background) =>
    frame.locator('html').evaluate(async (element, value) => {
      element.style.background = value;
      element.ownerDocument.body.style.background = value ? 'transparent' : '';
      await new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
    }, background);
  await setBackground('repeating-linear-gradient(90deg, black 0 8px, white 8px 16px)');
  const x = frameBox.x + frameBox.width - 108;
  const y = frameBox.y + 85;
  const contrast = async () =>
    Math.abs((await pixel(page, x, y))[0] - (await pixel(page, x + 8, y))[0]);
  const sharp = () => pixel(page, buttonBox.x + 7, buttonBox.y + 7);
  const before = await contrast();
  const child = await sharp();
  assert(before > 90, 'Missing stripe contrast in the embedded document');
  await clickCanvasControl(page, page.getByRole('button', { name: 'Enable backdrop' }));
  const effect = page.locator(backdrop).filter({ visible: true });
  await effect.last().waitFor({ state: 'visible' });
  await page.waitForFunction(
    ({ selector, x, y }) =>
      [...document.querySelectorAll(selector)].some((element) => {
        const rect = element.getBoundingClientRect();
        return rect.left < x && rect.right > x && rect.top < y && rect.bottom > y;
      }),
    { selector: backdrop, x, y },
  );
  assert((await contrast()) < before / 3, 'Backdrop blur did not sample the iframe');
  assert.deepEqual(await sharp(), child, 'The foreground button changed under the blur');
  await setBackground('red');
  const red = await pixel(page, x, y);
  await setBackground('lime');
  const green = await pixel(page, x, y);
  assert(red[0] > red[1] + 55 && green[1] > green[0] + 55, 'Live iframe pixels did not update');
  await setBackground('');
  await clickCanvasControl(page, page.getByRole('button', { name: 'Disable backdrop' }));
  await page.locator(backdrop).first().waitFor({ state: 'detached' });
}

export async function openPlatformGallery(page) {
  await page.locator('canvas[data-urivf-frame-ready="true"]').first().waitFor({ state: 'visible' });
  await clickCanvasControl(page, await navigationTab(page, /^Platform views\b/, 4));
  await page.getByRole('button', { name: 'Next overlap case', exact: true }).waitFor();
}

export async function checkPlatformGalleryBlur(page, sample = (x, y) => pixel(page, x, y)) {
  await labelContaining(page, 'Interleaved layers').waitFor();
  const overlay = page.locator('[data-semantics-identifier="platform-gallery-effect"]');
  await overlay.waitFor();
  const bounds = await overlay.boundingBox();
  assert(bounds);
  const x = bounds.x + 20;
  const inside = bounds.y + 90;
  const outside = bounds.y + 130;
  const contrast = async (y) => {
    const a = await sample(x, y);
    const b = await sample(x + 20, y);
    return Math.max(...a.slice(0, 3).map((channel, index) => Math.abs(channel - b[index])));
  };
  const disable = page.getByRole('button', { name: 'Disable backdrop blur', exact: true });
  const enable = page.getByRole('button', { name: 'Enable backdrop blur', exact: true });
  const blurred = await contrast(inside);
  const outsideContrast = await contrast(outside);
  await clickCanvasControl(page, disable);
  await enable.waitFor();
  const sharp = await contrast(inside);
  const observed = JSON.stringify({ blurred, sharp, outsideContrast });
  assert(sharp > 65 && blurred < sharp / 3, 'The shipped checkerboard did not blur ' + observed);
  assert(outsideContrast > 80, 'The checkerboard outside the overlay was blurred ' + observed);
  await clickCanvasControl(page, enable);
  await disable.waitFor();
  assert((await contrast(inside)) < sharp / 3, 'Re-enabling blur did not soften the checkerboard');
  return { blurred, sharp, outsideContrast };
}

async function openEditorAndIframeDemo(page) {
  if (await page.locator(foreground).count()) {
    await clickCanvasControl(page, page.getByRole('tablist').first().getByRole('tab').first());
    await page.locator(foreground).first().waitFor({ state: 'detached' });
  }
  await openPlatformGallery(page);
  await clickCanvasControl(page, page.getByRole('button', { name: 'Open editor and iframe demo' }));
}

export async function openHostServices(page) {
  if (await page.locator('[data-semantics-identifier="testbed-host-result"]').isVisible()) return;
  const button = page.getByRole('button', { name: 'Open Host services', exact: true });
  if (!(await button.isVisible()))
    await clickCanvasControl(page, await navigationTab(page, /^Platform views\b/, 4));
  await clickCanvasControl(page, button);
}

async function navigationTab(page, name, index) {
  const labelled = page.getByRole('tab', { name }).first();
  if (await labelled.isVisible()) return labelled;
  for (const list of await page.getByRole('tablist').all()) {
    const tabs = list.getByRole('tab');
    if ((await tabs.count()) === 7) return tabs.nth(index);
  }
  // On compact layouts the bottom bar only publishes destinations inside its viewport.
  const navigation = page.getByRole('tablist').last();
  await navigation.waitFor();
  for (let attempt = 0; attempt < 5 && !(await labelled.isVisible()); attempt++) {
    const bounds = await navigation.boundingBox();
    assert(bounds, 'Missing Testbed navigation bounds');
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.wheel(index < 3 ? -250 : 250, 0);
    await page.waitForTimeout(150);
  }
  return labelled;
}

async function checkPlatformViewRevisits(page) {
  const canvases = await page.locator(foreground).elementHandles();
  assert(canvases.length > 0);
  const editor = page.locator(editorType + ' textarea');
  const add = page.getByRole('button', { name: 'Add above editor' });
  const leave = async () => {
    await clickCanvasControl(page, await navigationTab(page, /^Components\b/, 0));
    await editor.waitFor({ state: 'detached' });
    for (const canvas of canvases)
      await page.waitForFunction(
        (element) => !element.isConnected && element.width === 1 && element.height === 1,
        canvas,
      );
  };

  try {
    for (let visit = 0; visit < 3; visit++) {
      await leave();
      await openEditorAndIframeDemo(page);
      await editor.waitFor({ state: 'visible' });
      for (const canvas of canvases)
        await page.waitForFunction(
          (element) => element.isConnected && element.width > 1 && element.height > 1,
          canvas,
        );
      assert.equal(await page.locator(foreground).count(), canvases.length);
      await clickCanvasControl(page, add);
      await labelContaining(page, 'Urivf clicks: 1').waitFor();
    }
    await leave();
    const lost = canvases[0];
    await lost.evaluate(async (canvas) => {
      const extension = canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context');
      if (!extension) throw new Error('Parked WebGL context loss extension is unavailable');
      const event = new Promise((resolve) =>
        canvas.addEventListener('webglcontextlost', resolve, { once: true }),
      );
      extension.loseContext();
      await event;
    });
    await openEditorAndIframeDemo(page);
    await editor.waitFor({ state: 'visible' });
    await clickCanvasControl(page, add);
    await labelContaining(page, 'Urivf clicks: 1').waitFor();
    assert.equal(await lost.evaluate((canvas) => canvas.isConnected), false);
  } finally {
    for (const canvas of canvases) await canvas.dispose();
  }
}

async function checkGalleryOverlap(page) {
  await openPlatformGallery(page);
  const button = page.locator('[data-urivf-platform-view="testbed.composited-button"] button');
  const editor = page.locator(editorType + ' textarea');
  const action = (name) =>
    clickCanvasControl(page, page.getByRole('button', { name, exact: true }));
  const next = () => action('Next overlap case');
  await labelContaining(page, 'Interleaved layers').waitFor();
  await editor.waitFor();
  await checkPlatformGalleryBlur(page);
  const id = await page.locator(editorType).getAttribute('id');
  const original = await editor.boundingBox();
  assert(original);
  await button.waitFor();
  const buttonBounds = await button.boundingBox();
  assert(buttonBounds);
  await page.mouse.click(buttonBounds.x + 24, buttonBounds.y + 24);
  await labelContaining(page, 'Host clicks: 1').waitFor();
  await page.mouse.click(original.x + 66, original.y + 41);
  await labelContaining(page, 'Foreground taps: 1').waitFor();
  await next();
  await labelContaining(page, 'Translucent cover').waitFor();
  await next();
  await labelContaining(page, 'Pointer pass-through').waitFor();
  const point = { x: original.x + 66, y: original.y + 41 };
  await page.waitForFunction(
    ({ x, y, selector }) => document.elementFromPoint(x, y)?.matches(selector),
    { ...point, selector: editorType + ' textarea' },
  );
  await page.mouse.click(point.x, point.y);
  assert(await editor.evaluate((element) => element === document.activeElement));
  await page.keyboard.insertText('갤러리');
  const draft = await editor.inputValue();
  assert.match(draft, /갤러리/);
  await next();
  await labelContaining(page, 'Reverse order').waitFor();
  await next();
  await labelContaining(page, 'Move editor').waitFor();
  await page.waitForFunction(
    ({ selector, x }) => document.querySelector(selector)?.getBoundingClientRect().x > x + 20,
    { selector: editorType, x: original.x },
  );
  assert.equal(await page.locator(editorType).getAttribute('id'), id);
  assert.equal(await editor.inputValue(), draft);
  await action('Open modal');
  await page.waitForFunction((selector) => document.querySelector(selector)?.inert, editorType);
  await action('Close modal');
  await page.waitForFunction(
    (selector) => document.querySelector(selector)?.inert === false,
    editorType,
  );
  await action('Dispose controls');
  await editor.waitFor({ state: 'detached' });
  await action('Create controls');
  await editor.waitFor();
  assert.notEqual(await page.locator(editorType).getAttribute('id'), id);
  assert.doesNotMatch(await editor.inputValue(), /갤러리/);
  await clickCanvasControl(page, await navigationTab(page, /^Components\b/, 0));
  await editor.waitFor({ state: 'detached' });
}

async function checkGalleryBlur(page, frame) {
  await clickCanvasControl(page, page.getByRole('button', { name: 'Blur settings', exact: true }));
  const effect = page.locator(backdrop);
  await effect.waitFor({ state: 'visible' });
  const panel = await effect.boundingBox();
  const slider = await page.getByRole('slider').first().boundingBox();
  assert(panel && slider);
  const y = panel.y + panel.height - 18;
  const inside = panel.x + panel.width - 48;
  const outside = panel.x - 32;
  const contrast = async (x) =>
    Math.abs((await pixel(page, x, y))[0] - (await pixel(page, x + 8, y))[0]);
  const root = frame.locator('html');
  await root.evaluate((element) => {
    const style = element.ownerDocument.createElement('style');
    style.id = 'testbed-blur-stripes';
    style.textContent = `html { background: repeating-linear-gradient(90deg, black 0 8px, white 8px 16px); }
      body { visibility: hidden; }`;
    element.append(style);
  });
  try {
    const softened = await contrast(inside);
    const outsideBefore = await contrast(outside);
    await page.mouse.click(slider.x + 2, slider.y + slider.height / 2);
    await effect.waitFor({ state: 'detached' });
    const sharp = await contrast(inside);
    assert(sharp > 90 && softened < sharp / 3, 'The floating panel did not blur the document');
    assert(outsideBefore > 160, 'The document outside the panel lost its stripe contrast');
    await page.mouse.click(slider.x + slider.width - 2, slider.y + slider.height / 2);
    await effect.waitFor({ state: 'visible' });
    assert((await contrast(inside)) < sharp / 3, 'Increasing the slider did not restore blur');
  } finally {
    await root.locator('#testbed-blur-stripes').evaluate((element) => element.remove());
  }
}

export async function checkGalleryWebView(page, { nativeVisible, external, checkBlur } = {}) {
  await clickCanvasControl(page, await navigationTab(page, /^WebView\b/, 5));
  const action = (name) =>
    clickCanvasControl(page, page.getByRole('button', { name, exact: true }));
  const status = page.locator('[data-semantics-identifier="gallery-webview-status"]');
  const selector = 'iframe[title="Local WebView sample"]';
  const iframe = page.locator(selector);
  const frame = page.frameLocator(selector);
  const counter = frame.getByRole('button', { name: /Count:/ });
  const drag = page.locator('[data-semantics-identifier="webview-panel-drag-handle"]');
  await frame.getByRole('heading', { name: 'Interactive local HTML' }).waitFor();
  await drag.waitFor();
  const start = await drag.boundingBox();
  const documentBounds = await iframe.boundingBox();
  assert(start && documentBounds);
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(
    Math.min(x + 385, documentBounds.x + documentBounds.width - 4),
    documentBounds.y + documentBounds.height - 4,
    { steps: 14 },
  );
  await page.mouse.up();
  await page.waitForFunction(
    (original) =>
      document
        .querySelector('[data-semantics-identifier="webview-panel-drag-handle"]')
        ?.getBoundingClientRect().y >
      original + 50,
    start.y,
  );
  await page.locator(backdrop).first().waitFor({ state: 'visible' });
  await counter.click();
  assert.equal(await counter.innerText(), 'Count: 1');
  if (checkBlur) await checkGalleryBlur(page, frame);
  else await action('Blur settings');
  await clickCanvasControl(page, page.getByRole('button', { name: /^Tint color:/ }));
  await labelContaining(page, 'Follow theme: OFF').waitFor();
  await action('Close blur settings');
  await action('Hide panel');
  await drag.waitFor({ state: 'detached' });
  assert.equal(await counter.innerText(), 'Count: 1');
  await action('Show panel');
  await drag.waitFor();
  await action('Read title with JS');
  await labelContaining(page, 'JavaScript result: Urivf WebView sample').waitFor();

  if (external) {
    await clickCanvasControl(page, page.getByRole('textbox', { name: 'Address' }));
    await page.keyboard.insertText(external);
    await action('Go');
    const externalFrame = page.locator('iframe[title="External WebView page"]');
    await externalFrame.waitFor();
    assert.equal(await externalFrame.getAttribute('src'), external);
    await action('Back');
    await iframe.waitFor();
    await action('Forward');
    await externalFrame.waitFor();
    await action('Local sample');
    await counter.waitFor();
  }
  if (nativeVisible) {
    await action('Use WebView2');
    await status.and(page.locator('[aria-label="loaded help/index.html"]')).waitFor();
    let visible = false;
    for (let attempt = 0; attempt < 4 && !visible; attempt++) {
      visible = nativeVisible();
      if (!visible) await page.waitForTimeout(125);
    }
    assert(
      visible,
      'The native WebView2 control is not visible\n' +
        (await page.locator('main').ariaSnapshot())
          .split('\n')
          .filter((line) =>
            /resource|foreground|opening|unavailable|error|Clip|Platform|WebView/i.test(line),
          )
          .slice(0, 20)
          .join('\n'),
    );
    await page.getByRole('button', { name: 'Tint settings', exact: true }).waitFor();
    assert.equal(await page.locator(backdrop).count(), 0);
    await action('Open bundled details');
    await status.and(page.locator('[aria-label="loaded help/details.html"]')).waitFor();
    await action('Back');
    await status.and(page.locator('[aria-label="loaded help/index.html"]')).waitFor();
    await action('Use HTML WebView');
    await page.locator(backdrop).waitFor({ state: 'visible' });
    await clickCanvasControl(page, await navigationTab(page, /^Components\b/, 0));
  }
}

export async function checkTestbedPlatformViews(
  page,
  {
    denied = false,
    extended = true,
    contextRecovery = false,
    galleryViews = false,
    webViewAddress,
    liveBackdrop = extended,
  } = {},
) {
  if (galleryViews) await checkGalleryOverlap(page);
  await openEditorAndIframeDemo(page);
  const editor = page.locator(editorType + ' textarea');
  const iframe = page.locator(frameType + ' iframe');
  const frame = page.frameLocator(frameType + ' iframe');
  const addEditor = page.getByRole('button', { name: 'Add above editor' });
  const addFrame = page.getByRole('button', { name: 'Add above iframe' });
  const frameButton = frame.getByRole('button', { name: /Frame clicks:/ });
  await editor.waitFor({ state: 'visible' });
  await page.locator(foreground).first().waitFor({ state: 'visible' });
  if (denied) {
    await labelContaining(page, 'HTML document unavailable').waitFor();
    await labelContaining(page, 'The iframe did not send a verified ready message.').waitFor();
    assert.equal(await iframe.count(), 0);
    return;
  }

  await labelContaining(page, 'HTML document ready').waitFor();
  await iframe.waitFor({ state: 'visible' });
  const id = await page.locator(editorType).getAttribute('id');
  const iframeId = await page.locator(frameType).getAttribute('id');
  assert(id && iframeId);
  const editorOwner = page.locator('[aria-owns="' + id + '"]');
  assert.equal(await editorOwner.count(), 1);
  assert.equal(await editorOwner.getAttribute('aria-hidden'), null);
  assert.equal(await editorOwner.getAttribute('tabindex'), null);
  await clickCanvasControl(page, addEditor);
  await labelContaining(page, 'Urivf clicks: 1').waitFor();
  const rect = await editor.boundingBox();
  assert(rect);
  // Click the tinted part of the real textarea, beyond the overlaid button.
  await page.mouse.click(rect.x + rect.width - 105, rect.y + 86);
  assert(await editor.evaluate((element) => element === document.activeElement));
  await page.keyboard.insertText('입력확인');
  const value = await editor.inputValue();
  assert.match(value, /입력확인/);
  await page.keyboard.press('Shift+ArrowLeft');
  const selection = await editor.evaluate((element) => [
    element.selectionStart,
    element.selectionEnd,
  ]);
  assert(selection[1] > selection[0]);
  const tinted = await pixel(page, rect.x + rect.width - 105, rect.y + 86);
  await frameButton.click();
  assert.equal(await frameButton.innerText(), 'Frame clicks: 1');
  await clickCanvasControl(page, addFrame);
  await labelContaining(page, 'Urivf clicks: 2').waitFor();
  assert.equal(await frameButton.innerText(), 'Frame clicks: 1');

  if (liveBackdrop) await checkLiveBackdrop(page, iframe, frame, addFrame);
  if (!extended) return;
  const text = frame.locator('p').first();
  const line = await text.boundingBox();
  assert(line);
  await page.mouse.move(line.x + 4, line.y + line.height / 2);
  await page.mouse.down();
  await page.mouse.move(line.x + 140, line.y + line.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.match(
    await text.evaluate((element) => element.ownerDocument.getSelection().toString()),
    /\w{3}/,
  );
  await clickCanvasControl(page, page.getByRole('button', { name: 'Hide overlay' }));
  await page.getByRole('button', { name: 'Show overlay' }).waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-urivf-platform-input]').length === 0,
  );
  await page.locator(foreground).first().waitFor({ state: 'detached' });
  const base = await pixel(page, rect.x + rect.width - 105, rect.y + 86);
  assert.notDeepEqual(tinted, base, 'The tinted card did not change the composited pixels');
  assert.deepEqual(base.slice(0, 3), [250, 248, 255]);
  for (let channel = 0; channel < 3; channel++)
    assert(tinted[channel] > 120, 'The tinted card hid the editor background');
  assert.equal(await editor.inputValue(), value);
  await clickCanvasControl(page, page.getByRole('button', { name: 'Show overlay' }));
  await addEditor.waitFor();

  await addEditor.focus();
  await page.keyboard.press('Shift+Tab');
  assert(await editor.evaluate((element) => element === document.activeElement));
  await page.keyboard.press('Tab');
  assert(await addEditor.evaluate((element) => element === document.activeElement));
  await page.keyboard.press('Enter');
  await labelContaining(page, 'Urivf clicks: 3').waitFor();

  const before = await editor.boundingBox();
  await clickCanvasControl(page, page.getByRole('button', { name: 'Reverse views' }));
  await page.waitForFunction(
    ({ selector, oldY }) => document.querySelector(selector)?.getBoundingClientRect().y > oldY + 20,
    { selector: editorType, oldY: before.y },
  );
  assert.equal(await page.locator(editorType).getAttribute('id'), id);
  assert.equal(await page.locator(frameType).getAttribute('id'), iframeId);
  assert.equal(await editor.inputValue(), value);
  assert.deepEqual(
    await editor.evaluate((element) => [element.selectionStart, element.selectionEnd]),
    selection,
  );
  assert.equal(await frameButton.innerText(), 'Frame clicks: 1');

  const reverseEditor = await editor.boundingBox();
  await page.mouse.move(reverseEditor.x - 12, reverseEditor.y + 25);
  await page.mouse.wheel(0, 64);
  await page.waitForFunction(
    ({ selector, oldY }) => document.querySelector(selector)?.getBoundingClientRect().y < oldY - 15,
    { selector: editorType, oldY: reverseEditor.y },
  );
  assert.equal(await page.locator(editorType).getAttribute('id'), id);

  const underneath = await editor.boundingBox();
  await clickCanvasControl(page, page.getByRole('button', { name: 'Open composited views modal' }));
  const closeModal = page
    .getByRole('alertdialog', { name: 'Composited views modal' })
    .getByRole('button', { name: 'Close modal' });
  await closeModal.waitFor();
  await page.waitForFunction(
    (selector) => document.querySelector(selector)?.inert === true,
    editorType,
  );
  await page.mouse.click(underneath.x + 18, underneath.y + 18);
  await page.keyboard.press('Tab');
  assert(!(await editor.evaluate((element) => element === document.activeElement)));
  assert.equal(await editor.inputValue(), value);
  await clickCanvasControl(page, closeModal);
  await page.waitForFunction(
    (selector) => document.querySelector(selector)?.inert === false,
    editorType,
  );
  await labelContaining(page, 'Urivf clicks: 3').waitFor();
  await clickCanvasControl(page, addEditor);
  await labelContaining(page, 'Urivf clicks: 4').waitFor();

  if (contextRecovery) {
    await page
      .locator('canvas[data-urivf-render-path="direct"]')
      .first()
      .evaluate((canvas) => {
        const loss = canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context');
        if (!loss) throw new Error('Direct WebGL context loss extension is unavailable');
        window.restoreTestbedContext = () => loss.restoreContext();
        loss.loseContext();
      });
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.inert === true,
      editorType,
    );
    await page.evaluate(() => {
      window.restoreTestbedContext();
      delete window.restoreTestbedContext;
    });
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.inert === false,
      editorType,
    );
    assert.equal(await page.locator(editorType).getAttribute('id'), id);
    assert.equal(await editor.inputValue(), value);
    await clickCanvasControl(page, addEditor);
    await labelContaining(page, 'Urivf clicks: 5').waitFor();
    await checkPlatformViewRevisits(page);
  }

  await clickCanvasControl(page, await navigationTab(page, /^Components\b/, 0));
  await page.locator(editorType).waitFor({ state: 'detached' });
  await page.locator(foreground).first().waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-urivf-platform-input]').count(), 0);
  if (galleryViews) {
    await checkGalleryWebView(page, { external: webViewAddress, checkBlur: true });
    await clickCanvasControl(page, await navigationTab(page, /^Texture\b/, 6));
    await page.getByLabel('Texture preview').waitFor();
    assert.equal(await page.locator('iframe[title="Local WebView sample"]').count(), 0);
    assert.equal(await page.locator(foreground).count(), 0);
    await clickCanvasControl(page, await navigationTab(page, /^Components\b/, 0));
  }
}
