// SPDX-License-Identifier: BSD-3-Clause
// The palettev module and the TypeScript decoder read the same Web frame bytes. These tests run
// the built WebAssembly in Node and check that both accept and reject the same frames.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  builtinEffectPrograms,
  firstAppEffectProgram,
} from '@urivf/core/internal/ui/builtin-effects';
import { ImageFilter } from '@urivf/core/ui/image-filter';
import { Canvas } from '@urivf/core/ui/canvas';
import { ColorFilter } from '@urivf/core/ui/color-filter';
import { freezeFrame } from '@urivf/core/ui/frame';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { Offset } from '@urivf/core/ui/offset';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { Rect } from '@urivf/core/ui/rect';
import { RRect } from '@urivf/core/ui/rrect';
import { Gradient } from '@urivf/core/ui/shader';
import { decodeWebFrame } from '@urivf/core/ui/web-frame-wire';
import { testEffect } from './effects/compile.ts';

const runtime = new URL('../engine/palettev-web/dist/runtime/', import.meta.url);
const palettev = await import(new URL('palettev-web.mjs', runtime).href);
await palettev.default({ module_or_path: fs.readFileSync(new URL('palettev-web.wasm', runtime)) });

const owner = Object.freeze({ id: 'wire-test', generation: 3 });
const token = Object.freeze({
  owner,
  sequence: 9,
  metrics: Object.freeze({
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
    physicalWidth: 200,
    physicalHeight: 100,
    logicalWidth: 100,
    logicalHeight: 50,
    scale: 2,
  }),
});

// The command each Web wire opcode stands for.
const names = {
  1: 'clear',
  2: 'save',
  3: 'restore',
  4: 'transform',
  5: 'clip',
  6: 'rect',
  7: 'rrect',
  8: 'image',
  9: 'paragraph',
  11: 'drawRect',
  12: 'drawRRect',
  13: 'drawOval',
  14: 'drawLine',
  15: 'saveLayer',
  16: 'clipRect',
  17: 'clipRRect',
  18: 'transform',
  21: 'drawPath',
  22: 'clipPath',
  24: 'drawRRect',
  25: 'clipRRect',
  31: 'drawImageRect',
  33: 'drawImageNine',
  35: 'drawPicture',
  36: 'drawShadow',
  37: 'drawPaint',
  38: 'saveBackdropFilter',
};

const ids = new Map();
const wireId = (resource) => {
  const key = resource.id;
  if (!ids.has(key)) ids.set(key, ids.size + 1);
  return { id: ids.get(key), generation: resource.generation };
};
const fromWire = (id, generation) => ({ id: 'wire:' + id, generation });

function frame(draw, extra = []) {
  const canvas = new Canvas();
  draw(canvas);
  return encodeFrame(freezeFrame(token, [...canvas.commands, ...extra]), wireId, {
    format: 'web',
  });
}

test('palettev registers WGSL and layouts alone and keeps std140 bytes on the reference wire', async () => {
  const asset = await testEffect('probe');
  const { webgl2, ...source } = asset;
  const wgsl = { ...source, bindings: webgl2.bindings };
  const bounds = Rect.fromLTWH(0, 0, 5, 5);
  const parameters = new Uint8Array(48).map((_, i) => i);
  const backdrop = (input) => ImageFilter.webGL2Backdrop(input, { bounds, parameters });
  const snapshot = backdrop(wgsl).snapshot();
  assert.equal(snapshot.source, '');
  assert.equal(snapshot.webGL2, undefined);
  assert.equal(snapshot.gpu, backdrop(asset).snapshot().gpu);
  const program = JSON.parse(snapshot.gpu);
  assert.equal(program.webgl2, undefined);
  assert.equal(program.wgsl.parameters, 24);
  assert.equal(program.std140, 48);
  assert.deepEqual(program.spans, [0, 0, 8, 16, 8, 8, 32, 16, 4]);
  assert.deepEqual(
    builtinEffectPrograms.map(([id]) => id),
    [1, 2, 3, 4, 5, 6, 7],
  );
  assert.equal(firstAppEffectProgram, 16);
  for (const [, encoded] of builtinEffectPrograms) {
    assert.equal(JSON.parse(encoded).webgl2, undefined);
    assert.ok(JSON.parse(encoded).wgsl.source);
  }
  const paintFrame = (input) => {
    const c = new Canvas();
    c.saveBackdropFilter(new Paint({ imageFilter: backdrop(input) }));
    c.restore();
    return freezeFrame(token, c.commands);
  };
  const bytes = encodeFrame(paintFrame(wgsl), wireId, {
    format: 'web',
    programs: (gpu) => {
      assert.equal(gpu, snapshot.gpu);
      return firstAppEffectProgram;
    },
  });
  const decoded = decodeWebFrame(bytes, owner, fromWire, (id) => {
    assert.equal(id, firstAppEffectProgram);
    return { source: '', gpu: snapshot.gpu };
  });
  assert.deepEqual(decoded.commands[0].paint.imageFilter.gpuInput.bytes, [...parameters]);
  assert.doesNotThrow(() => palettev.inspect_frame(bytes));
  assert.throws(() => encodeFrame(paintFrame(wgsl), wireId, { format: 'web' }), /WGSL-only/);
  // Legacy Ganesh frames keep the inline SkSL and GLSL without a program resolver.
  const inline = decodeWebFrame(
    encodeFrame(paintFrame(asset), wireId, { format: 'web' }),
    owner,
    fromWire,
  );
  const legacy = inline.commands[0].paint.imageFilter;
  assert.ok(legacy.source);
  assert.equal(JSON.parse(legacy.webGL2).program.fragment, webgl2.fragment);
  assert.throws(
    () =>
      backdrop({
        ...wgsl,
        bindings: {
          ...wgsl.bindings,
          samplers: [...wgsl.bindings.samplers, ...wgsl.bindings.samplers],
        },
      }),
    /input texture/,
  );
  assert.throws(
    () => ImageFilter.webGL2Backdrop(wgsl, { bounds, parameters: new Uint8Array(32) }),
    /std140/,
  );
});

test('native shape foreground accepts the Web encoder version', () => {
  const source = fs.readFileSync(
    new URL('../../packages/skia-foreground/urivf/src/lib.rs', import.meta.url),
    'utf8',
  );
  const bytes = frame((c) => c.drawRect(Rect.fromLTWH(1, 2, 3, 4), new Paint()));
  const version = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
  assert.equal(Number(/FOREGROUND_WIRE_VERSION: u32 = (\d+)/.exec(source)?.[1]), version);
});

/** What each decoder makes of `bytes`: the commands it reads, or `null` if it refuses. */
function readers(bytes) {
  let script = null,
    module = null;
  try {
    script = decodeWebFrame(bytes, owner, fromWire).commands.map((command) => command.op);
  } catch {}
  try {
    const summary = palettev.inspect_frame(bytes);
    module = Array.from(summary.slice(2), (code) => names[code] ?? 'opcode ' + code);
  } catch (error) {
    assert.equal(typeof error.stage, 'string', 'the module explains a refusal: ' + error);
  }
  return { script, module };
}

const fill = (color) => new Paint({ color });
const frames = {
  shapes: frame((c) => {
    c.save();
    c.translate(4, 5);
    c.clipRect(Rect.fromLTWH(0, 0, 50, 40));
    c.drawRect(Rect.fromLTWH(1, 2, 3, 4), fill(0xffff0000));
    c.drawRRect(RRect.fromRectXY(Rect.fromLTWH(0, 0, 10, 10), 3, 3), fill(0xff00ff00));
    c.drawOval(Rect.fromLTWH(0, 0, 8, 6), new Paint({ style: 'stroke', strokeWidth: 2 }));
    c.drawLine(new Offset(0, 0), new Offset(9, 9), fill(0xff0000ff));
    c.restore();
  }),
  paths: frame((c) => {
    const path = new Path();
    path.moveTo(0, 0);
    path.lineTo(10, 0);
    path.cubicTo(10, 5, 5, 10, 0, 10);
    path.addRRect(RRect.fromRectXY(Rect.fromLTWH(20, 20, 10, 10), 2, 2));
    path.close();
    c.drawPath(path, fill(0xff123456));
    c.save();
    c.clipPath(path);
    c.drawPaint(fill(0x80ffffff));
    c.restore();
  }),
  layers: frame((c) => {
    c.saveLayer(Rect.fromLTWH(0, 0, 20, 20), fill(0x80000000));
    c.transform([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 4, 0, 1]);
    c.drawRect(Rect.fromLTWH(0, 0, 5, 5), fill(0xffffffff));
    c.restore();
  }),
  effects: frame((c) => {
    c.drawRect(
      Rect.fromLTWH(0, 0, 5, 5),
      new Paint({
        shader: Gradient.linear(new Offset(0, 0), new Offset(5, 5), [0xff000000, 0xffffffff]),
        colorFilter: ColorFilter.linearToSrgbGamma(),
      }),
    );
  }),
  resources: frame(() => {}, [
    { op: 'drawPicture', resource: { id: 'picture', generation: 2 } },
    { op: 'paragraph', x: 1, y: 2, resource: { id: 'paragraph', generation: 1 } },
  ]),
};

test('both decoders read the commands of valid frames alike', () => {
  for (const [name, bytes] of Object.entries(frames)) {
    const { script, module } = readers(bytes);
    assert.ok(script, name + ': TypeScript reads the frame');
    assert.deepEqual(module, script, name);
  }
});

/** Copies `bytes` with record `index` changed by `edit(view, offset)`. */
function mutate(bytes, index, edit) {
  const copy = bytes.slice();
  edit(new DataView(copy.buffer), 104 + index * 72);
  return copy;
}

function without(bytes, index) {
  const at = 104 + index * 72;
  const copy = new Uint8Array(bytes.byteLength - 72);
  copy.set(bytes.subarray(0, at));
  copy.set(bytes.subarray(at + 72), at);
  const view = new DataView(copy.buffer);
  view.setUint32(8, copy.byteLength, true);
  view.setUint32(12, view.getUint32(12, true) - 1, true);
  return copy;
}

// Changes to the fields that give a frame its structure: opcodes, the flags each command
// masks, resource identities and the row counts commands declare. The values inside an
// effect are read only once an effect is drawn, so the effect frame keeps its rows intact.
const edits = [
  ...[1, 2, 3, 10, 15, 18, 19, 21, 23, 26, 27, 28, 32, 35, 38, 39].map(
    (op) => (view, at) => view.setUint32(at, op, true),
  ),
  (view, at) => view.setUint32(at + 8, view.getUint32(at + 8, true) ^ 4, true),
  (view, at) => view.setUint32(at + 8, view.getUint32(at + 8, true) | (31 << 6), true),
  (view, at) => view.setUint32(at + 8, view.getUint32(at + 8, true) | (3 << 1), true),
  (view, at) => view.setUint32(at + 4, view.getUint32(at + 4, true) | 2, true),
  (view, at) => view.setUint32(at + 12, 0, true),
  (view, at) => view.setFloat64(at + 16, 0, true),
  (view, at) => view.setFloat64(at + 16, view.getFloat64(at + 16, true) + 1, true),
  (view, at) => view.setFloat64(at + 16, 0.5, true),
  (view, at) => view.setFloat64(at + 24, Infinity, true),
];

test('both decoders refuse the same damaged frames', () => {
  let compared = 0;
  const differences = [];
  for (const [name, bytes] of Object.entries(frames)) {
    const records = (bytes.byteLength - 104) / 72;
    for (let index = 0; index < records; index++) {
      const op = new DataView(bytes.buffer).getUint32(104 + index * 72, true);
      const variants = [['delete', without(bytes, index)]];
      if (!(name === 'effects' && op >= 27 && op <= 30))
        edits.forEach((edit, number) => variants.push([number, mutate(bytes, index, edit)]));
      for (const [edit, variant] of variants) {
        const { script, module } = readers(variant);
        compared++;
        if (JSON.stringify(script) !== JSON.stringify(module))
          differences.push({ name, index, op, edit, script, module });
      }
    }
  }
  assert.ok(compared > 500, 'compared ' + compared + ' frames');
  assert.deepEqual(differences, []);
});

test('the module refuses frames beyond the record budget', () => {
  const header = new Uint8Array(104);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x574c5a4e, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, 104 + 4097 * 72, true);
  view.setUint32(12, 4097, true);
  assert.throws(
    () => palettev.inspect_frame(header),
    (error) => error.stage === 'frame-decode' && /4097 records/.test(error.message),
  );
});
