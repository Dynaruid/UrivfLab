// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';

const editorType = '[data-urivf-platform-view="testbed.composited-editor"]';
const frameType = '[data-urivf-platform-view="testbed.composited-frame"]';
const foreground = 'canvas[data-urivf-platform-foreground]';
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

export async function openPlatformViews(page) {
  await page.locator('canvas[data-urivf-frame-ready="true"]').first().waitFor({ state: 'visible' });
  if (await page.locator(foreground).count()) {
    await clickCanvasControl(page, page.getByRole('tablist').first().getByRole('tab').first());
    await page.locator(foreground).first().waitFor({ state: 'detached' });
  }
  await clickCanvasControl(page, await navigationTab(page, /^Platform views\b/, 4));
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
      await openPlatformViews(page);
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
    await openPlatformViews(page);
    await editor.waitFor({ state: 'visible' });
    await clickCanvasControl(page, add);
    await labelContaining(page, 'Urivf clicks: 1').waitFor();
    assert.equal(await lost.evaluate((canvas) => canvas.isConnected), false);
  } finally {
    for (const canvas of canvases) await canvas.dispose();
  }
}

export async function checkTestbedPlatformViews(
  page,
  { denied = false, extended = true, contextRecovery = false, legacyViews = false } = {},
) {
  await openPlatformViews(page);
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
  if (legacyViews) {
    await clickCanvasControl(page, await navigationTab(page, /^WebView\b/, 5));
    await page
      .frameLocator('iframe[title="Local WebView sample"]')
      .getByRole('heading', { name: 'Interactive local HTML' })
      .waitFor();
    await clickCanvasControl(page, await navigationTab(page, /^Texture\b/, 6));
    await page.getByLabel('Texture preview').waitFor();
    assert.equal(await page.locator('iframe[title="Local WebView sample"]').count(), 0);
    assert.equal(await page.locator(foreground).count(), 0);
    await clickCanvasControl(page, await navigationTab(page, /^Components\b/, 0));
  }
}
