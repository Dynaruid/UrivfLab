// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { capture } from '../../sdk/tooling/cli/src/commands.mjs';
import {
  checkPlatformGalleryBlur,
  clickCanvasControl,
  openPlatformGallery,
} from './testbed-platform-views.mjs';

export async function checkWin32PlatformViews(page, pid) {
  const manifest = JSON.parse(
    readFileSync(
      new URL('../../sdk/tooling/cli/templates/tauri/skia-foreground/supply.json', import.meta.url),
      'utf8',
    ),
  );
  const nativeScript = fileURLToPath(new URL('./testbed-win32-controls.ps1', import.meta.url));
  let parentHandle;
  const native = (action = 'inspect', point, size) =>
    JSON.parse(
      capture(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          nativeScript,
          '-TestbedProcess',
          String(pid),
          '-Action',
          action,
          ...(parentHandle ? ['-ParentHandle', String(parentHandle)] : []),
          ...(action === 'showProbe' && !parentHandle ? ['-FitToMonitor'] : []),
          ...(point ? ['-ClickX', String(point[0]), '-ClickY', String(point[1])] : []),
          ...(size ? ['-SampleWidth', String(size[0]), '-SampleHeight', String(size[1])] : []),
        ],
        { timeout: 10000 },
      ),
    );
  const probe = await page.evaluate(() =>
    window.__TAURI__.core.invoke('windows_platform_view', { request: { action: 'probe' } }),
  );
  assert.equal(probe.skia.skiaRevision, manifest.skiaRevision);
  assert.equal(probe.skia.bindingRevision, manifest.bindingRevision);
  assert.deepEqual(
    probe.skia.targets['x86_64-pc-windows-msvc'],
    manifest.targets['x86_64-pc-windows-msvc'],
  );
  assert(probe.types.includes('urivf.win32.edit'));
  assert.equal(probe.nativeBackdrop, true);
  assert.equal(probe.backdropScene, true);
  const initial = new URL(page.url());
  const shown = native('showProbe');
  parentHandle = shown.parent;
  assert.equal(shown.visible, true);
  await page.waitForFunction((dpi) => window.devicePixelRatio === dpi / 96, shown.dpi);
  await openPlatformGallery(page);
  const dpr = await page.evaluate(() => devicePixelRatio);
  const checkerboard = await checkPlatformGalleryBlur(
    page,
    (x, y) => native('sampleClient', [Math.round(x * dpr), Math.round(y * dpr)]).sample,
  );
  console.log('Windows Platform views checkerboard contrast', checkerboard);
  const galleryAction = (name) =>
    clickCanvasControl(page, page.getByRole('button', { name, exact: true }));
  const overlay = await page
    .locator('[data-semantics-identifier="platform-gallery-effect"]')
    .boundingBox();
  assert(overlay);
  const editorPatch = (outside = false) =>
    native(
      'sampleClient',
      [Math.round((overlay.x + (outside ? -39 : 10)) * dpr), Math.round((overlay.y + 3) * dpr)],
      [Math.round((outside ? 30 : 80) * dpr), Math.round(63 * dpr)],
    );
  // The panel crosses the bottom of EDIT 40 logical pixels above its own edge.
  const editorBoundary = (outside = false) =>
    native(
      'sampleClient',
      [Math.round((overlay.x + (outside ? -46 : 8)) * dpr), Math.round((overlay.y + 66) * dpr)],
      [Math.round((outside ? 32 : 84) * dpr), Math.round(28 * dpr)],
    );
  const boundaryJump = (rows) =>
    Math.max(...rows.slice(1).map((green, index) => Math.abs(green - rows[index])));
  assert(editorPatch().edges > 0, 'The default gallery text missed the blur region');
  const originalEditor = native('fillEditor').editorHandle;
  const blurred = editorPatch();
  const outside = editorPatch(true);
  const blurredBoundary = boundaryJump(editorBoundary().rowGreen);
  const outsideBoundary = editorBoundary(true).rowGreen;
  await galleryAction('Disable backdrop blur');
  await page.getByRole('button', { name: 'Enable backdrop blur', exact: true }).waitFor();
  const sharp = editorPatch();
  const sharpBoundary = boundaryJump(editorBoundary().rowGreen);
  assert(
    sharpBoundary > 30 && blurredBoundary < sharpBoundary / 3,
    JSON.stringify({ blurredBoundary, sharpBoundary }),
  );
  assert.deepEqual(editorBoundary(true).rowGreen, outsideBoundary);
  assert(sharp.edges > 800 && blurred.edges < sharp.edges / 2, JSON.stringify({ blurred, sharp }));
  assert.deepEqual(editorPatch(true), outside, 'The native blur crossed its clip');
  assert.equal(blurred.editorHandle, originalEditor);
  assert.equal(sharp.editorHandle, originalEditor, 'Toggling blur recreated EDIT');
  await galleryAction('Enable backdrop blur');
  await page.getByRole('button', { name: 'Disable backdrop blur', exact: true }).waitFor();
  assert.equal(native('clearEditor').editorHandle, sharp.editorHandle);
  const cleared = editorPatch();
  assert(cleared.meanGreen > blurred.meanGreen + 1, JSON.stringify({ blurred, cleared }));
  console.log('Windows EDIT pixels with blur on and off', {
    textEdges: [blurred.edges, sharp.edges],
    boundaryJump: [blurredBoundary, sharpBoundary],
  });
  for (const stage of ['Translucent cover', 'Pointer pass-through', 'Reverse order']) {
    await galleryAction('Next overlap case');
    await page
      .locator('[aria-label*=' + JSON.stringify(stage) + ']')
      .first()
      .waitFor();
  }
  let galleryButton;
  for (let attempt = 0; attempt < 4; attempt++) {
    galleryButton = native('clickNativeButton');
    if (galleryButton.clicked) break;
    await delay(175);
  }
  assert.equal(
    galleryButton.clicked,
    true,
    JSON.stringify({
      galleryButton,
      editor: native(),
      dashboard: galleryButton.clicked
        ? undefined
        : (await page.locator('main').ariaSnapshot())
            .split('\n')
            .filter((line) =>
              /crosses|clip|native|reason|editor|foreground|unsupported|platform/i.test(line),
            ),
    }),
  );
  await page.locator('[aria-label*="Host clicks: 1"]').first().waitFor();
  const galleryEditor = native();
  assert(galleryEditor.visible && galleryEditor.className.toUpperCase() === 'EDIT');
  await galleryAction('Dispose controls');
  await page.getByRole('button', { name: 'Create controls', exact: true }).waitFor();
  assert.equal(native().handle, 0);
  await galleryAction('Create controls');
  await page.getByRole('button', { name: 'Dispose controls', exact: true }).waitFor();
  for (let attempt = 0; attempt < 4; attempt++) {
    if (native().visible) break;
    await delay(160);
  }
  assert(native().visible);
  assert.notEqual(native().handle, galleryEditor.handle);
  const demo = new URL(initial);
  demo.searchParams.set('win32PlatformView', '1');
  await page.goto(demo.href);
  await page.locator('[aria-label*="Composited Win32 editor"]').first().waitFor();
  assert.equal(native('showProbe').visible, true);
  const waitVisible = async (visible) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const control = native();
      if (control.visible === visible) return control;
      await delay(200);
    }
    const labels = await page
      .locator('[aria-label]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label')));
    assert.fail('Win32 editor rendering did not settle: ' + JSON.stringify(labels));
  };
  const hasTint = ({ sample, windowColor }) =>
    sample.every(
      (color, channel) =>
        Math.abs(
          color - Math.round(([124, 100, 196][channel] * 81 + windowColor[channel] * 174) / 255),
        ) <= 1,
    );
  let original = await waitVisible(true);
  for (let attempt = 0; attempt < 4 && !hasTint(original); attempt++) {
    await delay(160);
    original = await waitVisible(true);
  }
  assert.equal(original.className.toUpperCase(), 'EDIT');
  assert(original.foregroundHandle > 0);
  assert.deepEqual(native('accessibility'), {
    visible: 1,
    role: 42, // ROLE_SYSTEM_TEXT
    name: 'Composited Win32 editor',
    foregroundFocusable: false,
  });
  assert.deepEqual(original.editorBackground, original.windowColor);
  assert(original.sampleUnobstructed && hasTint(original), JSON.stringify(original));
  assert.equal(await page.locator('canvas[data-urivf-platform-foreground]').count(), 0);
  const plusBounds = await page.getByRole('button', { name: 'Add above editor' }).boundingBox();
  assert(plusBounds);
  const plusPixel = () =>
    native('sampleClient', [
      Math.round((plusBounds.x + 6) * dpr),
      Math.round((plusBounds.y + 6) * dpr),
    ]).sample;
  const foreground = plusPixel();
  assert.deepEqual(foreground, [78, 60, 126]);
  await clickCanvasControl(page, page.getByRole('button', { name: 'Enable backdrop' }));
  const disableBackdrop = page.getByRole('button', { name: 'Disable backdrop' });
  await disableBackdrop.waitFor();
  const filtered = await waitVisible(true);
  assert.equal(filtered.handle, original.handle);
  assert(hasTint(filtered), JSON.stringify(filtered));
  assert.equal(await page.locator('[data-urivf-platform-effect]').count(), 0);
  assert.deepEqual(plusPixel(), foreground, 'Backdrop blur changed the foreground button');
  const plus = native('plus');
  assert.notEqual(plus.hitClass.toUpperCase(), 'EDIT');
  await page.locator('[aria-label*="Urivf clicks: 1"]').first().waitFor();
  const edit = native('edit');
  assert.equal(edit.hitClass.toUpperCase(), 'EDIT');
  assert.match(edit.text, /W9/);
  assert.equal(native().editorCaret, true);
  native('tab');
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === 'Add above editor',
  );
  await page.keyboard.press('Shift+Tab');
  let focusState;
  for (let attempt = 0; attempt < 3; attempt++) {
    focusState = native();
    if (focusState.editorFocused) break;
    await delay(250);
  }
  assert(focusState.editorFocused, 'Shift+Tab did not return keyboard focus to the Win32 editor: ' + JSON.stringify(focusState));
  await clickCanvasControl(page, page.getByRole('button', { name: 'Hide overlay' }));
  await page.getByRole('button', { name: 'Show overlay' }).waitFor();
  const base = await waitVisible(true);
  assert.equal(base.handle, original.handle);
  assert.equal(base.foregroundHandle, original.foregroundHandle);
  assert.deepEqual(base.sample, base.editorBackground);
  assert.equal(native('inspectSaved', original.plusPoint).hitHandle, original.handle);
  const scroll = native('scrollEditor');
  assert(scroll.scrollbarHit && scroll.linesScrolled > 0, JSON.stringify(scroll));
  await clickCanvasControl(page, page.getByRole('button', { name: 'Show overlay' }));
  await page.getByRole('button', { name: 'Hide overlay' }).waitFor();
  await clickCanvasControl(page, page.getByRole('button', { name: 'Open composited views modal' }));
  assert.equal((await waitVisible(false)).foregroundHandle, 0);
  assert.deepEqual(native('accessibility'), {
    visible: 0,
    role: null,
    name: null,
    foregroundFocusable: false,
  });
  assert.notEqual(native('clickSaved', original.plusPoint).hitHandle, plus.hitHandle);
  const closeModal = page
    .getByRole('alertdialog', { name: 'Composited views modal' })
    .getByRole('button', { name: 'Close modal' });
  await clickCanvasControl(page, closeModal);
  const restored = await waitVisible(true);
  assert.equal(restored.handle, original.handle);
  assert(restored.foregroundHandle > 0);
  assert.deepEqual(native('accessibility'), {
    visible: 1,
    role: 42,
    name: 'Composited Win32 editor',
    foregroundFocusable: false,
  });
  await page.locator('[aria-label="Urivf clicks: 1"]').first().waitFor();
  await clickCanvasControl(page, page.getByRole('button', { name: 'Show second native view' }));
  await page.getByRole('button', { name: 'Add above native button' }).waitFor();
  assert.equal((await waitVisible(true)).handle, original.handle);
  let nativeButton;
  for (let attempt = 0; attempt < 6; attempt++) {
    nativeButton = native('clickNativeButton');
    if (nativeButton.clicked) break;
    await delay(175);
  }
  assert.equal(nativeButton.clicked, true);
  await page.locator('[aria-label*="Native button clicks: 1"]').first().waitFor();
  await clickCanvasControl(page, page.getByRole('button', { name: 'Hide second native view' }));
  await page.getByRole('button', { name: 'Show second native view' }).waitFor();
  assert.equal((await waitVisible(true)).handle, original.handle);
  // Selecting text for UIA changes the pixels and focus of the real editor.
  // Finish the original pixel, Tab and pointer checks before exercising it.
  console.log('Win32 EDIT retained its UIA selection across resize', native('editorTextRange'));
  await page.goto(initial.href);
  await openPlatformGallery(page);
  assert.notEqual((await waitVisible(true)).handle, original.handle);
  await clickCanvasControl(page, page.getByRole('tablist').first().getByRole('tab').first());
  const removed = await waitVisible(false);
  assert.equal(removed.handle, 0);
  assert.equal(removed.foregroundHandle, 0);
  assert.notEqual(native('inspectSaved', original.plusPoint).hitHandle, plus.hitHandle);
  console.log(
    JSON.stringify({
      skiaRevision: probe.skia.skiaRevision,
      hwnd: 'EDIT',
      input: 'Win32',
      accessibility: 'UI Automation and MSAA',
      retainedHandle: true,
      linesScrolled: scroll.linesScrolled,
      simultaneousNativeControls: true,
    }),
  );
}
