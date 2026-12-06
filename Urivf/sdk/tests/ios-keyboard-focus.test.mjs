// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import test from 'node:test';
import { bindCanvasInput } from '../dist/backends/browser/input.js';

test('a first iOS canvas tap completes the new editor focus during touchend', (t) => {
  class Input {
    focusCalls = 0;
    focus() {
      this.focusCalls++;
    }
  }
  const editor = new Input();
  const canvas = new EventTarget();
  let documentFocused = false;
  const doc = {
    activeElement: canvas,
    hasFocus: () => documentFocused,
    defaultView: {
      navigator: { platform: 'iPhone' },
      HTMLInputElement: Input,
      HTMLTextAreaElement: class {},
    },
  };
  canvas.ownerDocument = doc;
  canvas.style = {
    setProperty() {},
    getPropertyValue: () => '',
    getPropertyPriority: () => '',
    removeProperty() {},
  };
  const dispose = bindCanvasInput(
    canvas,
    { dispatchKeyboardFocusLost() {} },
    {
      ownsEditingTarget: (target) => target === editor,
    },
  );
  t.after(() => dispose());
  const touch = (type, count) =>
    canvas.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), {
        touches: Array(count),
      }),
    );

  touch('touchstart', 1);
  touch('touchend', 0);
  assert.equal(editor.focusCalls, 0, 'a tap outside the editor leaves the keyboard closed');

  touch('touchstart', 1);
  doc.activeElement = editor; // The framework accepted the tap during pointerup.
  touch('touchend', 0);
  assert.equal(editor.focusCalls, 1);

  touch('touchstart', 1);
  touch('touchend', 0);
  assert.equal(editor.focusCalls, 1, 'scrolling with the same editor does not reopen it');

  documentFocused = true;
  doc.activeElement = canvas;
  touch('touchstart', 1);
  doc.activeElement = editor;
  touch('touchend', 0);
  assert.equal(editor.focusCalls, 1, 'an active document already handles pointerup focus');
});
