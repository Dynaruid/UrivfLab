// SPDX-License-Identifier: BSD-3-Clause
// What the canvas and the frame encoder keep between calls does not show in their results.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Canvas } from '@urivf/core/ui/canvas';
import { encodeFrame } from '@urivf/core/ui/frame-wire';
import { Offset } from '@urivf/core/ui/offset';
import { Paint } from '@urivf/core/ui/paint';
import { PictureRecorder } from '@urivf/core/ui/picture-recorder';
import { Size } from '@urivf/core/ui/size';
import { decodeWebFrame } from '@urivf/core/ui/web-frame-wire';

const timeout = 1_200_000;
const owner = Object.freeze({ id: 'recording-test', generation: 1 });
const token = Object.freeze({
  owner,
  sequence: 1,
  metrics: Object.freeze({
    viewportGeneration: 1,
    rendererGeneration: 1,
    nativeContextGeneration: null,
    nativeSurfaceGeneration: null,
    physicalWidth: 100,
    physicalHeight: 100,
    logicalWidth: 100,
    logicalHeight: 100,
    scale: 1,
  }),
});
const paint = new Paint({ color: 0xff336699 });
const boxes = (count, extra = []) => ({
  token,
  commands: [
    ...Array.from({ length: count }, (_, x) => ({
      op: 'rect',
      rect: { x, y: 0.5, width: 1, height: 2 },
      color: 0xff000000 + x,
    })),
    ...extra,
  ],
});
const web = { format: 'web' };
const same = (a, b) => assert.equal(Buffer.compare(a, b), 0);

test('a frame longer than the last one is encoded whole', { timeout }, () => {
  for (const count of [1, 3000, 2, 4000, 0]) {
    const decoded = decodeWebFrame(encodeFrame(boxes(count), undefined, web), owner, (id) => id);
    assert.equal(decoded.commands.length, count);
    decoded.commands.forEach((command, x) => {
      assert.equal(command.rect.x, x);
      assert.equal(command.color, 0xff000000 + x);
    });
  }
});

test('a resolver may encode another frame', { timeout }, () => {
  const resource = { kind: 'image', owner, id: 'image', generation: 1 };
  const frame = boxes(10, [{ op: 'image', resource, rect: { x: 1, y: 2, width: 3, height: 4 } }]);
  const plain = encodeFrame(frame, () => ({ id: 7, generation: 1 }), web);
  const inner = encodeFrame(boxes(500), undefined, web);
  let nested;
  const outer = encodeFrame(
    frame,
    () => {
      nested = encodeFrame(boxes(500), undefined, web);
      return { id: 7, generation: 1 };
    },
    web,
  );
  same(outer, plain);
  same(nested, inner);
  assert.throws(() =>
    encodeFrame(
      frame,
      () => {
        throw new Error('not ready');
      },
      web,
    ),
  );
  same(
    encodeFrame(frame, () => ({ id: 7, generation: 1 }), web),
    plain,
  );
});

/** What `getSaveCount` answered when it read every command. */
const depth = (canvas) =>
  canvas.commands.reduce(
    (count, { op }) => count + (op.startsWith('save') ? 1 : op === 'restore' ? -1 : 0),
    1,
  );

test('the save count follows every change of a recording', { timeout }, () => {
  const canvas = new Canvas(new PictureRecorder());
  canvas.restore();
  assert.equal(canvas.commands.length, 0, 'A restore without a save records nothing');
  const marks = [];
  let seed = 7;
  const next = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let step = 0; step < 4000; step++) {
    marks.push(canvas.commands.length);
    const action = next(12);
    if (action < 4) canvas.save();
    else if (action === 4) canvas.saveLayer(null, paint);
    else if (action < 8) canvas.restore();
    else if (action === 8) canvas.rollback(marks[Math.max(0, marks.length - 1 - next(12))]);
    else if (action === 9) canvas.restoreToCount(1 + next(canvas.getSaveCount()));
    else canvas.drawRect({ x: 0, y: 0, width: 1, height: 1 }, paint);
    while (marks.length && marks.at(-1) > canvas.commands.length) marks.pop();
    // Not after every step: the commands since the last question are counted together.
    if (next(3) === 0) assert.equal(canvas.getSaveCount(), depth(canvas));
  }
  assert.equal(canvas.getSaveCount(), depth(canvas));
  canvas.dispose();
});

test('an unbalanced restore is reported each time', () => {
  const canvas = new Canvas();
  canvas.save();
  canvas.restore();
  canvas.restore();
  for (let time = 0; time < 2; time++)
    assert.throws(() => canvas.getSaveCount(), /restore without save/);
  canvas.rollback(2);
  assert.equal(canvas.getSaveCount(), 1);
});

test('an Offset and a Size cannot be changed', () => {
  for (const value of [new Offset(1, 2), new Size(3, 4), Offset.zero]) {
    assert.ok(Object.isFrozen(value));
    assert.throws(() => (value.horizontal = 9), TypeError);
    assert.throws(() => (value.extra = 1), TypeError);
  }
  assert.deepEqual([new Offset(1, 2).dx, new Offset(1, 2).dy], [1, 2]);
  assert.deepEqual([new Size(3, 4).width, new Size(3, 4).height], [3, 4]);
});
