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
        const others = [
          'sticky-canvas',
          'fixed-html',
          'flow-html',
          'window-canvas',
          'underlay',
          'pinned-canvas',
        ];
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

  test('a WebGL layer shows the pixels of the 2D one', async () => {
    for (const mode of ['fixed-canvas', 'window-canvas']) {
      const columns = {};
      for (const layer of ['2d', 'webgl']) {
        const conditions = { mode, layer, controls: 'canvas', extent: 4800, at: 'middle' };
        await withPage(conditions, async (page) => {
          const opened = await column(page);
          await scrollTo(page, 2900);
          columns[layer] = [opened, await column(page)];
        });
      }
      assert.deepEqual(columns.webgl, columns['2d'], mode);
      assert.ok(!columns.webgl[1].includes(PAGE_COLOR), `${mode} is painted`);
    }
  });

  test('a range that changes keeps the place as far as it can', async () => {
    for (const mode of ['fixed-canvas', 'window-canvas', 'flow-html']) {
      await withPage({ mode, at: 'end' }, async (page) => {
        const change = async (extent, place) => {
          await page.evaluate((next) => window.scrollLab.setExtent(next), extent);
          const metrics = await settle(page);
          near(metrics.range, extent, `${mode} range ${extent}`);
          near(metrics.scrollTop, place, `${mode} place at ${extent}`);
          near(metrics.drawnOffset, place, `${mode} drawn at ${extent}`);
        };
        await change(4800, 1200);
        await change(300, 300);
        // The browser has cut the place to the short range, so the app has to bring it back:
        // first the height, then the position.
        await change(4800, 300);
        await page.evaluate(() => {
          window.scrollLab.setExtent(300);
          window.scrollLab.setExtent(4800);
          window.scrollLab.scrollTo(1200);
        });
        const metrics = await settle(page);
        near(metrics.scrollTop, 1200, `${mode} restored`);
        near(metrics.drawnOffset, 1200, `${mode} restored drawing`);
      });
    }
  });

  test('an animated move is drawn where the document is in every frame', async () => {
    await withPage({ mode: 'fixed-canvas', extent: 4800 }, async (page) => {
      const frames = await page.evaluate(async () => {
        const seen = [];
        window.scrollLab.animateTo(2400, 400);
        for (const start = performance.now(); performance.now() - start < 600;) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const { scrollTop, drawnOffset } = window.scrollLab.metrics;
          seen.push([scrollTop, drawnOffset]);
        }
        return seen;
      });
      for (const [scrollTop, drawn] of frames) near(drawn, scrollTop, 'drawn offset');
      const places = new Set(frames.map(([scrollTop]) => scrollTop));
      assert.ok(places.size > 5, `${places.size} places`);
      near((await settle(page)).scrollTop, 2400, 'end of the animation');
    });
  });

  test('turning the expanded view on and off leaves nothing behind', async () => {
    const countListeners = () => {
      const active = { window: 0, document: 0, visualViewport: 0 };
      window.activeListeners = active;
      for (const [name, target] of Object.entries({
        window,
        document,
        visualViewport: window.visualViewport,
      })) {
        const add = target.addEventListener;
        target.addEventListener = function (type, listener, options) {
          if (options?.signal) {
            active[name]++;
            options.signal.addEventListener('abort', () => active[name]--, { once: true });
          }
          return add.call(this, type, listener, options);
        };
      }
    };
    const conditions = { panel: '1', gestures: '1', controls: 'canvas' };
    await withPage(
      { mode: 'inner-canvas', ...conditions },
      async (page) => {
        const read = () =>
          page.evaluate(() => ({
            html: document.documentElement.style.cssText,
            body: document.body.style.cssText,
            children: [...document.body.children].map(({ id, tagName }) => id || tagName),
            range: document.scrollingElement.scrollHeight - window.innerHeight,
            listeners: { ...window.activeListeners },
          }));
        const states = { 'inner-canvas': await read() };
        for (let turn = 0; turn < 10; turn++) {
          for (const mode of ['window-canvas', 'inner-canvas']) {
            await page.getByLabel('모드').selectOption(mode);
            await page.waitForFunction((name) => window.scrollLab.conditions.mode === name, mode);
            const state = await read();
            states[mode] ??= state;
            assert.deepEqual(state, states[mode], `${mode} turn ${turn}`);
          }
        }
        assert.equal(states['inner-canvas'].range, 0);
        near(states['window-canvas'].range, 1200, 'range when on');
      },
      countListeners,
    );
  });

  test('a reload and a return open the scene where the document is', async () => {
    await withPage({ mode: 'window-canvas', at: 'middle' }, async (page) => {
      await scrollTo(page, 1000);
      await page.reload();
      const metrics = await settle(page);
      near(metrics.scrollTop, 600, 'scrollTop');
      near(metrics.drawnOffset, metrics.scrollTop, 'drawn offset');
      assert.ok(!(await column(page)).includes(PAGE_COLOR), 'the place is painted');

      // Safari on iOS brings a page back from its cache at the top. This browser keeps no such
      // cache, so the events stand in for it.
      await scrollTo(page, 1000);
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.scrollTo(0, 0);
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      const returned = await settle(page);
      near(returned.scrollTop, 1000, 'place after going back');
      near(returned.drawnOffset, 1000, 'drawing after going back');
    });
  });

  test('gestures on the canvas are each recognized once', async () => {
    await withPage({ mode: 'window-canvas', gestures: '1' }, async (page) => {
      const gestures = async () => (await settle(page)).gestures;
      const press = async (x, y, time = 0) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.waitForTimeout(time);
        await page.mouse.up();
      };
      await press(100, 100);
      await press(100, 400);
      await press(100, 164, 700);
      // Held too long for a tap, and too short a move for a drag.
      await press(100, 100, 700);
      let counts = await gestures();
      assert.deepEqual(
        [counts.taps, counts.listTaps, counts.longPresses, counts.drags],
        [1, 1, 1, 0],
      );

      await page.mouse.move(60, 228);
      await page.mouse.down();
      await page.mouse.move(130, 230, { steps: 7 });
      await page.mouse.up();
      counts = await gestures();
      assert.deepEqual([counts.drags, counts.dragged, counts.taps], [1, 70, 1]);

      const slider = await page.locator('[data-slider]').boundingBox();
      await page.mouse.move(slider.x + 20, slider.y + slider.height / 2);
      await page.mouse.down();
      await page.mouse.move(slider.x + 20, slider.y + slider.height, { steps: 5 });
      await page.mouse.up();
      counts = await gestures();
      assert.deepEqual([counts.slides, counts.slider], [1, 100]);
      assert.equal(counts.downs, counts.ups);
      assert.equal(counts.cancels, 0);

      const policy = (selector) =>
        page.locator(selector).evaluate((element) => getComputedStyle(element).touchAction);
      assert.equal(await policy('[data-gestures]'), 'pan-y');
      assert.equal(await policy('[data-slider]'), 'none');
    });
  });

  for (const layer of ['2d', 'webgl']) {
    test(`the pinned canvas stays in place while the document scrolls, layer=${layer}`, async () => {
      await withPage({ mode: 'pinned-canvas', at: 'middle', ruler: 1, layer }, async (page) => {
        const { scrollTop, surfaceTop, range } = await settle(page);
        assert.deepEqual([scrollTop, range], [20_000, 40_000]);
        near(surfaceTop, -120, 'surface top');
        // Goes on moving, so that the document does not rest and return in the meantime.
        const tops = await page.evaluate(async () => {
          const canvas = document.querySelector('.pinned');
          const tops = [];
          for (let step = 1; step <= 30; step++) {
            window.scrollBy(0, 37);
            await new Promise((resolve) => requestAnimationFrame(resolve));
            tops.push(canvas.getBoundingClientRect().top);
          }
          return tops;
        });
        for (const top of tops) near(top, -120, 'surface top while the document moves');
        // Beside the numbers, which HTML places a little differently.
        const [painted, fixed] = [await column(page, 8), await column(page, 52)];
        const shown = [3 * 48, 11 * 48];
        assert.ok(new Set(painted.slice(...shown)).size > 1, 'the ruler is there');
        assert.deepEqual(painted.slice(...shown), fixed.slice(...shown));
      });
    });
  }

  for (const mode of ['split-scroll', 'pinned-canvas']) {
    test(`${mode} keeps the place of the scene apart from the document`, async () => {
      await withPage({ mode }, async (page) => {
        const ROOM = 20_000;
        // Stands in for a finger. The browser does not scroll for it.
        const drag = (from, to) =>
          page.evaluate(
            async ([from, to]) => {
              const target = document.querySelector('canvas');
              const send = (type, y) => {
                const touch = { identifier: 1, target, clientX: 200, clientY: y };
                const event = new Event(type, { bubbles: true });
                const changedTouches = [touch];
                window.dispatchEvent(
                  Object.defineProperties(event, {
                    target: { value: target },
                    changedTouches: { value: changedTouches },
                    touches: { value: type === 'touchend' ? [] : changedTouches },
                  }),
                );
              };
              send('touchstart', from);
              for (let step = 1; step <= 10; step++) {
                send('touchmove', from + ((to - from) * step) / 10);
                await new Promise((resolve) => requestAnimationFrame(resolve));
              }
              // Held still, so that nothing coasts.
              await new Promise((resolve) => setTimeout(resolve, 120));
              send('touchend', to);
            },
            [from, to],
          );
        let metrics = await settle(page);
        assert.deepEqual([metrics.drawnOffset, metrics.scrollTop], [0, 0]);
        await drag(500, 200);
        metrics = await settle(page);
        // The part of the first move that decides the direction does not scroll.
        near(metrics.drawnOffset, 270, 'dragged scene');
        assert.equal(metrics.scrollTop, ROOM, 'the document has room both ways');
        assert.equal(metrics.topRequests, 0);

        // What a tap on the status bar does to the document.
        metrics = await scrollTo(page, 0);
        assert.deepEqual([metrics.drawnOffset, metrics.scrollTop], [0, 0]);
        assert.equal(metrics.topRequests, 1);
      });
    });
  }

  test('a drag moves the document only when the toolbar has to follow', async () => {
    await withPage({ mode: 'pinned-canvas', home: 'middle', at: 'middle' }, async (page) => {
      // This browser has no toolbar that collapses, so its height is set as if it had.
      const kept = await page.evaluate((height) => {
        const target = document.querySelector('canvas');
        const drag = (innerHeight, by) => {
          Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true });
          const send = (type, y) => {
            const touch = { identifier: 1, target, clientX: 200, clientY: y };
            const touches = type === 'touchend' ? [] : [touch];
            const event = new Event(type, { bubbles: true, cancelable: true });
            const values = { target, touches, changedTouches: [touch] };
            for (const [key, value] of Object.entries(values)) {
              Object.defineProperty(event, key, { value });
            }
            window.dispatchEvent(event);
            return event.defaultPrevented;
          };
          send('touchstart', 300);
          // The first move of a finger is small and may go the other way. It decides nothing.
          const astray = send('touchmove', 300 - Math.sign(by));
          const moves = [1, 2, 3].map((step) => send('touchmove', 300 + by * step));
          send('touchend', 300 + by * 3);
          return [astray, ...moves];
        };
        // The largest and the smallest viewport are both `height` here.
        return {
          expandedScrollingDown: drag(height - 40, -20),
          expandedScrollingUp: drag(height - 40, 20),
          collapsedScrollingDown: drag(height + 40, -20),
          collapsedScrollingUp: drag(height + 40, 20),
        };
      }, VIEWPORT.height);
      const moves = [false, false, false, false];
      const stays = [false, true, true, true];
      assert.deepEqual(kept, {
        expandedScrollingDown: moves,
        expandedScrollingUp: stays,
        collapsedScrollingDown: stays,
        collapsedScrollingUp: moves,
      });
    });
  });

  test('the document is stopped once when it goes on after the finger has lifted', async () => {
    await withPage({ mode: 'pinned-canvas', home: 'middle', at: 'middle' }, async (page) => {
      // How iOS coasts is not seen here, only that the page asks for the one move that ends it.
      const stops = await page.evaluate(async () => {
        const asked = [];
        document.scrollingElement.scrollTo = (options) => asked.push(options);
        const target = document.querySelector('canvas');
        const send = (type, y) => {
          const touch = { identifier: 1, target, clientX: 200, clientY: y };
          const touches = type === 'touchend' ? [] : [touch];
          const event = new Event(type, { bubbles: true });
          const values = { target, touches, changedTouches: [touch] };
          for (const [key, value] of Object.entries(values)) {
            Object.defineProperty(event, key, { value });
          }
          window.dispatchEvent(event);
        };
        const scroll = async (frames) => {
          for (let frame = 0; frame < frames; frame++) {
            window.scrollBy(0, 30);
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
        };
        send('touchstart', 500);
        send('touchmove', 400);
        await scroll(3);
        const dragging = asked.length;
        send('touchend', 400);
        await scroll(5);
        return { dragging, asked };
      });
      assert.equal(stops.dragging, 0, 'not while the finger is down');
      assert.equal(stops.asked.length, 1);
      assert.equal(stops.asked[0].behavior, 'smooth');
    });
  });

  for (const mode of ['split-scroll', 'pinned-canvas']) {
    test(`${mode} keeps the document off its top with home=middle`, async () => {
      const ROOM = 20_000;
      // Notes every place of the document that a frame could show.
      const watch = () => {
        window.places = [];
        const note = () => {
          if (document.querySelector('canvas')) window.places.push(window.scrollY);
          requestAnimationFrame(note);
        };
        requestAnimationFrame(note);
      };
      await withPage(
        { mode, home: 'middle' },
        async (page) => {
          for (const opened of ['first', 'reloaded']) {
            const { drawnOffset, scrollTop, topRequests } = await settle(page);
            assert.deepEqual([drawnOffset, scrollTop, topRequests], [0, ROOM, 0], opened);
            const places = await page.evaluate(() => [...new Set(window.places)]);
            assert.deepEqual(places, [ROOM], `${opened}: never shown at the top`);
            if (opened === 'first') await page.reload();
          }

          await page.evaluate(() => window.scrollLab.scrollTo(600));
          near((await settle(page)).drawnOffset, 600, 'moved scene');
          // What a tap on the status bar does to the document.
          for (const requests of [1, 2]) {
            const { drawnOffset, scrollTop, topRequests } = await scrollTo(page, 0);
            assert.deepEqual([drawnOffset, scrollTop, topRequests], [0, ROOM, requests]);
          }
        },
        watch,
      );
    });
  }

  test('the document bounces and reloads again once the ban is taken back', async () => {
    const conditions = { mode: 'pinned-canvas', home: 'middle', overscroll: 'none', panel: '1' };
    await withPage(conditions, async (page) => {
      const policy = () =>
        page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY);
      assert.equal(await policy(), 'none');
      await page.getByLabel('튕김·당겨 새로고침').selectOption('auto');
      await settle(page);
      assert.equal(await policy(), 'auto');
      assert.equal(new URL(page.url()).searchParams.get('overscroll'), null);
    });
  });

  test('the scrollbar of the browser is hidden only where it says nothing about the scene', async () => {
    const width = (page) =>
      page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth);
    await withPage({ mode: 'pinned-canvas', panel: '1' }, async (page) => {
      assert.equal(await width(page), 'none');
      await page.getByLabel('모드').selectOption('window-canvas');
      await settle(page);
      assert.equal(await width(page), 'auto');
      await page.getByLabel('모드').selectOption('split-scroll');
      await settle(page);
      assert.equal(await width(page), 'none');
    });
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
