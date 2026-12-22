// SPDX-License-Identifier: BSD-3-Clause
// A recording longer than one frame or picture is drawn as several pictures. Every draw must
// keep its order, transform, clips and layers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { PaintingContext } from '@urivf/core/framework/painting/context';
import { OffsetLayer } from '@urivf/core/framework/rendering/layer';
import { FramePictureService } from '@urivf/core/hosting/pictures';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { Canvas } from '@urivf/core/ui/canvas';
import { splitPaintCommands } from '../dist/ui/command-splitting.js';
import { paintCommandRecordCount, paintFrameLimits } from '@urivf/core/ui/frame';
import { identity, multiply } from '@urivf/core/ui/geometry';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';

const box = (x, y = 0) => ({ x, y, width: 4, height: 4 });
const paint = new Paint({ color: 0xff336699 });
const area = { x: 0, y: 0, width: 400, height: 400 };
const size = (commands) =>
  commands.reduce((total, command) => total + paintCommandRecordCount(command), 0);

/** Every draw with the state it is drawn in, after expanding the pictures. */
function drawn(commands, picture) {
  const result = [];
  const run = (list, outer) => {
    assert.ok(size(list) <= paintFrameLimits.commands, 'within one frame');
    let state = outer;
    const saved = [];
    for (const command of list)
      switch (command.op) {
        case 'save':
          saved.push(state);
          break;
        case 'saveLayer':
          saved.push(state);
          state = { ...state, scopes: [...state.scopes, command.paint.color] };
          break;
        case 'restore':
          state = saved.pop();
          break;
        case 'transform':
          state = { ...state, matrix: multiply(state.matrix, command.matrix) };
          break;
        case 'clip':
        case 'clipRect':
          state = { ...state, scopes: [...state.scopes, [state.matrix, command.rect]] };
          break;
        case 'drawPicture':
          run(picture(command.resource), state);
          break;
        default:
          result.push({
            draw: command.rect ?? command.path,
            matrix: state.matrix,
            scopes: state.scopes,
          });
      }
    assert.equal(saved.length, 0, 'balanced');
  };
  run(commands, { matrix: identity, scopes: [] });
  return result;
}
const rows = (count, draw) => Array.from({ length: count }, (_, index) => draw(index));
const recordings = {
  'many draws': (canvas) => rows(9000, (i) => canvas.drawRect(box(i), paint)),
  'draws in one save': (canvas) => {
    canvas.save();
    canvas.translate(10, 20);
    canvas.clipRect(box(0));
    rows(9000, (i) => canvas.drawRect(box(i), paint));
    canvas.restore();
    canvas.drawRect(box(1), paint);
  },
  'draws in one layer': (canvas) => {
    canvas.translate(1, 2);
    canvas.saveLayer(null, new Paint({ color: 0x80000000 }));
    rows(6000, (i) => canvas.drawRect(box(i), paint));
    canvas.restore();
    canvas.drawRect(box(1), paint);
  },
  'a transform before every draw': (canvas) => {
    canvas.save();
    rows(6000, (i) => {
      canvas.translate(1, 0);
      canvas.drawRect(box(0, i), paint);
    });
    canvas.restore();
    canvas.drawRect(box(1), paint);
  },
  'a clip before every draw': (canvas) => {
    canvas.save();
    rows(5000, (i) => {
      if (i % 50 === 0) canvas.clipRect({ x: 0, y: 0, width: 5000 - i, height: 400 });
      canvas.drawRect(box(i), paint);
    });
    canvas.restore();
  },
  'a scope for every draw': (canvas) => {
    canvas.save();
    canvas.translate(3, 3);
    rows(3000, (i) => {
      canvas.save();
      canvas.translate(i, 0);
      canvas.drawRect(box(0), paint);
      canvas.restore();
    });
    canvas.restore();
  },
  'long scopes in long scopes': (canvas) => {
    for (let depth = 0; depth < 6; depth++) {
      canvas.save();
      canvas.translate(1, 1);
      rows(3000, (i) => canvas.drawRect(box(i, depth), paint));
    }
    for (let depth = 0; depth < 6; depth++) {
      canvas.drawRect(box(0, depth), paint);
      canvas.restore();
    }
  },
  'long paths between moves': (canvas) => {
    canvas.save();
    rows(6, (i) => {
      const path = new Path();
      path.moveTo(0, 0);
      rows(3000, (n) => path.lineTo(n, i));
      canvas.translate(0, 1);
      canvas.drawPath(path, paint);
    });
    canvas.restore();
  },
};
const longRecording = (record) => {
  const canvas = new Canvas();
  record(canvas);
  return canvas.commands;
};
/** The draws of a recording that is too long for one frame. */
function expected(commands) {
  const result = [];
  let matrix = identity,
    scopes = [];
  const saved = [];
  for (const command of commands)
    if (command.op === 'save' || command.op === 'saveLayer') {
      saved.push([matrix, scopes]);
      if (command.op === 'saveLayer') scopes = [...scopes, command.paint.color];
    } else if (command.op === 'restore') [matrix, scopes] = saved.pop();
    else if (command.op === 'transform') matrix = multiply(matrix, command.matrix);
    else if (command.op === 'clip' || command.op === 'clipRect')
      scopes = [...scopes, [matrix, command.rect]];
    else result.push({ draw: command.rect ?? command.path, matrix, scopes });
  return result;
}

for (const [name, record] of Object.entries(recordings)) {
  test(`${name}: a flat recording is divided`, () => {
    const commands = longRecording(record),
      pictures = [];
    assert.ok(size(commands) > paintFrameLimits.commands);
    const divided = splitPaintCommands(commands, paintFrameLimits.commands, (part) => ({
      op: 'drawPicture',
      resource: { id: String(pictures.push(part) - 1), generation: 1 },
    }));
    assert.ok(pictures.length <= Math.ceil(size(commands) / paintFrameLimits.commands) * 2 + 2);
    assert.deepEqual(
      drawn(divided, ({ id }) => pictures[id]),
      expected(commands),
    );
  });

  test(`${name}: a painted layer is divided`, (t) => {
    const registry = new ResourceRegistry();
    t.after(() => registry.dispose());
    const pictures = new FramePictureService(
      registry,
      { compile: () => ({ bytes: 0, retire() {} }) },
      { id: 'view', generation: 1 },
    );
    t.after(() => pictures.dispose());
    const root = new OffsetLayer(),
      boundary = new OffsetLayer();
    t.after(() => root.dispose());
    const frame = () => {
      const context = new PaintingContext(null, area, true);
      context.addLayer(boundary);
      context.compose(root, area, pictures);
      const result = drawn(context.commands, (resource) => pictures.commands(resource));
      const records = size(context.commands);
      context.dispose();
      return { result, records };
    };
    new PaintingContext(null, area, true)._recordLayerContents(boundary, record, area);
    const want = expected(longRecording(record));
    // The first frame draws the new layer, the second one keeps it as a picture.
    for (const { result, records } of [frame(), frame()]) {
      assert.deepEqual(result, want);
      assert.ok(records < 128, `${records} records`);
    }
  });
}
