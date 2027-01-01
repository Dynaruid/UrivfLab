// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';
import { build } from 'vite';
import { removeDirectory } from '../tooling/cli/src/publication.mjs';

// The space bar gesture of the iOS keyboard hit-tests the focused control to move its caret.
test('a focused iOS editor is hit-tested with the metrics of its painted text', async () => {
  const temporary = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(temporary, 'urivf-floating-cursor-'));
  let browser;
  try {
    const interaction = fileURLToPath(
      new URL('../dist/backends/browser/interaction.js', import.meta.url),
    ).replaceAll('\\', '/');
    const entry = path.join(directory, 'fixture.mjs');
    fs.writeFileSync(
      entry,
      `import { createDomInteraction } from ${JSON.stringify(interaction)};
window.fixture = { createDomInteraction };`,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: 'error',
      build: { lib: { entry, formats: ['es'], fileName: 'cursor' }, minify: false },
    });
    browser = await webkit.launch({ headless: true });
    const page = await browser.newPage();
    await page.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'iPhone' }),
    );
    await page.goto('about:blank');
    await page.setContent(
      '<div style="position:absolute;left:0;top:0"><canvas width="400" height="300"></canvas><input><button></button></div>',
    );
    await page.addScriptTag({
      content: fs.readFileSync(path.join(directory, 'dist', 'cursor.mjs'), 'utf8'),
      type: 'module',
    });
    await page.waitForFunction(() => !!window.fixture);
    const results = await page.evaluate(() => {
      const parent = document.querySelector('div');
      const interaction = window.fixture.createDomInteraction(
        parent.querySelector('input'),
        parent.querySelector('button'),
        undefined,
        () => ({ bounds: parent.getBoundingClientRect(), width: 400, height: 300, generation: 1 }),
        true,
        () => true,
      );
      const session = { id: 1, generation: 1 };
      const bounds = { x: 20, y: 20, width: 200, height: 24 };
      const open = (id, readOnly) => {
        const binding = interaction.editing.bind(
          session,
          {
            text: 'sample',
            selection: { anchor: 6, focus: 6 },
            composing: { status: 'none' },
            revision: 0,
            session,
            source: 'programmatic',
          },
          () => {},
          {
            id,
            configuration: { readOnly },
            preferDomSelection: false,
            readPresentation: () => ({
              bounds,
              visible: bounds,
              width: bounds.width,
              height: bounds.height,
              scroll: { x: 0, y: 0 },
              textTop: 0,
              style: {
                fontFamilies: ['serif'],
                fontSize: 12,
                fontWeight: 400,
                fontStyle: 'normal',
                lineHeight: 24,
                letterSpacing: 0,
                wordSpacing: 0,
                color: 0xff000000,
                backgroundColor: 0,
                cursorColor: 0xff000000,
                selectionColor: 0x66000000,
                textAlign: 'start',
                textDirection: 'ltr',
              },
            }),
          },
        );
        interaction.refreshEditors();
        return binding;
      };
      const state = () => {
        const hit = document.elementFromPoint(40, 32);
        const control = parent.querySelector('[data-urivf-input-carrier]');
        return { hit: hit.tagName, font: control.style.fontSize, opacity: control.style.opacity };
      };
      const run = (id, readOnly) => {
        const binding = open(id, readOnly);
        const before = state();
        binding.focus();
        // Every frame refreshes the editors.
        interaction.refreshEditors();
        interaction.refreshEditors();
        const focused = state();
        binding.blur();
        interaction.refreshEditors();
        const after = state();
        binding.dispose();
        return { before, focused, after };
      };
      return { editable: run('editable', false), readOnly: run('read-only', true) };
    });
    const idle = { hit: 'CANVAS', font: '16px', opacity: '0' };
    assert.deepEqual(results.editable, {
      before: idle,
      focused: { hit: 'INPUT', font: '12px', opacity: '0' },
      // Text under 16px would zoom the page at the next focus.
      after: idle,
    });
    assert.deepEqual(results.readOnly, { before: idle, focused: idle, after: idle });
  } finally {
    try {
      await browser?.close();
    } finally {
      removeDirectory(directory, temporary);
    }
  }
});
