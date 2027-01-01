import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
// Resolved from the repository root, which pins the version and its browsers.
import { webkit } from 'playwright';
import { build, preview } from 'vite';

// These check the geometry and the painted scene. How Safari's toolbar reacts and what it shows
// behind itself is judged on a device.

const root = fileURLToPath(new URL('..', import.meta.url));
const VIEWPORT = { width: 390, height: 664 };
const STRIP = 48;
/** A column of the scene free of labels and of the folded panel button. */
const SAMPLE_X = 300;
const PAGE_COLOR = '0,105,92';
const POSITIONS = { start: 0, middle: 0.5, end: 1 };

let directory;
let server;
let browser;
let origin;

before(async () => {
  directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'scroll-lab-'));
  const options = { root, logLevel: 'error', build: { outDir: directory, emptyOutDir: true } };
  await build(options);
  server = await preview({ ...options, preview: { host: '127.0.0.1', port: 0 } });
  origin = server.resolvedUrls.local[0];
  browser = await webkit.launch({ headless: true });
});

after(async () => {
  try {
    await browser?.close();
    await server?.close();
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

async function withPage(conditions, run, prepare) {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  if (prepare) await page.addInitScript(prepare);
  try {
    await page.goto(`${origin}?${new URLSearchParams({ panel: '0', ...conditions })}`);
    await settle(page);
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

/** The document itself carries the scene, so there is no surface that stays in place. */
const inDocument = (mode) => mode === 'flow-html' || mode === 'window-canvas';

/** Waits until no frame has replaced the metrics for a while, then returns them. */
async function settle(page) {
  await page.waitForFunction(() => !!window.scrollLab?.metrics);
  return page.evaluate(async () => {
    for (;;) {
      const before = window.scrollLab.metrics;
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (window.scrollLab.metrics === before) return before;
    }
  });
}

async function scrollTo(page, offset) {
  await page.evaluate((top) => window.scrollTo(0, top), offset);
  return settle(page);
}

/** Colors down one column of the screen, one per CSS px, as "r,g,b". */
async function column(page, x = SAMPLE_X) {
  const image = (await page.screenshot({ scale: 'css' })).toString('base64');
  return page.evaluate(
    async ({ image, x }) => {
      const bitmap = new Image();
      bitmap.src = `data:image/png;base64,${image}`;
      await bitmap.decode();
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(x, 0, 1, bitmap.height);
      return Array.from({ length: bitmap.height }, (_, y) =>
        data.slice(y * 4, y * 4 + 3).join(','),
      );
    },
    { image, x },
  );
}

/** The scene column as it looks when nothing fixed is painted over it. */
async function withoutControls(page, x = SAMPLE_X) {
  const show = (visibility) =>
    page.evaluate((value) => {
      for (const canvas of document.querySelectorAll('[data-controls]')) {
        canvas.style.visibility = value;
      }
    }, visibility);
  await show('hidden');
  const colors = await column(page, x);
  await show('');
  return colors;
}

const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) <= 1, `${message}: ${actual}, expected ${expected}`);

// Every test opens its own pages, so they can share the browser at the same time.
describe('scroll lab', { concurrency: 5 }, () => {
  for (const mode of ['fixed-canvas', 'fixed-html', 'flow-html', 'window-canvas', 'underlay']) {
    test(`${mode} moves one to one with the document`, async () => {
      for (const extent of [0, 1200]) {
        for (const extra of inDocument(mode) ? [0] : [0, 96]) {
          await withPage({ mode, extent, extra }, async (page) => {
            for (const [position, fraction] of Object.entries(POSITIONS)) {
              const metrics = await scrollTo(page, extent * fraction);
              const name = `${mode} extent=${extent} extra=${extra} ${position}`;
              near(metrics.range, extent, `${name} range`);
              near(metrics.scrollTop, extent * fraction, `${name} scrollTop`);
              near(metrics.drawnOffset, metrics.scrollTop, `${name} drawn offset`);
              if (inDocument(mode)) continue;
              assert.equal(metrics.surfaceTop, 0, `${name} surface top`);
              near(metrics.surfaceHeight, VIEWPORT.height + extra, `${name} surface height`);
            }
          });
        }
      }
    });
  }

  for (const paint of ['surface', 'clip']) {
    for (const at of Object.keys(POSITIONS)) {
      test(`every mode shows the same scene, paint=${paint} at=${at}`, async () => {
        const columns = {};
        const others = ['sticky-canvas', 'fixed-html', 'flow-html', 'window-canvas', 'underlay'];
        for (const mode of ['fixed-canvas', ...others]) {
          await withPage({ mode, paint, at }, async (page) => {
            columns[mode] = await column(page);
          });
        }
        for (const mode of others) assert.deepEqual(columns[mode], columns['fixed-canvas'], mode);
      });
    }
  }

  for (const buffers of [1, 2]) {
    test(`the window canvas covers the viewport while it moves, buffers=${buffers}`, async () => {
      await withPage({ mode: 'window-canvas', extent: 4800, buffers }, async (page) => {
        await page.evaluate(() => window.scrollLab.reset());
        // One step for each frame, 150px or 9000px/s, down to the end and back.
        const uncoveredFrames = await page.evaluate(async () => {
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          let uncovered = 0;
          for (const direction of [150, -150]) {
            // A finger comes to rest before it turns around.
            for (let still = 0; still < 3; still++) await frame();
            for (let step = 0; step < 32; step++) {
              window.scrollBy(0, direction);
              await frame();
              const { top, bottom } = { top: 0, bottom: window.innerHeight };
              const covered = [...document.querySelectorAll('#scroll-extent canvas')].some(
                (canvas) => {
                  const rect = canvas.getBoundingClientRect();
                  return rect.top <= top && rect.bottom >= bottom;
                },
              );
              if (!covered) uncovered++;
            }
          }
          return uncovered;
        });
        const metrics = await settle(page);
        assert.equal(uncoveredFrames, 0);
        assert.equal(metrics.window.uncovered, 0);
        assert.ok(metrics.window.moves > 10, `${metrics.window.moves} moves`);
        assert.equal(metrics.backingResizes, 0);
        assert.equal(await page.locator('#scroll-extent canvas').count(), buffers);
      });
    });
  }

  test('a window placed ahead covers a scroll that outruns its margin', async () => {
    const uncovered = {};
    for (const lead of [0, 1]) {
      const conditions = { mode: 'window-canvas', extent: 4800, margin: 100, lead };
      await withPage(conditions, async (page) => {
        await page.evaluate(async () => {
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          for (let step = 0; step < 24; step++) {
            // The direction is unknown until the scroll has begun.
            if (step === 4) window.scrollLab.reset();
            window.scrollBy(0, 150);
            await frame();
          }
        });
        uncovered[lead] = (await settle(page)).window.uncovered;
      });
    }
    assert.ok(uncovered[0] > 0, `without lead ${uncovered[0]}px`);
    assert.equal(uncovered[1], 0);
  });

  test('a jump beyond the margin reports what was uncovered', async () => {
    await withPage({ mode: 'window-canvas', extent: 4800, margin: 100 }, async (page) => {
      await page.evaluate(() => window.scrollLab.reset());
      const metrics = await scrollTo(page, 3000);
      assert.ok(metrics.window.uncovered >= VIEWPORT.height, `${metrics.window.uncovered}px`);
      assert.ok(!(await column(page)).includes(PAGE_COLOR), 'the new place is painted');
    });
  });

  test('fixed controls are added over any mode without changing the scene beside them', async () => {
    const beside = 10;
    for (const mode of ['flow-html', 'window-canvas', 'underlay']) {
      const columns = {};
      for (const [controls, count] of Object.entries({ none: 0, canvas: 1, split: 2 })) {
        await withPage({ mode, controls, at: 'middle' }, async (page) => {
          assert.equal(await page.locator('[data-controls]').count(), count);
          columns[controls] = [await column(page, beside), await column(page)];
        });
      }
      assert.deepEqual(columns.canvas[0], columns.none[0], `${mode} canvas`);
      assert.deepEqual(columns.split[0], columns.none[0], `${mode} split`);
      assert.deepEqual(columns.split[1], columns.canvas[1], `${mode} same controls`);
      assert.notDeepEqual(columns.canvas[1], columns.none[1], `${mode} controls are visible`);
    }
  });

  test('the outline and the controls follow the safe area', async () => {
    const safe = { top: 47, right: 30, bottom: 21, left: 60 };
    const VIEWPORT_LINE = '0,229,255';
    const SAFE_LINE = '255,0,200';
    for (const controls of ['canvas', 'split']) {
      await withPage({ mode: 'window-canvas', controls, safe: '1' }, async (page) => {
        // Without insets both outlines lie on the edge of the viewport.
        const edge = new Set([...(await column(page, 1)), ...(await column(page, 388))]);
        assert.ok(edge.has(VIEWPORT_LINE) && edge.has(SAFE_LINE), `${controls} no insets`);

        // A desktop browser has no insets of its own.
        await page.evaluate((insets) => {
          for (const [name, inset] of Object.entries(insets)) {
            document.documentElement.style.setProperty(`--safe-${name}`, `${inset}px`);
          }
          window.scrollLab.reset();
        }, safe);
        assert.deepEqual((await settle(page)).safeArea, safe);
        const x = 300;
        const middle = await column(page, x);
        assert.equal(middle.indexOf(SAFE_LINE), safe.top, `${controls} top line`);
        assert.equal(middle.lastIndexOf(SAFE_LINE), VIEWPORT.height - safe.bottom - 1);
        for (const [line, inside] of [
          [safe.left, safe.left + 1],
          [VIEWPORT.width - safe.right - 1, VIEWPORT.width - safe.right - 2],
        ]) {
          assert.equal((await column(page, line))[200], SAFE_LINE, `${controls} side at ${line}`);
          assert.equal((await column(page, inside))[200], SAFE_LINE);
        }
        assert.notEqual((await column(page, safe.left - 1))[200], SAFE_LINE);

        // The bars are 24px in from the sides and 12px from the top and bottom of the safe area.
        await page.getByRole('button', { name: '패널' }).evaluate((button) => button.remove());
        const bare = await withoutControls(page);
        const changed = (await column(page, x)).flatMap((color, y) => (color === bare[y] ? [] : y));
        const bars = changed.filter((y) => Math.abs(y - VIEWPORT.height / 2) > 60);
        const inBars = bars.filter(
          (y) => y >= safe.top + 4 && y < VIEWPORT.height - safe.bottom - 4,
        );
        assert.equal(inBars[0], safe.top + 12, `${controls} title`);
        assert.equal(inBars.at(-1), VIEWPORT.height - safe.bottom - 12 - 1, `${controls} tab bar`);
      });
    }
  });

  test('a field painted in the list takes focus and text and moves with the document', async () => {
    const FOCUS = '0,122,255';
    const BORDER = '142,142,147';
    const x = 200;
    /** The painted box, found by its border, against the input that lies over it. */
    const compare = async (page, color, name) => {
      const input = await page.getByLabel('목록 입력창').boundingBox();
      const colors = await column(page, x);
      assert.equal(colors.indexOf(color), Math.round(input.y), `${name} top`);
      assert.equal(
        colors.lastIndexOf(color),
        Math.round(input.y + input.height) - 1,
        `${name} end`,
      );
    };
    for (const mode of ['window-canvas', 'fixed-canvas', 'underlay']) {
      await withPage({ mode, field: 'list' }, async (page) => {
        await compare(page, BORDER, `${mode} at rest`);
        await page.getByLabel('목록 입력창').click();
        await page.keyboard.insertText('안녕 abc');
        const typed = await settle(page);
        assert.deepEqual(typed.field, { focused: true, value: '안녕 abc' });
        assert.equal(typed.scrollTop, 0, `${mode} did not scroll`);
        await compare(page, FOCUS, `${mode} focused`);
        // Both windows of the window canvas have to show the text, whichever is in front.
        const text = await column(page, 46);
        await scrollTo(page, 300);
        await compare(page, FOCUS, `${mode} scrolled`);
        const moved = await column(page, 46);
        assert.deepEqual(moved.slice(230, 270), text.slice(530, 570), `${mode} text`);
        await page.keyboard.press('Enter');
        assert.equal((await settle(page)).field.focused, false);
        await compare(page, BORDER, `${mode} blurred`);
      });
    }
  });

  test('a fixed field and the title stay in what a keyboard leaves visible', async () => {
    const simulateKeyboard = () => {
      const viewport = Object.assign(new EventTarget(), { offsetTop: 0, scale: 1 });
      let covered = 0;
      Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - covered });
      Object.defineProperty(window, 'visualViewport', { value: viewport });
      window.setKeyboard = (height, offsetTop) => {
        covered = height;
        viewport.offsetTop = offsetTop;
        viewport.dispatchEvent(new Event('resize'));
      };
    };
    const conditions = { mode: 'window-canvas', controls: 'split', field: 'fixed', safe: '1' };
    await withPage(
      conditions,
      async (page) => {
        const input = page.getByLabel('고정 입력창');
        const bottom = async () => {
          const box = await input.boundingBox();
          return box.y + box.height;
        };
        const title = () => page.locator('[data-controls]').first().boundingBox();
        assert.equal(await bottom(), VIEWPORT.height - 12);

        // The same change without an edited field is a toolbar or a zoom.
        await page.evaluate(() => window.setKeyboard(300, 0));
        assert.equal((await settle(page)).keyboard.height, 0);
        assert.equal(await bottom(), VIEWPORT.height - 12);

        await input.click();
        assert.equal((await settle(page)).keyboard.height, 300);
        assert.equal(await bottom(), VIEWPORT.height - 300 - 12);
        assert.ok((await column(page, 388)).includes('57,255,20'), 'outline of the visible area');

        // Safari moves the layout viewport up, at most until its lower end meets the keyboard.
        for (const above of [80, 300]) {
          await page.evaluate((offsetTop) => window.setKeyboard(300, offsetTop), above);
          const { keyboard } = await settle(page);
          assert.deepEqual(keyboard, { height: 300, above, below: 300 - above });
          assert.equal(await bottom(), VIEWPORT.height - (300 - above) - 12);
          assert.equal((await title()).y, above + 12);
        }

        await page.keyboard.press('Enter');
        await page.evaluate(() => window.setKeyboard(0, 0));
        assert.deepEqual((await settle(page)).keyboard, { height: 0, above: 0, below: 0 });
        assert.equal(await bottom(), VIEWPORT.height - 12);
        assert.equal((await title()).y, 12);
      },
      simulateKeyboard,
    );
  });

  test('clipping changes only the strips outside the logical viewport', async () => {
    for (const mode of ['fixed-canvas', 'fixed-html', 'flow-html', 'window-canvas']) {
      await withPage({ mode, panel: '1', at: 'middle' }, async (page) => {
        // The open panel covers the middle of the screen at SAMPLE_X.
        const x = 60;
        const before = await settle(page);
        const surface = await column(page, x);
        await page.getByLabel('페인트').selectOption('clip');
        const clippedMetrics = await settle(page);
        const clip = await column(page, x);
        assert.equal(clippedMetrics.scrollTop, before.scrollTop, `${mode} offset`);
        const inside = (colors) => colors.slice(STRIP, VIEWPORT.height - STRIP);
        assert.deepEqual(inside(clip), inside(surface), `${mode} logical viewport`);
        for (const strip of [clip.slice(0, STRIP), clip.slice(-STRIP)]) {
          assert.deepEqual([...new Set(strip)], [PAGE_COLOR], `${mode} clipped strip`);
        }
        for (const strip of [surface.slice(0, STRIP), surface.slice(-STRIP)]) {
          assert.ok(!strip.includes(PAGE_COLOR), `${mode} painted strip`);
        }
      });
    }
  });

  test('a viewport resize keeps the range and the offset', async () => {
    for (const mode of [
      'fixed-canvas',
      'sticky-canvas',
      'fixed-html',
      'flow-html',
      'window-canvas',
    ]) {
      await withPage({ mode, at: 'middle' }, async (page) => {
        for (const height of [746, 664]) {
          await page.setViewportSize({ ...VIEWPORT, height });
          const metrics = await settle(page);
          assert.equal(metrics.clientHeight, height);
          near(metrics.range, 1200, `${mode} range at ${height}`);
          near(metrics.scrollTop, 600, `${mode} scrollTop at ${height}`);
          near(metrics.drawnOffset, 600, `${mode} drawn offset at ${height}`);
          const backing = await page.evaluate(() => {
            const canvas = document.querySelector('#surface canvas');
            return canvas && [canvas.width, canvas.height];
          });
          if (backing) assert.deepEqual(backing, [VIEWPORT.width * 2, height * 2]);
        }
      });
    }
  });

  test('the baseline scrolls its scene without moving the document', async () => {
    await withPage({ mode: 'inner-canvas' }, async (page) => {
      await page.mouse.move(200, 300);
      await page.mouse.wheel(0, 250);
      const wheeled = await settle(page);
      near(wheeled.drawnOffset, 250, 'wheel');
      await page.mouse.down();
      await page.mouse.move(200, 200, { steps: 4 });
      await page.mouse.up();
      const dragged = await settle(page);
      near(dragged.drawnOffset, 350, 'drag');
      assert.equal(dragged.scrollTop, 0);
      assert.equal(dragged.range, 0);
    });
  });

  test('changing the mode keeps the place and leaves one stage', async () => {
    await withPage({ panel: '1', ruler: '1', at: 'middle' }, async (page) => {
      for (const mode of ['window-canvas', 'inner-canvas', 'underlay', 'flow-html', 'fixed-html']) {
        await page.getByLabel('모드').selectOption(mode);
        const metrics = await settle(page);
        near(metrics.drawnOffset, 600, mode);
        assert.equal(new URL(page.url()).searchParams.get('mode'), mode);
        assert.equal(await page.locator('#scroll-extent').count(), 1);
        assert.equal(await page.locator('#surface').count(), inDocument(mode) ? 0 : 1);
      }
    });
  });

  test('the panel can be closed without scrolling it, also on a low screen', async () => {
    for (const viewport of [VIEWPORT, { width: 844, height: 280 }]) {
      await withPage({ mode: 'window-canvas', panel: '1', field: 'fixed' }, async (page) => {
        await page.setViewportSize(viewport);
        const close = page.getByRole('button', { name: '닫기' });
        const scrolled = () =>
          page.locator('.panel').evaluate((panel) => {
            const before = panel.scrollTop;
            panel.scrollTop = panel.scrollHeight;
            return before;
          });
        // Once as it opens and once with the panel scrolled to its end.
        for (const open of [0, 1]) {
          if (open) await scrolled();
          const box = await close.boundingBox();
          assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, `${viewport.height}px`);
          // A covered button would not receive this point.
          const hit = await page.evaluate(
            ([x, y]) => document.elementFromPoint(x, y)?.textContent,
            [box.x + box.width / 2, box.y + box.height / 2],
          );
          assert.equal(hit, '닫기');
        }
        await close.click();
        assert.equal(await page.locator('.panel').count(), 0);
        await page.getByRole('button', { name: '패널' }).click();
        assert.equal(await page.locator('.panel').count(), 1);
      });
    }
  });

  test('an unknown value falls back and the address says so', async () => {
    await withPage({ mode: 'fixed-canvsa', extent: '999' }, async (page) => {
      const query = new URL(page.url()).searchParams;
      assert.equal(query.get('mode'), 'fixed-canvas');
      assert.equal(query.get('extent'), '1200');
    });
  });

  test('sticky geometry, recorded as observed', async (t) => {
    for (const extent of [0, 1200]) {
      for (const extra of [0, 96]) {
        await withPage({ mode: 'sticky-canvas', extent, extra }, async (page) => {
          for (const [position, fraction] of Object.entries(POSITIONS)) {
            const { range, surfaceTop } = await scrollTo(page, extent * fraction);
            t.diagnostic(
              `extent=${extent} extra=${extra} ${position}: range=${range} surfaceTop=${surfaceTop}`,
            );
          }
        });
      }
    }
  });
});
