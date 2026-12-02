// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createServer } from 'node:http';
import CanvasKitInit from 'canvaskit-wasm';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { Canvas } from '@urivf/core/ui/canvas';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { SceneBuilder } from '@urivf/core/ui/scene';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { WebSkiaReplay } from '../skia/packages/web/dist/replay.js';
import { createRuntimeShaderCache } from '../skia/packages/web/dist/paint-effects.js';
import { readWebRuntime } from '../sdk/tooling/contracts/src/web-runtime.mjs';
import { prepareCanvasKit } from '../sdk/dist/backends/browser/canvaskit.js';
import {
  instantiateCanvasKit,
  readCanvasKit,
} from '../sdk/dist/backends/browser/canvaskit-loader.js';

test(
  'CanvasKit prepares one verified copy and retries a failed preparation',
  { timeout: 1_200_000 },
  async () => {
    const { runtime, manifest } = readWebRuntime(fileURLToPath(new URL('../../', import.meta.url)));
    let corrupt = true;
    const requests = new Map();
    const server = createServer((request, response) => {
      const id = request.url.slice(1);
      requests.set(id, (requests.get(id) ?? 0) + 1);
      const artifact = runtime.find(({ file }) => file.id === id);
      if (!artifact) return response.writeHead(404).end();
      response.end(corrupt && id === 'canvaskit.wasm' ? 'corrupted' : artifact.bytes);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const root = new URL(`http://127.0.0.1:${server.address().port}/`);
      await assert.rejects(
        prepareCanvasKit(root, manifest),
        /CanvasKit artifact size\/hash mismatch/,
      );
      assert.deepEqual([...requests.values()], [1, 1]);
      corrupt = false;
      const [main, worker] = await Promise.all([
        prepareCanvasKit(root, manifest),
        prepareCanvasKit(root, { ...manifest, files: [...manifest.files].reverse() }),
      ]);
      assert.equal(main, worker);
      assert.equal(main.script.type, 'text/javascript');
      assert.equal(main.wasm.type, 'application/wasm');
      const nextRelease = {
        ...manifest,
        files: manifest.files.map((file) => ({ ...file, sha256: '0'.repeat(64) })),
      };
      await assert.rejects(prepareCanvasKit(root, nextRelease), /require page reload/);
      assert.deepEqual([...requests.values()], [2, 2]);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

test(
  'a rejected shared heap retries the verified compatible CanvasKit pair',
  { timeout: 1_200_000 },
  async (t) => {
    const { runtime, manifest } = readWebRuntime(fileURLToPath(new URL('../../', import.meta.url)));
    const root = new URL('http://localhost/runtime/');
    const originalFetch = globalThis.fetch;
    const flags = ['isSecureContext', 'crossOriginIsolated'];
    const previous = flags.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    try {
      for (const name of flags)
        Object.defineProperty(globalThis, name, { configurable: true, value: true });
      t.mock.method(globalThis, 'fetch', (input, options) => {
        const file = runtime.find(({ file }) => new URL(file.path, root).href === String(input));
        return file ? Promise.resolve(new Response(file.bytes)) : originalFetch(input, options);
      });
      const assets = await readCanvasKit(root, manifest, 'test');
      assert.ok(assets.shared);
      assert.ok(WebAssembly.validate(await assets.shared.wasm.arrayBuffer()));
      await assert.rejects(
        readCanvasKit(
          root,
          {
            ...manifest,
            sharedMemory: { ...manifest.sharedMemory, wasmSha256: '0'.repeat(64) },
          },
          'test',
        ),
        /shared module hash mismatch/,
      );
      const attempts = [];
      const runtimeStub = {
        ParagraphBuilder: { MakeFromFontCollection() {} },
        TypefaceFontProvider: { Make() {} },
        PictureRecorder() {},
      };
      const value = await instantiateCanvasKit(
        assets,
        async (script) =>
          (fetchModule) =>
          async ({ locateFile }) => {
            const module = await (await fetchModule(locateFile('canvaskit.wasm'))).arrayBuffer();
            const shared = script === assets.shared.script;
            assert.deepEqual(
              module,
              await (shared ? assets.shared.wasm : assets.wasm).arrayBuffer(),
            );
            attempts.push(shared ? 'shared' : 'compatible');
            if (shared) throw new RangeError('shared heap unavailable');
            return runtimeStub;
          },
      );
      assert.equal(value, runtimeStub);
      assert.deepEqual(attempts, ['shared', 'compatible']);
    } finally {
      for (const [index, name] of flags.entries()) {
        if (previous[index]) Object.defineProperty(globalThis, name, previous[index]);
        else delete globalThis[name];
      }
    }
  },
);

test(
  'CanvasKit uses one prepared paint per command inside nested effect surfaces',
  { timeout: 1_200_000 },
  async () => {
    const { runtime } = readWebRuntime(fileURLToPath(new URL('../../', import.meta.url)));
    const ck = await CanvasKitInit({
      wasmBinary: runtime.find(({ file }) => file.id === 'canvaskit.wasm').bytes,
    });
    const programs = createRuntimeShaderCache(ck);
    const replay = new WebSkiaReplay(ck, { image: () => undefined }, programs);
    const configure = replay.configurePaint.bind(replay);
    const color = 0xff126abd;
    let childPaints = 0,
      prepared = 0,
      released = 0;
    replay.configurePaint = (paint, value, own) => {
      if (value.color === color) childPaints++;
      prepared++;
      const remove = paint.delete.bind(paint);
      paint.delete = () => {
        released++;
        remove();
      };
      return configure(paint, value, own);
    };
    const bounds = { x: 0, y: 0, width: 12, height: 12 };
    const identity = ImageFilter.shader(
      {
        source: 'uniform shader source; half4 main(float2 p) { return source.eval(p); }',
        uniforms: [],
      },
      { bounds },
    );
    const draw = (depth, { fallback = false, missingImage = false, invalidChild = false } = {}) => {
      const surface = ck.MakeSurface(16, 16);
      assert.ok(surface);
      const target = surface.getCanvas();
      const recorder = new Canvas();
      try {
        // The effect's child surface inherits the transform and has its own save stack.
        recorder.translate(2, 2);
        for (let layer = 0; layer < depth; layer++)
          recorder.saveLayer(null, new Paint({ imageFilter: identity }));
        recorder.drawRect({ x: 1, y: 2, width: 7, height: 6 }, new Paint({ color }));
        for (let layer = 0; layer < depth; layer++) recorder.restore();
        const commands = [...recorder.commands];
        if (missingImage)
          commands.splice(2, 0, {
            op: 'image',
            resource: { id: 'missing', generation: 1 },
            rect: bounds,
          });
        if (invalidChild) commands.splice(3, 0, { op: 'unknown' });
        if (fallback) surface.makeSurface = () => null;
        const saveCount = target.getSaveCount();
        childPaints = prepared = released = 0;
        const render = () => replay.draw(target, { commands }, 1, commands, surface);
        if (missingImage) assert.throws(render, /Web image retired/);
        else if (invalidChild) assert.throws(render, /Unsupported Web paint command/);
        else render();
        assert.equal(target.getSaveCount(), saveCount);
        assert.equal(released, prepared);
        assert.equal(childPaints, 1);
        return target.readPixels(0, 0, {
          width: 16,
          height: 16,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Unpremul,
          colorSpace: ck.ColorSpace.SRGB,
        });
      } finally {
        recorder.dispose();
        surface.dispose();
      }
    };
    try {
      const reference = draw(0);
      assert.ok(reference.some((value) => value !== 0));
      assert.deepEqual(draw(1), reference);
      assert.deepEqual(draw(2), reference);
      assert.deepEqual(draw(2, { fallback: true }), reference);
      assert.ok(draw(2, { missingImage: true }).every((value) => value === 0));
      assert.ok(draw(2, { invalidChild: true }).every((value) => value === 0));
    } finally {
      replay.dispose();
      programs.dispose();
    }
  },
);

test(
  'CanvasKit fades a clipped, retained backdrop and its foreground together',
  { timeout: 1_200_000 },
  async () => {
    const { runtime } = readWebRuntime(fileURLToPath(new URL('../../', import.meta.url)));
    const ck = await CanvasKitInit({
      wasmBinary: runtime.find(({ file }) => file.id === 'canvaskit.wasm').bytes,
    });
    const width = 96,
      height = 72;
    const rect = (x, y, width, height, color) => ({
      op: 'rect',
      rect: { x, y, width, height },
      color,
    });
    const stripes = Array.from({ length: 16 }, (_, i) =>
      rect(i * 6, 0, 6, height, i % 2 ? 0xff1840e8 : 0xfff02030),
    );
    const surface = ck.MakeSurface(width, height);
    assert.ok(surface);
    const replay = new WebSkiaReplay(ck, {});
    const body = new SceneBuilder();
    const clip = new Path();
    clip.addRect({ x: 8, y: 8, width: 72, height: 54 });
    try {
      const retained = body.pushClipPath(clip);
      body.pushBackdropFilter(ImageFilter.blur({ sigmaX: 9, sigmaY: 9 }));
      body._appendCanvasCommands([rect(20, 20, 40, 22, 0x90ffffff)]);
      body.pop();
      body.pop();

      const render = (alpha, inner = 255, withSibling = false, composition) => {
        const builder = new SceneBuilder(null, composition);
        const canvas = new Canvas();
        const layers = [];
        try {
          builder._appendCanvasCommands(stripes);
          if (alpha !== null) {
            layers.push(builder.pushOpacity(alpha, { offset: { x: 4, y: 2 } }));
            layers.push(builder.pushTransform([1, 0, 0, 1, 3, 2]));
            layers.push(builder.pushOpacity(inner));
            builder.addRetained(retained);
            if (withSibling) builder._appendCanvasCommands([rect(73, 53, 11, 11, 0xff00ff00)]);
          }
          builder._buildInto(canvas);
          const draw = surface.getCanvas();
          replay.draw(draw, { commands: canvas.commands });
          const pixels = draw.readPixels(0, 0, {
            width,
            height,
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Unpremul,
            colorSpace: ck.ColorSpace.SRGB,
          });
          assert.ok(pixels instanceof Uint8Array);
          return {
            pixels,
            layers: canvas.commands.filter(({ op }) => op === 'saveLayer').length,
            opacity:
              canvas.commands.find(({ op }) => op === 'saveBackdropFilter')?.paint.color >>> 24,
          };
        } finally {
          canvas.dispose();
          builder.dispose();
          for (const layer of layers.reverse()) layer.dispose();
        }
      };

      const background = render(null).pixels;
      const full = render(255).pixels;
      assert.notDeepEqual(full, background);
      for (const inner of [255, 153])
        for (const alpha of [32, 128, 220, 255, 0]) {
          const actual = render(alpha, inner);
          const expectedAlpha = Math.round((alpha * inner) / 255);
          let error = 0;
          for (let i = 0; i < full.length; i++) {
            const expected = background[i] + ((full[i] - background[i]) * expectedAlpha) / 255;
            error = Math.max(error, Math.abs(actual.pixels[i] - expected));
          }
          assert.ok(error <= 2, `Wrong backdrop fade at ${alpha} × ${inner}, error ${error}`);
          assert.equal(actual.opacity, expectedAlpha);
        }
      const grouped = render(128, 255, true);
      assert.equal(grouped.layers, 1);
      assert.equal(grouped.opacity, 255);
      const planned = render(128, 153, false, {
        compose(root) {
          const [child] = root.children;
          assert.ok(child.source.draw);
          return [
            { source: root, begin: 0, end: child.mark },
            { source: child.source, begin: 0, end: 1 },
          ];
        },
      });
      assert.deepEqual(planned.pixels, render(128, 153).pixels);
      assert.deepEqual(render(255).pixels, full);
    } finally {
      replay.dispose();
      body.dispose();
      surface.dispose();
    }
  },
);

test(
  'npm CanvasKit preserves line indices and the soft-hyphen policy',
  { timeout: 1_200_000 },
  async () => {
    const root = new URL('../../', import.meta.url);
    const { runtime } = readWebRuntime(fileURLToPath(root));
    const ck = await CanvasKitInit({
      wasmBinary: runtime.find(({ file }) => file.id === 'canvaskit.wasm').bytes,
    });
    const resources = new ResourceRegistry();
    const library = new WebSkiaLibrary(
      ck,
      () => {
        throw new Error('The text test does not require a canvas');
      },
      { id: 'canvaskit', generation: 1 },
    );
    const font = { id: 'sample-font', generation: 1 };
    const bytes = readFileSync(new URL('sample/urivf-demo-app/assets/NotoSansKR.ttf', root));
    library.bind(resources);
    resources.register({ ...font, kind: 'font' }, library.restoreFont(font, 'Sample', bytes));

    const layout = (text, options) =>
      library.layout(
        {
          text,
          width: 210,
          font,
          fontSize: 24,
          locale: 'ko',
          direction: 'ltr',
          scale: 1,
          ...options,
        },
        { transient: true },
      );

    try {
      const mixed = layout('안녕\n👋e\u0301\nשלום');
      try {
        assert.equal(mixed.lines.length, 3);
        for (const [offset, line] of [
          [0, 0],
          [1, 0],
          [3, 1],
          [4, 1],
          [5, 1],
          [6, 1],
          [8, 2],
          [11, 2],
          [12, null],
        ])
          assert.equal(library.lineNumberAt(mixed, offset), line, 'UTF-16 offset ' + offset);
        for (const line of mixed.lines) assert.ok(Number.isFinite(line.metrics?.unscaledAscent));
      } finally {
        resources.releaseProducer(mixed.resource);
      }

      for (const [body, width, paintsHyphen] of [
        ['ab\u00adcd', 42, true],
        ['ab\u00adcd', 100, false],
        ['ab\u00ad', 42, false],
        ['ab\u00ad\ncd', 42, true],
        ['ab\u00ad cd', 42, true],
      ]) {
        const manual = layout(body, { width, hyphens: 'manual' });
        const hidden = layout(body, { width, hyphens: 'hidden' });
        try {
          assert.deepEqual(manual.lines, hidden.lines);
          assert.equal(manual.longestLine > hidden.longestLine, paintsHyphen, JSON.stringify(body));
        } finally {
          resources.releaseProducer(manual.resource);
          resources.releaseProducer(hidden.resource);
        }
      }

      const fallbackFonts = [
        ['Thai', 'NotoSansThai.ttf'],
        ['Khmer', 'NotoSansKhmer.ttf'],
        ['Arabic', 'NotoNaskhArabic-Regular.ttf'],
      ].map(([family, name]) => {
        const id = { id: family, generation: 1 };
        const file = new URL('sample/urivf-demo-app/assets/' + name, root);
        resources.register(
          { ...id, kind: 'font' },
          library.restoreFont(id, family, readFileSync(file)),
        );
        return id;
      });
      try {
        for (const [words, locale] of [
          [['ภาษา', 'ไทย', 'ทดสอบ'], 'th'],
          [['ភាសាខ្មែរ', 'ល្អ'], 'km'],
        ]) {
          const body = words.join('');
          const result = layout(body, { locale });
          try {
            assert.equal(result.unresolvedGlyphs, 0, 'Missing ' + locale + ' glyphs');
            let start = 0;
            for (const word of words) {
              const end = start + word.length;
              assert.deepEqual(library.wordBoundary(result, start + 1), { start, end });
              assert(
                library.range(result, start, end).some((box) => box.width > 0 && box.height > 0),
              );
              start = end;
            }
          } finally {
            resources.releaseProducer(result.resource);
          }
        }
        const bidi = layout('ABC العربية ١٢٣', { direction: 'rtl', locale: 'ar' });
        const clusters = layout('A 한 B 👨‍👩‍👧‍👦 e\u0301', { width: 400 });
        try {
          assert.equal(bidi.unresolvedGlyphs, 0);
          assert.deepEqual(library.wordBoundary(bidi, 5), { start: 4, end: 11 });
          assert.equal(library.glyphAt(bidi, 0).direction, 'ltr');
          assert.equal(library.glyphAt(bidi, 5).direction, 'rtl');
          for (const [offset, start, end] of [
            [3, 2, 5],
            [9, 8, 19],
            [21, 20, 22],
          ]) {
            const glyph = library.glyphAt(clusters, offset);
            assert.equal(glyph.start, start);
            assert.equal(glyph.end, end);
            const bounds = glyph.bounds;
            const hit = library.hit(
              clusters,
              bounds.x + bounds.width / 2,
              bounds.y + bounds.height / 2,
            );
            assert(hit.position >= start && hit.position <= end);
          }
        } finally {
          resources.releaseProducer(bidi.resource);
          resources.releaseProducer(clusters.resource);
        }
      } finally {
        for (const id of fallbackFonts) resources.releaseProducer(id);
      }
    } finally {
      resources.releaseProducer(font);
      await library.dispose();
    }
  },
);
