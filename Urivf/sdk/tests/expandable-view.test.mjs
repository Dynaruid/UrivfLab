// SPDX-License-Identifier: BSD-3-Clause
// The document of an expanded view moves only for the toolbar, and the app keeps its finger.
// WebKit on a computer has no toolbar that collapses, so its heights are made up here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';
import { build } from 'vite';
import { removeDirectory } from '../tooling/cli/src/publication.mjs';

const timeout = 1_200_000;
const HOME = 20_000;
const BLEED = 120;
/** The viewport of the browser here is as high as it is with the toolbar collapsed. */
const COLLAPSED = 754;
const EXPANDED = 714;
const temporary = fs.realpathSync(os.tmpdir());
let directory, browser, script;

before(async () => {
  directory = fs.mkdtempSync(path.join(temporary, 'urivf-expandable-view-'));
  const source = (name) =>
    JSON.stringify(
      fileURLToPath(new URL('../dist/backends/browser/' + name, import.meta.url)).replaceAll(
        '\\',
        '/',
      ),
    );
  const entry = path.join(directory, 'fixture.mjs');
  fs.writeFileSync(
    entry,
    `import { createExpandableView } from ${source('expandable-view.js')};
import { createBrowserEnvironment } from ${source('environment.js')};
import { bindCanvasInput } from ${source('input.js')};
window.sdk = { createExpandableView, createBrowserEnvironment, bindCanvasInput };`,
  );
  await build({
    root: directory,
    configFile: false,
    logLevel: 'error',
    build: { lib: { entry, formats: ['es'], fileName: 'fixture' }, minify: false },
  });
  script = fs.readFileSync(path.join(directory, 'dist', 'fixture.mjs'), 'utf8');
  browser = await webkit.launch({ headless: true });
});
after(async () => {
  try {
    await browser?.close();
  } finally {
    removeDirectory(directory, temporary);
  }
});

/** Runs in the page. Opens a view like ApplicationSurface does, with a list all over it. */
function open() {
  const room = document.getElementById('app');
  const view = room.firstElementChild;
  const [container, field] = view.children;
  const canvas = container.firstElementChild;
  // An event made here has no pointer that could be captured.
  canvas.setPointerCapture = canvas.releasePointerCapture = () => {};
  canvas.hasPointerCapture = () => false;
  const expandable = window.sdk.createExpandableView(view);
  const sent = [];
  const app = { scrolls: true, taps: 0 };
  expandable.onStatusBarTap = () => app.taps++;
  const environment = window.sdk.createBrowserEnvironment(() => container, undefined, expandable);
  const stop = window.sdk.bindCanvasInput(
    canvas,
    {
      currentMetrics: {
        logicalWidth: container.clientWidth,
        logicalHeight: container.clientHeight,
        viewportGeneration: 1,
      },
      dispatchPointer: ({ kind, pointer, x, y }) =>
        sent.push([kind, pointer, Math.round(x), Math.round(y)].join(' ')),
      scrollsPage: () => app.scrolls,
      dispatchKeyboardFocusGained() {},
      dispatchKeyboardFocusLost() {},
    },
    { expandable, readBounds: () => expandable.bounds(container), keySurface: view },
  );
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const down = new Map();
  const touch = (type, id, x, y) => {
    const point = { identifier: id, target: canvas, clientX: x, clientY: y };
    if (type === 'touchend' || type === 'touchcancel') down.delete(id);
    else down.set(id, point);
    const event = new Event(type, { bubbles: true, cancelable: !app.taken });
    Object.defineProperty(event, 'touches', { value: [...down.values()] });
    Object.defineProperty(event, 'changedTouches', { value: [point] });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const pointer = (type, id, x, y) =>
    canvas.dispatchEvent(
      new PointerEvent(type, {
        pointerId: id,
        pointerType: 'touch',
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        buttons: type === 'pointerup' ? 0 : 1,
      }),
    );
  window.lab = {
    app,
    canvas,
    view,
    room,
    field,
    expandable,
    sent,
    frame,
    wait,
    pointer,
    /** Whether the page kept each event from the browser. WebKit sends the pointer first. */
    finger: {
      down: (x, y, id = 1) => (pointer('pointerdown', id, x, y), touch('touchstart', id, x, y)),
      move: (x, y, id = 1) => (
        app.taken || pointer('pointermove', id, x, y),
        touch('touchmove', id, x, y)
      ),
      up: (x, y, id = 1) => (
        app.taken || pointer('pointerup', id, x, y),
        touch('touchend', id, x, y)
      ),
      cancel: (x, y, id = 1) => touch('touchcancel', id, x, y),
      /** The browser scrolls with the finger from here on. */
      take(id = 1) {
        app.taken = true;
        pointer('pointercancel', id, 0, 0);
        canvas.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: id }));
      },
    },
    environment: () => environment.read(),
    top: () => Math.round(canvas.getBoundingClientRect().top),
    scrollTop: () => document.scrollingElement.scrollTop,
    forget: (id) => down.delete(id),
    /** Until the document rests and the browser no longer moves it by itself. */
    rest: () => wait(1300),
    close() {
      stop();
      environment.dispose();
      expandable.dispose();
    },
  };
}

async function withPage(
  run,
  { platform = 'iPhone', pins = true, toolbar = true, units = null, userAgent } = {},
) {
  const context = await browser.newContext({ viewport: { width: 402, height: 754 }, userAgent });
  try {
    const page = await context.newPage();
    await page.addInitScript(
      ({ platform, pins, toolbar, units, EXPANDED }) => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => platform });
        const supports = CSS.supports.bind(CSS);
        CSS.supports = (...query) =>
          query[1] === 'grid-lanes' ? pins : query.length ? supports(...query) : false;
        if (!toolbar) return;
        const { get } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
          get() {
            const { height } = this.style;
            if (window.units && /^100[ls]vh$/.test(height)) return window.units;
            return height === '100svh' ? EXPANDED : get.call(this);
          },
        });
        window.units = units;
        window.setToolbar = (height) => {
          Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
          window.dispatchEvent(new Event('resize'));
        };
        window.setToolbar(EXPANDED);
      },
      { platform, pins, toolbar, units, EXPANDED },
    );
    // A document that is not on a server has no history to keep.
    await page.route('http://app.test/', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><style>
html, body, #app { margin: 0; height: 100%; overflow: hidden }
</style></head><body><div id="app"><div style="position:relative;width:100%;height:100%"
><div style="width:100%;height:100%"><canvas style="width:100%;height:100%;display:block"
></canvas></div><input style="position:absolute;left:0;top:0"></div></div></body></html>`,
      }),
    );
    await page.goto('http://app.test/');
    await page.addScriptTag({ content: script, type: 'module' });
    await page.waitForFunction(() => !!window.sdk);
    await run(page);
  } finally {
    await context.close();
  }
}

for (const pins of [true, false])
  test(
    `a ${pins ? 'pinned' : 'fixed'} view stays in place while the document scrolls`,
    { timeout },
    async () => {
      await withPage(
        async (page) => {
          await page.evaluate(open);
          const result = await page.evaluate(async () => {
            const { lab } = window;
            await lab.frame();
            await lab.frame();
            const tops = [lab.top()];
            for (const by of [-3000, 700, 5000]) {
              window.scrollBy({ top: by, behavior: 'instant' });
              await lab.frame();
              await lab.frame();
              tops.push(lab.top());
            }
            const moved = lab.scrollTop();
            await lab.rest();
            const { top, width, height } = lab.expandable.bounds(lab.canvas);
            return {
              role: lab.view.dataset.urivfExpand,
              moved,
              tops,
              rested: lab.scrollTop(),
              bounds: [top, width, height],
              taps: lab.app.taps,
              environment: lab.environment(),
              touchAction: getComputedStyle(lab.canvas).touchAction,
            };
          });
          assert.equal(result.role, pins ? 'pinned' : 'fixed');
          assert.equal(result.moved, HOME + 2700);
          assert.deepEqual(result.tops, [-BLEED, -BLEED, -BLEED, -BLEED]);
          assert.equal(result.rested, HOME, 'it has room both ways again');
          assert.deepEqual(result.bounds, [-BLEED, 402, COLLAPSED + 2 * BLEED]);
          assert.equal(result.taps, 0, 'the page opened a moment ago');
          assert.equal(result.touchAction, 'pan-y');
          const { safeArea, keyboardInset } = result.environment;
          assert.deepEqual([safeArea.top, safeArea.bottom], [BLEED, COLLAPSED + BLEED - EXPANDED]);
          assert.equal(keyboardInset, 0, 'the toolbar is no keyboard');
        },
        { pins },
      );
    },
  );

test('a keyboard counts while a field has the focus', { timeout }, async () => {
  await withPage(async (page) => {
    await page.evaluate(open);
    const read = (height, offsetTop, scale = 1) =>
      page.evaluate(
        ([height, offsetTop, scale]) => {
          for (const [name, value] of Object.entries({ height, offsetTop, scale }))
            Object.defineProperty(visualViewport, name, { value, configurable: true });
          const { safeArea, keyboardInset } = window.lab.environment();
          return [safeArea.top, keyboardInset];
        },
        [height, offsetTop, scale],
      );
    const bottom = COLLAPSED + BLEED;
    assert.deepEqual(await read(384, 0), [BLEED, 0]);
    await page.evaluate(() => window.lab.field.focus());
    assert.deepEqual(await read(384, 0), [BLEED, bottom - 384]);
    // The page moved up to show the field, and the bar of the app moves down with what is seen.
    assert.deepEqual(await read(384, 90), [BLEED + 90, bottom - 384 - 90]);
    assert.deepEqual(await read(384, 90, 2), [BLEED, 0], 'a zoomed page');
    assert.deepEqual(await read(COLLAPSED, 0), [BLEED, 0], 'a hardware keyboard');
  });
});

test('the document moves only when the toolbar has to follow a list', { timeout }, async () => {
  await withPage(async (page) => {
    await page.evaluate(open);
    const kept = await page.evaluate(
      ([EXPANDED, COLLAPSED]) => {
        const { app, finger } = window.lab;
        const drag = (height, by, scrolls = true) => {
          window.setToolbar(height);
          app.scrolls = scrolls;
          const events = [finger.down(200, 300)];
          // The first move of a finger is small and may go the other way. It decides nothing.
          events.push(finger.move(200, 300 - Math.sign(by)));
          for (const step of [1, 2, 3]) events.push(finger.move(200, 300 + by * step));
          events.push(finger.up(200, 300 + by * 3));
          return events.map(Number).join('');
        };
        const turned = () => {
          window.setToolbar(EXPANDED);
          app.scrolls = true;
          const events = [finger.down(200, 300), finger.move(200, 290)];
          // A long press or another gesture has won the finger.
          app.scrolls = false;
          events.push(finger.move(200, 280), finger.up(200, 280));
          return events.map(Number).join('');
        };
        return {
          expandedDown: drag(EXPANDED, -20),
          expandedUp: drag(EXPANDED, 20),
          collapsedDown: drag(COLLAPSED, -20),
          collapsedUp: drag(COLLAPSED, 20),
          noList: drag(EXPANDED, -20, false),
          turned: turned(),
        };
      },
      [EXPANDED, COLLAPSED],
    );
    // touchstart, a small move, three moves, touchend. 1 was kept from the browser. The end
    // always is, since mouse events would follow a touch that began without that.
    const [moves, stays] = ['000001', '001111'];
    assert.deepEqual(kept, {
      expandedDown: moves,
      expandedUp: stays,
      collapsedDown: stays,
      collapsedUp: moves,
      noList: '100000',
      turned: '0011',
    });
  });
});

const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1';
for (const [name, units, bleeds] of [
  ['as high as the screen', 874, 1],
  ['as high as the viewport', EXPANDED, 2],
])
  test(`a page whose units are ${name} learns from its toolbar`, { timeout }, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(open);
        const result = await page.evaluate(
          ([EXPANDED, COLLAPSED]) => {
            const { lab } = window;
            const moves = (height, by) => {
              window.setToolbar(height);
              lab.finger.down(200, 300);
              const kept = lab.finger.move(200, 300 + by);
              lab.finger.up(200, 300 + by);
              return !kept;
            };
            return {
              height: lab.view.offsetHeight,
              // Nothing is known before the toolbar has changed once.
              first: [moves(EXPANDED, -20), moves(EXPANDED, 20)],
              collapsed: [moves(COLLAPSED, -20), moves(COLLAPSED, 20)],
              expanded: [moves(EXPANDED, -20), moves(EXPANDED, 20)],
            };
          },
          [EXPANDED, COLLAPSED],
        );
        assert.deepEqual(result, {
          // The screen reaches behind the toolbar by itself.
          height: COLLAPSED + bleeds * BLEED,
          first: [true, true],
          collapsed: [false, true],
          expanded: [true, false],
        });
        // The units come right.
        await page.evaluate(() => (window.units = null));
        await page.setViewportSize({ width: 402, height: COLLAPSED + 10 });
        await page.waitForFunction(
          (height) => window.lab.view.offsetHeight === height,
          COLLAPSED + 10 + 2 * BLEED,
          { timeout: 10_000 },
        );
      },
      { units, userAgent: SAFARI },
    );
  });

test('a finger the browser takes stays the same pointer for the app', { timeout }, async () => {
  await withPage(async (page) => {
    await page.evaluate(open);
    const sent = await page.evaluate(() => {
      const { app, finger, sent } = window.lab;
      const run = (steps) => {
        sent.length = 0;
        app.taken = false;
        steps();
        return [...sent];
      };
      return {
        lifted: run(() => {
          finger.down(200, 300);
          finger.move(200, 290);
          finger.take();
          finger.move(200, 260);
          finger.move(200, 220);
          finger.up(200, 220);
          // The next one is an ordinary touch again.
          app.taken = false;
          finger.down(100, 100, 2);
          finger.up(100, 100, 2);
        }),
        canceled: run(() => {
          finger.down(200, 300, 3);
          finger.take(3);
          finger.move(200, 260, 3);
          finger.cancel(200, 260, 3);
        }),
        // A second finger comes and goes while the first one scrolls.
        second: run(() => {
          finger.down(200, 300, 4);
          finger.take(4);
          finger.move(200, 260, 4);
          finger.down(100, 300, 5);
          finger.cancel(100, 300, 5);
          finger.move(200, 240, 4);
          finger.up(200, 240, 4);
        }),
        // Another app came to the front and took the end of the touch with it.
        lost: run(() => {
          finger.down(200, 300, 6);
          finger.take(6);
          window.dispatchEvent(new Event('blur'));
          app.taken = false;
          window.lab.forget(6);
          finger.down(200, 300, 7);
          finger.up(200, 300, 7);
        }),
        refused: run(() => {
          app.scrolls = false;
          finger.down(200, 300, 8);
          finger.take(8);
          finger.move(200, 260, 8);
          finger.up(200, 260, 8);
          app.scrolls = true;
        }),
      };
    });
    const y = (clientY) => clientY + BLEED;
    assert.deepEqual(sent, {
      lifted: [
        `down 1 200 ${y(300)}`,
        `move 1 200 ${y(290)}`,
        `move 1 200 ${y(260)}`,
        `move 1 200 ${y(220)}`,
        `up 1 200 ${y(220)}`,
        `down 2 100 ${y(100)}`,
        `up 2 100 ${y(100)}`,
      ],
      canceled: [`down 3 200 ${y(300)}`, `move 3 200 ${y(260)}`, `cancel 3 200 ${y(260)}`],
      second: [
        `down 4 200 ${y(300)}`,
        `move 4 200 ${y(260)}`,
        `down 5 100 ${y(300)}`,
        `move 4 200 ${y(240)}`,
        `up 4 200 ${y(240)}`,
      ],
      lost: [`down 6 200 ${y(300)}`, `down 7 200 ${y(300)}`, 'cancel 6 0 0', `up 7 200 ${y(300)}`],
      refused: [`down 8 200 ${y(300)}`, `cancel 8 0 ${y(0)}`],
    });
  });
});

test('the document is stopped once when it goes on without the finger', { timeout }, async () => {
  await withPage(async (page) => {
    await page.evaluate(open);
    // How iOS coasts is not seen here, only that the page asks for the one move that ends it.
    const stops = await page.evaluate(async () => {
      const { app, field, finger, frame, rest, scrollTop, wait } = window.lab;
      const asked = [];
      const scrollTo = window.scrollTo.bind(window);
      window.scrollTo = (options) =>
        options.behavior === 'smooth' ? asked.push(options.top - scrollTop()) : scrollTo(options);
      const scroll = async (by, frames) => {
        for (let index = 0; index < frames; index++) {
          window.scrollBy({ top: by, behavior: 'instant' });
          await frame();
        }
      };
      const result = {};
      const lift = async (name, go) => {
        asked.length = app.taps = 0;
        finger.down(200, 500);
        finger.move(200, 400);
        await scroll(30, 3);
        const dragging = asked.length;
        finger.up(200, 400);
        await go();
        await rest();
        result[name] = { dragging, asked: [...asked], taps: app.taps, rested: scrollTop() };
      };
      await rest();
      await lift('at once', () => scroll(30, 5));
      // A page that is busy hears of it after it has taken the document back.
      const late = (by, frames) => async () => {
        await wait(600);
        await scroll(by, frames);
      };
      await lift('late', late(30, 5));
      await lift('late and up', late(-30, 5));
      await lift('tap on the status bar', late(-1200, 1));
      await lift('field takes the focus', async () => {
        field.focus();
        await scroll(30, 5);
      });
      return result;
    });
    // Nothing is asked for while the finger is down.
    const expected = (asked, taps = 0) => ({ dragging: 0, asked, taps, rested: HOME });
    assert.deepEqual(stops, {
      'at once': expected([1]),
      late: expected([1]),
      'late and up': expected([-1]),
      'tap on the status bar': expected([-1], 1),
      'field takes the focus': expected([]),
    });
  });
});

test('only a long move up without a touch is a tap on the status bar', { timeout }, async () => {
  await withPage(async (page) => {
    await page.evaluate(open);
    const taps = await page.evaluate(async () => {
      const { lab } = window;
      const result = {};
      const move = async (name, run) => {
        await lab.rest();
        lab.app.taps = 0;
        await run();
        await lab.frame();
        await lab.frame();
        result[name] = [lab.app.taps, lab.view.dataset.urivfExpand];
      };
      const by = (top) => window.scrollBy({ top, behavior: 'instant' });
      const tap = (name, prepare = () => {}) => move(name, () => (prepare(), by(-1200)));
      await tap('tap');
      await tap('again');
      await move('tap in short steps', async () => {
        for (let step = 0; step < 3; step++) {
          by(-400);
          await lab.frame();
          await lab.frame();
        }
      });
      // As for a screen reader, which shows what it reads without the focus or a touch.
      const node = document.createElement('div');
      node.style.cssText = 'position:absolute;top:0;width:100%;height:40px';
      lab.view.append(node);
      await move('a pixel', () => by(-1));
      await move('shows the top of the view', () => node.scrollIntoView({ block: 'nearest' }));
      await move('and at the end of the screen', () => node.scrollIntoView({ block: 'end' }));
      await move('a page up', () => by(-window.innerHeight));
      node.remove();
      await tap('field takes the focus', () => lab.field.focus());
      await tap('keyboard closes', () => lab.field.blur());
      await tap('page comes back', () => window.dispatchEvent(new Event('pageshow')));
      await tap('wheel', () => lab.canvas.dispatchEvent(new Event('wheel', { bubbles: true })));
      await tap('key', () => lab.view.dispatchEvent(new Event('keydown', { bubbles: true })));
      await lab.rest();
      return { ...result, rested: [lab.scrollTop(), lab.view.dataset.urivfExpand] };
    });
    // The document moves too fast for a pinned view, which is held in place until it rests.
    assert.deepEqual(taps, {
      tap: [1, 'fixed'],
      again: [1, 'fixed'],
      'tap in short steps': [1, 'fixed'],
      'a pixel': [0, 'pinned'],
      'shows the top of the view': [0, 'pinned'],
      'and at the end of the screen': [0, 'fixed'],
      'a page up': [0, 'fixed'],
      'field takes the focus': [0, 'pinned'],
      'keyboard closes': [0, 'pinned'],
      'page comes back': [0, 'pinned'],
      wheel: [0, 'pinned'],
      key: [0, 'pinned'],
      rested: [HOME, 'pinned'],
    });
  });
});

test('closing takes everything back, as often as the view opens', { timeout }, async () => {
  await withPage(async (page) => {
    const read = () =>
      page.evaluate(() => ({
        attributes: [
          document.documentElement,
          document.body,
          ...document.body.querySelectorAll('*'),
        ]
          .map((element) => element.outerHTML.slice(0, element.outerHTML.indexOf('>')))
          .filter((tag) => !tag.startsWith('<script')),
        height: document.documentElement.scrollHeight,
        overscroll: getComputedStyle(document.documentElement).overscrollBehaviorY,
        sheets: document.adoptedStyleSheets.length,
        restoration: history.scrollRestoration,
        scrollTop: document.scrollingElement.scrollTop,
      }));
    const original = await read();
    const clean = { ...original, attributes: undefined };
    for (let time = 0; time < 3; time++) {
      await page.evaluate(open);
      const opened = await read();
      assert.equal(opened.sheets, original.sheets + 1);
      assert.equal(opened.restoration, 'manual');
      assert.equal(opened.scrollTop, HOME);
      await page.evaluate(() => window.lab.close());
      const closed = await read();
      assert.deepEqual({ ...closed, attributes: undefined }, clean);
      assert.equal(closed.attributes.length, original.attributes.length, 'no element is left');
      assert.ok(!closed.attributes.join().includes('data-urivf-expand'));
    }
    const late = await page.evaluate(async () => {
      const { lab } = window;
      lab.app.taps = 0;
      window.scrollBy({ top: -50, behavior: 'instant' });
      const kept = [lab.finger.down(200, 300), lab.finger.move(200, 200)];
      await lab.rest();
      return { taps: lab.app.taps, kept };
    });
    assert.deepEqual(late, { taps: 0, kept: [false, false] }, 'no listener is left');
  });
});

for (const [name, options] of [
  ['on a computer', { platform: 'MacIntel' }],
  ['without a toolbar that collapses', { toolbar: false }],
  // The user agent of a web view in an app names no version of Safari.
  [
    'in an app that shows the page',
    { toolbar: false, userAgent: SAFARI.replace(/ Version\S+| Safari\S+/g, '') },
  ],
])
  test(`nothing changes ${name}`, { timeout }, async () => {
    await withPage(async (page) => {
      const before = await page.evaluate(() => document.documentElement.getAttributeNames());
      await page.evaluate(open);
      const result = await page.evaluate(() => ({
        active: window.lab.expandable.active,
        names: document.documentElement.getAttributeNames(),
        sheets: document.adoptedStyleSheets.length,
        top: window.lab.top(),
        touchAction: window.lab.canvas.style.touchAction,
        applied: getComputedStyle(window.lab.canvas).touchAction,
        scrollable: document.documentElement.scrollHeight > innerHeight + 40,
        safeArea: window.lab.environment().safeArea.top,
      }));
      assert.deepEqual(result, {
        active: false,
        names: before,
        sheets: 0,
        top: 0,
        touchAction: 'none',
        applied: 'none',
        scrollable: false,
        safeArea: 0,
      });
    }, options);
  });
