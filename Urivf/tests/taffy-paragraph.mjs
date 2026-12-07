// SPDX-License-Identifier: BSD-3-Clause
// Run against the CanvasKit runtime installed with a Release Testbed 3.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import { WebSkiaLibrary } from '@urivf/skia-web/library';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';
import { PipelineOwner, RenderBox } from '@urivf/core/framework/rendering/object';
import { RenderParagraph } from '@urivf/core/framework/rendering/paragraph';
import { TextSpan } from '@urivf/core/framework/painting/text-span';
import { TextScaler } from '@urivf/core/framework/painting/text-scaler';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { PaintingContext } from '@urivf/core/framework/painting/context';
import { WidgetSpan } from '@urivf/core/framework/widgets/rich-text';
import { SizedBox } from '@urivf/core/framework/widgets/basic';
import { TextSelection } from '@urivf/core/services/text-editing';

const root = path.resolve(process.argv[2] ?? 'sample/urivf-testbed-app-3/.urivf/web');
const glue = path.join(root, 'runtime', 'canvaskit.js');
const factory = runInThisContext(
  '(function(require,__dirname,__filename){' +
    fs.readFileSync(glue, 'utf8') +
    '\nreturn CanvasKitInit;})',
  { filename: glue },
)(createRequire(glue), path.dirname(glue), glue);
const ck = await factory({ locateFile: (name) => path.join(root, 'runtime', name) });
const resources = new ResourceRegistry();
const library = new WebSkiaLibrary(
  ck,
  () => {
    throw new Error('Unexpected drawing surface allocation during text recording');
  },
  { id: 'paragraph-check', generation: 1 },
);
library.bind(resources);
const fontData = fs.readFileSync(
  new URL('../sdk/tooling/cli/templates/urivf-app/assets/NotoSansKR.ttf', import.meta.url),
);
const font = library.registerFont('Noto Sans KR', fontData);
library.registerFont(
  'Noto Sans Hebrew',
  fs.readFileSync(
    new URL('../sdk/tooling/cli/templates/urivf-app/assets/NotoSansHebrew.ttf', import.meta.url),
  ),
);
const wasm = webTaffySession(
  new WebAssembly.Module(
    fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
  ),
);
const owner = new PipelineOwner({ taffy: wasm });
const calls = [];
class Inline extends RenderBox {
  performLayout(c) {
    calls.push('layout');
    return c.constrain({ width: 18, height: 12 });
  }
  computeDryLayout(c) {
    return c.constrain({ width: 18, height: 12 });
  }
  computeDistanceToActualBaseline() {
    calls.push('baseline');
    return 9;
  }
  computeDryBaseline() {
    return 9;
  }
}
const inline = new Inline();
const placeholder = new WidgetSpan(new SizedBox(18, 12), {
  alignment: 'baseline',
  baseline: 'alphabetic',
});
const text = new TextSpan({
  children: [
    new TextSpan({ text: 'שלום ', style: new TextStyle({ fontFamily: 'Noto Sans Hebrew' }) }),
    new TextSpan({ text: '한글 줄바꿈 확인 ' }),
    placeholder,
    new TextSpan({ text: ' 한국어 문단의 선택 영역을 확인합니다.' }),
  ],
});
const paragraph = new RenderParagraph(
  text,
  {
    children: [inline],
    textDirection: 'rtl',
    baseStyle: new TextStyle({ fontFamily: 'Noto Sans KR', fontSize: 16 }),
  },
  { resources, font, text: library, scale: 1 },
);
inline.parentData.span = placeholder;
owner.setRoot(paragraph);
function sample(width) {
  const context = new PaintingContext();
  try {
    const layout = paragraph.paragraph;
    paragraph.paint(context);
    const command = context.commands.find((c) => c.op === 'paragraph');
    assert.ok(command);
    assert.deepEqual(command.resource, layout.resource);
    assert.deepEqual(paragraph.selectionPainter._layoutSnapshot().resource, layout.resource);
    const selection = paragraph.getBoxesForSelection(
      new TextSelection({ baseOffset: 0, extentOffset: 4 }),
    );
    assert.ok(selection.length && selection.every((b) => b.right >= b.left));
    assert.ok(selection.some((b) => b.direction === 'rtl'));
    const placed = paragraph.selectionPainter.inlinePlaceholderBoxes[0];
    assert.equal(inline.parentData.offset.x, placed.left);
    assert.equal(inline.parentData.offset.y, placed.top);
    assert.ok(layout.lines.length && layout.input.text.includes('한글'));
    return {
      width,
      lines: layout.lines.length,
      selectionBoxes: selection.length,
      inline: [placed.left, placed.top],
      resource: layout.resource,
    };
  } finally {
    context.dispose();
  }
}
try {
  await owner.flushLayout({ width: 200, height: 160 });
  const wide = sample(200);
  await owner.flushLayout({ width: 78, height: 160 });
  const narrow = sample(78);
  assert.ok(narrow.lines > wide.lines);
  library.registerFont('Noto Sans KR verification', fontData);
  paragraph.systemFontsDidChange();
  await owner.flushLayout({ width: 78, height: 160 });
  const refreshed = sample(78);
  assert.notDeepEqual(refreshed.resource, narrow.resource);
  assert.deepEqual(calls.slice(0, 2), ['layout', 'baseline']);
  paragraph.textScaler = TextScaler.linear(1.4);
  await owner.flushLayout({ width: 78, height: 220 });
  const scaled = sample(78);
  assert.notDeepEqual(scaled.resource, refreshed.resource);
  assert.ok(scaled.lines > refreshed.lines);
  console.log(JSON.stringify({ wide, narrow, refreshed, scaled }));
} finally {
  owner.setRoot(undefined);
  owner.dispose();
  paragraph.dispose();
  inline.dispose();
  wasm.close();
  resources.dispose();
  await library.dispose();
}
