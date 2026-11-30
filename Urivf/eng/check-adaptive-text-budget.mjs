// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import CanvasKitInit from 'canvaskit-wasm';
import { FoundationPlatform } from '@urivf/core/foundation/platform';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import { Text } from '@urivf/core/framework/widgets/basic';
import { PageController, PageView } from '@urivf/core/framework/widgets/page-view';
import { FrameworkRoot } from '@urivf/core/framework/widgets/root';
import { ImageService } from '@urivf/core/hosting/images';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { AppSession } from '@urivf/core/hosting/runtime';
import { textLimits } from '@urivf/core/ui/text';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { RenderResourceReceiver } from '../sdk/dist/backends/browser/render-worker-resources.js';
import { readWebRuntime } from '../sdk/tooling/contracts/src/web-runtime.mjs';

const root = new URL('../../', import.meta.url);
const { runtime } = readWebRuntime(fileURLToPath(root));
const wasmBinary = runtime.find(({ file }) => file.id === 'canvaskit.wasm').bytes;
const fontBytes = readFileSync(
  new URL('sample/urivf-testbed-app-3/assets/fonts/Roboto-regular.ttf', root),
);
const timeout = 1_200_000;
const base = textLimits.resources;
const reserve = textLimits.pageTransitionReserve;
const input = (font, text) => ({
  text,
  font,
  width: 300,
  fontSize: 14,
  locale: 'en-US',
  scale: 1,
  direction: 'ltr',
});
const countError = /Live paragraph producer budget exhausted/;
FoundationPlatform.configure({ kind: 'native', operatingSystem: 'ios' });

async function openLibrary(resources) {
  const ck = await CanvasKitInit({ wasmBinary });
  const library = new WebSkiaLibrary(
    ck,
    () => assert.fail('The text budget checks use CanvasKit without a surface'),
    { id: 'text-budget', generation: 1 },
  );
  library.bind(resources);
  return library;
}

function installFont(library, resources) {
  const font = resources.allocateId('font');
  resources.register({ ...font, kind: 'font' }, library.restoreFont(font, 'Roboto', fontBytes));
  return font;
}

test(
  'Paragraph caching adapts before the count cap and overlapping pages share a fixed reserve',
  { timeout },
  async () => {
    const resources = new ResourceRegistry();
    const library = await openLibrary(resources);
    const font = installFont(library, resources);
    const layout = (text, request) => library.layout(input(font, text), request);
    const cached = layout('Cached and retained by the recording');
    const recorded = resources.acquire([cached.resource]);
    resources.releaseProducer(cached.resource);
    try {
      const steady = layout('Steady');
      for (let index = 1; index < base - reserve; index++)
        resources.retainInitialProducer(steady.resource);
      assert(library.debugTextStats.cache.resident > 0);
      const visible = layout('Required while the cache shrinks');
      assert.equal(library.debugTextStats.cache.resident, 0);
      assert(resources.isRetained(cached.resource));
      resources.releaseProducer(visible.resource);
      for (let index = 0; index < reserve; index++)
        resources.retainInitialProducer(steady.resource);
      assert.equal(resources.accountedTotals.producers, base);
      assert.throws(() => layout('Outside a transition'), countError);

      const optional = resources.addOptionalResourceReclaimer(() =>
        resources.releaseProducer(steady.resource),
      );
      try {
        resources._withPageTransition(() => {
          const incoming = layout('Required while an optional child retires');
          assert.equal(resources.accountedTotals.producers, base);
          resources.releaseProducer(incoming.resource);
        });
      } finally {
        optional.dispose();
      }
      resources.retainInitialProducer(steady.resource);

      let overlap;
      resources._withPageTransition(() => {
        overlap = layout('Incoming page');
        for (let index = 1; index < reserve; index++)
          resources.retainInitialProducer(overlap.resource);
        assert.equal(resources.accountedTotals.producers, base + reserve);
        assert.throws(
          () => resources._withPageTransition(() => layout('Too many pages')),
          countError,
        );
      });
      assert.throws(() => layout('The transition scope has closed'), countError);
      const update = layout('Changed existing paragraph', { replacing: overlap });
      resources.releaseProducer(overlap.resource);
      resources.releaseProducer(update.resource);
      for (let index = 1; index < reserve; index++) resources.releaseProducer(overlap.resource);
      assert.equal(resources.accountedTotals.producers, base);
      assert.throws(() => layout('Still at the ordinary limit'), countError);
      for (let index = 0; index < base; index++) resources.releaseProducer(steady.resource);
      const recovered = layout('Available for cache reuse again');
      assert(library.debugTextStats.cache.resident > 0);
      resources.releaseProducer(recovered.resource);

      const wide = library.layout({ ...input(font, 'x'.repeat(textLimits.units)), width: 65536 });
      for (
        let index = textLimits.units;
        index < textLimits.producerUnits;
        index += textLimits.units
      )
        resources.retainInitialProducer(wide.resource);
      assert.throws(
        () => resources._withPageTransition(() => layout('Over the content limit')),
        /Live paragraph content budget exhausted/,
      );
    } finally {
      recorded.returnBy('caller');
      resources.dispose();
      await library.dispose();
    }
  },
);

test(
  'PageView releases its extra live paragraph slot once both pages stop overlapping',
  { timeout },
  async () => {
    const controller = new PageController();
    const frames = new Set();
    let now = 0;
    const session = new AppSession(
      {
        id: 'text-budget',
        createView: (context) =>
          new FrameworkRoot(context, {
            id: 'text-budget',
            accessibilityEnabled: false,
            createRoot: () =>
              new Directionality(
                'ltr',
                new PageView({
                  controller,
                  children: [new Text('January'), new Text('February')],
                }),
              ),
          }),
      },
      {
        request(callback) {
          frames.add(callback);
          return { dispose: () => frames.delete(callback) };
        },
      },
    );
    const resources = session.resources;
    const library = await openLibrary(resources);
    const images = new ImageService(resources, {}, session.clock, { now: () => now });
    try {
      const font = installFont(library, resources);
      const background = library.layout(input(font, 'Background text'));
      for (let index = 1; index < base - 1; index++)
        resources.retainInitialProducer(background.resource);
      let drawn = 0;
      const view = session.attach({
        id: 'text-budget',
        generation: 1,
        ownership: 'borrowed',
        renderer: {
          capabilities: { admission: 'bounded', notifications: 'unavailable' },
          canBuildFrame: () => true,
          updateMetrics() {},
          submit(frame, lease) {
            drawn++;
            lease.transfer();
            lease.returnBy('renderer');
            return { status: 'accepted', submission: frame.token.sequence };
          },
          dispose() {},
        },
        metrics: {
          logicalWidth: 300,
          logicalHeight: 150,
          physicalWidth: 300,
          physicalHeight: 150,
          scale: 1,
          viewportGeneration: 1,
          rendererGeneration: 1,
          nativeContextGeneration: null,
          nativeSurfaceGeneration: null,
        },
        services: {
          clock: { now: () => now },
          assets: new Map(),
          defaultFont: font,
          text: library,
          images,
          semantics: { capability: 'unavailable' },
        },
        onError(error) {
          throw error;
        },
      });
      const draw = () => {
        now += 16;
        view.requestFrame();
        const batch = [...frames];
        for (const frame of batch)
          if (frames.delete(frame))
            frame({ tick: now, dispatch: now, queueDelay: 0, clockUncertainty: 0 });
      };
      draw();
      assert.equal(resources.accountedTotals.producers, base);
      controller.position.jumpToWithoutSettling(150);
      draw();
      assert.equal(resources.accountedTotals.producers, base + 1);
      controller.jumpToPage(1);
      draw();
      assert.equal(resources.accountedTotals.producers, base);
      assert(drawn >= 3);
    } finally {
      await session.dispose();
      await images.dispose();
      controller.dispose();
      await library.dispose();
    }
  },
);

test(
  'Worker registrations use retained paragraph slots through frame retirement',
  { timeout },
  async () => {
    const resources = new ResourceRegistry();
    const library = await openLibrary(resources);
    try {
      const worker = new RenderResourceReceiver(library, resources);
      worker.registerBatch([
        { id: 1, generation: 1, kind: 'font', family: 'Roboto', bytes: fontBytes },
      ]);
      const batch = Array.from({ length: base + 2 }, (_, index) => ({
        id: index + 2,
        generation: 1,
        kind: 'paragraph',
        input: input({ id: '1', generation: 1 }, `Paragraph ${index}`),
        fonts: [{ id: 1, generation: 1 }],
      }));
      worker.registerBatch(batch);
      assert.equal(resources.accountedTotals.producers, 0);
      assert.equal(resources.accountedTotals.resident, batch.length);
      const first = worker.resolve(2, 1, 'paragraph');
      const frame = resources.acquire([first]);
      worker.release(batch[0]);
      assert(resources.isRetained(first));
      frame.returnBy('caller');
      assert.equal(resources.isRetained(first), false);
      for (const record of batch.slice(1)) worker.release(record);
      worker.release({ id: 1, generation: 1 });
      assert.equal(resources.accountedTotals.resident, 0);
      assert.equal(worker.resourceBytes, 0);
    } finally {
      resources.dispose();
      await library.dispose();
    }
  },
);
