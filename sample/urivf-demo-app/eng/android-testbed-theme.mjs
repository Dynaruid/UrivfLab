// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';

export function testbedThemeMenu(page) {
  return page.getByRole('button', { name: 'Select a color extraction image', exact: true }).first();
}

/** Supplies the Testbed landmarks and input to the same Android clock and frame capture as Demo. */
export async function measureTestbedTheme(page, { width, height, dpr }, { drag, wait, measure }) {
  const actions = page.getByLabel(/^Actions(?:\n|$)/).first();
  const firstButton = page.getByRole('button', { name: 'Filled tonal', exact: true }).first();
  const components = page.getByLabel(/^Components\s+Tab/).first();
  const leaves = page.getByLabel('Leaves', { exact: true }).first();
  const menu = testbedThemeMenu(page);
  const duration = 600;
  const pixels = (value) => Math.round(value * dpr);
  const tap = (x, y) => drag(pixels(x), pixels(y), [[32, pixels(x), pixels(y)]]);
  const tapCenter = async (control) => {
    const box = await control.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, 'Testbed control has no tap bounds');
    return tap(box.x + box.width / 2, box.y + box.height / 2);
  };

  if (!(await actions.isVisible())) await tapCenter(components);
  await actions.waitFor();
  await leaves.waitFor({ state: 'hidden' });
  for (const phase of ['first', 'reentry']) {
    await measure('testbed-theme-' + phase, () => tapCenter(menu), duration);
    await leaves.waitFor();
    await tap(width / 6, height / 10);
    await leaves.waitFor({ state: 'hidden' });
    await wait(duration);
  }

  // The carousel sample has text cards. Use the Components list as the drag
  // scene, with the theme menu closed and a matching initial gallery landmark.
  const start = await firstButton.boundingBox();
  assert.ok(start && start.y < height / 3, 'The Testbed gallery must start at its first section');
  const x = pixels(width * 0.42);
  await measure(
    'testbed-components-fling',
    () => drag(x, pixels(height * 0.76), [[220, x, pixels(height * 0.34)]]),
    duration,
  );
  const end = (await firstButton.isVisible()) ? await firstButton.boundingBox() : null;
  assert.ok(!end || end.y + 20 < start.y, 'The drag did not scroll the Testbed gallery');
}
