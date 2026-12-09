// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { removeDirectory } from '../tooling/cli/src/publication.mjs';

test('DOM dialogs return accessibility focus to the control that opened them', async () => {
  const temporary = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(temporary, 'urivf-dialog-focus-'));
  let browser;
  try {
    const interaction = fileURLToPath(
      new URL('../dist/backends/browser/interaction.js', import.meta.url),
    ).replaceAll('\\', '/');
    const roles = fileURLToPath(import.meta.resolve('@urivf/core/ui/semantics')).replaceAll(
      '\\',
      '/',
    );
    const entry = path.join(directory, 'fixture.mjs');
    fs.writeFileSync(
      entry,
      `import { createDomInteraction } from ${JSON.stringify(interaction)};
import { SemanticsRole } from ${JSON.stringify(roles)};
window.fixture = { createDomInteraction, SemanticsRole };`,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: 'error',
      build: { lib: { entry, formats: ['es'], fileName: 'focus' }, minify: false },
    });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setContent(
      '<button id="external">External</button><div><canvas></canvas><input><button></button></div>',
    );
    await page.addScriptTag({
      content: fs.readFileSync(path.join(directory, 'dist', 'focus.mjs'), 'utf8'),
      type: 'module',
    });
    await page.waitForFunction(() => !!window.fixture);
    const focus = await page.evaluate(() => {
      const { createDomInteraction, SemanticsRole } = window.fixture;
      const parent = document.querySelector('div');
      const canvas = parent.querySelector('canvas');
      canvas.tabIndex = 0;
      const interaction = createDomInteraction(
        parent.querySelector('input'),
        parent.querySelector('button'),
      );
      const bounds = { x: 0, y: 0, width: 100, height: 80 };
      const button = (id, activate) => ({
        id,
        role: 'button',
        enabled: true,
        name: id,
        bounds,
        activate,
      });
      const dialog = (id, children) => ({
        id,
        role: 'group',
        sourceRole: SemanticsRole.alertDialog,
        enabled: true,
        name: id,
        bounds,
        children,
      });
      const open = button('Open', () => semantics.update([outer]));
      const nested = button('Open nested', () => semantics.update([inner]));
      const outer = dialog('Outer', [nested, button('Dismiss', () => semantics.update([open]))]);
      const inner = dialog('Inner', [button('Dismiss nested', () => semantics.update([outer]))]);
      const semantics = interaction.semantics.bind([open], {
        dispatchAction: (_id, _action, perform) => perform(),
      });
      const activate = (label) => document.querySelector('[aria-label="' + label + '"]').click();
      const label = () => document.activeElement.getAttribute('aria-label');
      canvas.focus();
      activate('Open');
      activate('Open nested');
      activate('Dismiss nested');
      const nestedFocus = label();
      activate('Dismiss');
      const outerFocus = label();
      activate('Open');
      document.getElementById('external').focus();
      activate('Dismiss');
      return [nestedFocus, outerFocus, document.activeElement.id];
    });
    assert.deepEqual(focus, ['Open nested', 'Open', 'external']);
  } finally {
    try {
      await browser?.close();
    } finally {
      removeDirectory(directory, temporary);
    }
  }
});
