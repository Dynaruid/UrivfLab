// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { layoutSteps, readLayout } from '@urivf/core/framework/rendering/layout-result';
import {
  RenderTable,
  MaxColumnWidth,
  FractionColumnWidth,
  TableColumnWidth,
} from '@urivf/core/framework/rendering/table';
import { RenderPlatformView } from '@urivf/core/framework/widgets/platform-view';
import { RenderImage } from '@urivf/core/framework/rendering/image';
import { Image } from '@urivf/core/ui/image';
import { RenderParagraph } from '@urivf/core/framework/rendering/paragraph';
import { RenderEditable } from '@urivf/core/framework/rendering/editable';
import { TextSpan } from '@urivf/core/framework/painting/text-span';
import { ResourceRegistry } from '@urivf/core/hosting/resources';
import { SectionExtentIndex } from '@urivf/core/framework/rendering/section-extent-index';
import {
  BoxConstraints,
  boxConstraintsFromTaffy,
} from '@urivf/core/framework/rendering/constraints';
import {
  RenderFlex,
  RenderPositionedBox,
  RenderPadding,
  RenderConstrainedBox,
} from '@urivf/core/framework/rendering/boxes';
import { PipelineOwner, RenderBox } from '@urivf/core/framework/rendering/object';
import {
  SingleChildLayoutDelegate,
  RenderCustomSingleChildLayoutBox,
  MultiChildLayoutDelegate,
  RenderCustomMultiChildLayoutBox,
} from '@urivf/core/framework/rendering/custom-layout';
import { RenderTreeSliver } from '@urivf/core/framework/rendering/sliver-tree';
import { treeNodesAnimationMap } from '../dist/framework/widgets/sliver-tree.generated.js';
import { RenderSliverBoxChildManager } from '@urivf/core/framework/rendering/sliver-multi-box-adaptor';
import { RenderViewport } from '@urivf/core/framework/rendering/viewport';
import { RenderSliverToBoxAdapter } from '@urivf/core/framework/rendering/sliver';
import { ViewportOffset } from '@urivf/core/framework/rendering/viewport-offset';
import { Axis, AxisDirection } from '@urivf/core/framework/painting/basic-types';
import { dartNamedRecord } from '@urivf/core/foundation/dart-named-record';
import { boxSourceDartInt, boxSourceDartDouble } from '@urivf/core/foundation/dart-numeric';
import { UniqueKey } from '@urivf/core/foundation/key';
import { PaintingContext } from '@urivf/core/framework/painting/context';
import { Offset } from '@urivf/core/ui/offset';
import { RenderSliverVariedExtentList } from '@urivf/core/framework/rendering/sliver-fixed-extent-list';
import { RenderWrap } from '@urivf/core/framework/rendering/wrap';
import { createTaffySession, layoutMeasurements } from '@urivf/core/hosting/taffy';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';
import {
  encode_layout_wrap,
  decode_layout_wrap,
  taffyVersion,
} from '@urivf/core/hosting/taffy.generated';

const module = new WebAssembly.Module(
  fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
);

function tracedNativeSession(engine, calls) {
  const commands = {};
  for (const [name, run] of Object.entries(engine)) {
    if (typeof run !== 'function') continue;
    const command = name.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
    commands[command] = async (input) => {
      calls.push(command);
      return run(input);
    };
  }
  return createTaffySession({ deferred: true, remote: true }, commands, async () => {});
}

test('a native box scroll combines viewport and sliver layout and remeasures an edited box', async () => {
  const wasm = webTaffySession(module),
    calls = [];
  const session = tracedNativeSession(wasm, calls);
  const child = new Fixed(100, 400);
  const adapter = new RenderSliverToBoxAdapter({ child });
  const root = new RenderViewport({
    crossAxisDirection: AxisDirection.right,
    offset: ViewportOffset.zero(),
    children: [adapter],
  });
  const owner = new PipelineOwner({ taffy: session });
  const size = { width: 100, height: 80 };
  try {
    owner.setRoot(root);
    await owner.flushLayout(size);
    root.offset = ViewportOffset.fixed(45);
    calls.length = 0;
    await owner.flushLayout(size);
    assert.deepEqual(calls, ['scroll_plan', 'content_extents']);
    assert.equal(adapter.geometry.scrollExtent, 400);
    assert.equal(child.parentData.paintOffset.dy, -45);
    child.preferred.height = 600;
    child.markNeedsLayout();
    root.offset = ViewportOffset.fixed(62);
    calls.length = 0;
    await owner.flushLayout(size);
    assert.equal(adapter.geometry.scrollExtent, 600);
    assert.equal(child.parentData.paintOffset.dy, -62);
    assert.ok(calls.includes('list_geometry') && calls.includes('viewport_step'));
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    await session.close();
    wasm.close();
  }
});

test('a drag preserves its distance across a suspended native layout and its retry', async () => {
  const { BuildOwner } = await import('@urivf/core/framework/widgets/framework');
  const { Viewport } = await import('@urivf/core/framework/widgets/viewport');
  const { SizedBox, SliverToBoxAdapter } = await import('@urivf/core/framework/widgets/basic');
  const { ScrollPositionWithSingleContext } =
    await import('@urivf/core/framework/widgets/scroll-position-with-single-context');
  const { ScrollPhysics } = await import('@urivf/core/framework/widgets/scroll-physics');
  const { DragStartDetails, DragUpdateDetails } =
    await import('@urivf/core/framework/gestures/drag-details');
  const { FrameScheduler } = await import('@urivf/core/framework/scheduler/scheduler');
  const { registerTickerScheduler, unregisterTickerScheduler } =
    await import('@urivf/core/internal/framework/widgets/ticker-scheduler');
  const clock = { now: () => 0 },
    scheduler = new FrameScheduler(clock, () => {});
  const owner = new BuildOwner(
    { clock, scheduler },
    () => {},
    (cb) => scheduler.addPostFrame(cb),
  );
  const initial = ViewportOffset.zero(),
    size = { width: 90, height: 40 };
  const element = new Viewport({
    offset: initial,
    crossAxisDirection: AxisDirection.right,
    slivers: [new SliverToBoxAdapter({ child: new SizedBox(90, 300) })],
  }).createElement();
  const engine = webTaffySession(module);
  const held = Promise.withResolvers();
  let position,
    delay = false,
    entered = false;
  const pipeline = new PipelineOwner({
    taffy: {
      ...engine,
      deferred: true,
      remote: true,
      viewportPlan(q) {
        if (!delay) return engine.viewportPlan(q);
        entered = true;
        assert.throws(() => position.setPixels(7), /outside build\/layout\/paint/);
        return held.promise.then(() => engine.viewportPlan(q));
      },
    },
  });
  registerTickerScheduler(owner, scheduler);
  try {
    element.mount(undefined, owner);
    owner.flushBuild();
    const viewport = element.findRenderObject();
    position = new ScrollPositionWithSingleContext({
      physics: new ScrollPhysics(),
      keepScrollOffset: false,
      context: {
        storageContext: element,
        notificationContext: null,
        axisDirection: AxisDirection.down,
        devicePixelRatio: 1,
        setIgnorePointer() {},
        setCanDrag() {},
        setSemanticsActions() {},
        saveOffset() {},
      },
    });
    viewport.offset = position;
    pipeline.rootNode = viewport;
    await pipeline.flushLayout(size);
    const drag = position.drag(new DragStartDetails(), () => {});
    const move = (distance) =>
      drag.update(
        new DragUpdateDetails({
          globalPosition: Offset.zero,
          delta: new Offset(0, -distance),
          primaryDelta: -distance,
        }),
      );
    move(12);
    delay = true;
    scheduler.phase = 'layout';
    const pending = pipeline.flushLayout(size);
    assert.ok(entered);
    move(19);
    move(23);
    assert.equal(position.pixels, 54);
    delay = false;
    held.resolve();
    await pending;
    assert.equal(pipeline.didPublishLayout, false);
    await pipeline.flushLayout(size);
    assert.equal(viewport.center.constraints.scrollOffset, 54);
    assert.equal(pipeline.didPublishLayout, true);
  } finally {
    held.resolve();
    scheduler.phase = 'idle';
    pipeline.rootNode = null;
    if (element.mounted) element.unmount();
    position?.dispose();
    initial.dispose();
    pipeline.dispose();
    unregisterTickerScheduler(owner);
    scheduler.dispose();
    engine.close();
  }
});

test('a section scroll window shares one Rust index revision through ranking and anchor correction', async () => {
  const wasm = webTaffySession(module),
    calls = [];
  const session = tracedNativeSession(wasm, calls);
  const index = new SectionExtentIndex(5, { estimatedExtent: 20 });
  const view = { scroll: 42, origin: -17, cache: 65, paint: 30, viewport: 30 };
  try {
    await index._configure(80, null, null, Axis.vertical, session);
    const plan = index._stableScroll(80, null, null, Axis.vertical, session);
    calls.length = 0;
    const response = await plan.read(view);
    assert.deepEqual(calls, ['section_scroll']);
    assert.deepEqual(
      [response.anchor, response.start, response.before, response.after],
      [2, 1, 0, 4],
    );
    assert.equal(response.inside, 2);
    assert.equal(response.correction, null);
    await index._measure(0, 29, session);
    assert.equal(plan.current(), false);
    assert.equal(plan.read(view), undefined);
    assert.equal(index._stableScroll(100, null, null, Axis.vertical, session), undefined);
    const updated = await index._stableScroll(80, null, null, Axis.vertical, session).read(view);
    assert.equal(updated.anchor, 1);
    assert.equal(updated.inside, 13);
  } finally {
    await session.close();
    wasm.close();
  }
});

test('padded scrolling prepares the exact input before layout and preserves real child geometry in both directions', async () => {
  const { RenderSliverPadding } = await import('@urivf/core/framework/rendering/sliver-padding');
  const { EdgeInsets } = await import('@urivf/core/framework/painting/edge-insets');
  for (const axisDirection of [AxisDirection.down, AxisDirection.up]) {
    const engine = webTaffySession(module),
      calls = [];
    const session = tracedNativeSession(engine, calls);
    const box = new Fixed(95, 450);
    const adapter = new RenderSliverToBoxAdapter({ child: box });
    const padding = new RenderSliverPadding({
      padding: EdgeInsets.fromLTRB(2, 4, 3, 12),
      child: adapter,
    });
    const offset = ViewportOffset.zero();
    const root = new RenderViewport({
      axisDirection,
      crossAxisDirection: AxisDirection.right,
      offset,
      children: [padding],
    });
    const owner = new PipelineOwner({ taffy: session });
    try {
      owner.setRoot(root);
      const size = { width: 100, height: 80 };
      await owner.flushLayout(size);
      root.offset = ViewportOffset.fixed(5);
      await owner.flushLayout(size);
      calls.length = 0;
      root.offset.correctBy(30);
      root.offset.notifyListeners();
      assert.deepEqual(calls, ['padded_scroll_start']);
      await owner.flushLayout(size);
      assert.deepEqual(calls, ['padded_scroll_start', 'padded_list_finish', 'content_extents']);
      assert.equal(padding.geometry.scrollExtent, 466);
      assert.equal(padding.geometry.paintExtent, 80);
      assert.equal(adapter.parentData.paintOffset.dx, 2);
      assert.equal(adapter.parentData.paintOffset.dy, 0);
      root.offset.correctBy(10);
      root.offset.notifyListeners();
      padding.padding = EdgeInsets.fromLTRB(7, 8, 9, 15);
      box.preferred.height = 500;
      box.markNeedsLayout();
      await owner.flushLayout(size);
      assert.equal(adapter.parentData.paintOffset.dx, 7);
      assert.equal(padding.geometry.scrollExtent, 523);
      assert.ok(calls.includes('padded_sliver_plan'));
    } finally {
      owner.setRoot(undefined);
      owner.dispose();
      await session.close();
      engine.close();
    }
  }
});

test('horizontal page padding reuses its measured extent during a drag and updates on resize', async () => {
  const { SliverFillViewport } = await import('@urivf/core/framework/widgets/sliver-fill');
  const engine = webTaffySession(module),
    calls = [];
  const session = tracedNativeSession(engine, calls);
  const padding = new SliverFillViewport({ viewportFraction: 0.8 }).build().createRenderObject();
  padding.child = new RenderSliverToBoxAdapter({ child: new Fixed(450, 80) });
  const root = new RenderViewport({
    axisDirection: AxisDirection.right,
    crossAxisDirection: AxisDirection.down,
    offset: ViewportOffset.zero(),
    children: [padding],
  });
  const owner = new PipelineOwner({ taffy: session });
  try {
    owner.setRoot(root);
    const size = { width: 100, height: 80 };
    await owner.flushLayout(size);
    root.offset = ViewportOffset.fixed(30);
    calls.length = 0;
    await owner.flushLayout(size);
    assert.ok(calls.includes('padded_list_finish'));
    assert.ok(!calls.includes('padded_sliver_plan') && !calls.includes('scale_extent'));
    assert.equal(padding.geometry.scrollExtent, 470);
    await owner.flushLayout({ width: 150, height: 80 });
    assert.ok(calls.includes('scale_extent'));
    assert.equal(padding.geometry.scrollExtent, 480);
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    await session.close();
    engine.close();
  }
});

test('scroll lookahead bounds in-flight work and checks the latest viewport on consumption', async () => {
  const { ScrollLookahead } = await import('../dist/framework/rendering/taffy-scroll.js');
  const engine = webTaffySession(module);
  const offsets = [];
  let held,
    rejectNext = false;
  const session = createTaffySession(
    { deferred: true, remote: true },
    {
      padded_scroll_start: (q) => engine.paddedScrollStart(q),
      padded_list_finish: (q) => engine.paddedListFinish(q),
      async scroll_plan(q) {
        offsets.push(q.plan.offset);
        if (held) await held.promise;
        if (rejectNext) {
          rejectNext = false;
          throw Error('discarded read');
        }
        return engine.scrollPlan(q);
      },
    },
    async () => {},
  );
  const request = (offset) => ({
    session,
    q: {
      plan: { main: 80, anchor: 0, offset, cache: 30, reverse: false, shrink: false },
      carousel: null,
      extent: null,
      axis: { main: 80, horizontal: false, reverse: false },
      cross: 100,
      direction: 2,
      cross_direction: 1,
      debug: true,
    },
  });
  const lookahead = new ScrollLookahead();
  try {
    await lookahead.take(request(0));
    held = Promise.withResolvers();
    lookahead.onMotion(4);
    lookahead.onMotion(9);
    const actual = lookahead.take(request(9));
    assert.deepEqual(offsets, [0, 4]);
    held.resolve();
    held = undefined;
    assert.equal((await actual).result.record.scroll, 9);
    rejectNext = true;
    lookahead.onMotion(13);
    assert.equal((await lookahead.take(request(13))).result.record.scroll, 13);
    assert.deepEqual(offsets, [0, 4, 9, 13, 13]);
    lookahead.onMotion(15);
    await new Promise((resolve) => setImmediate(resolve));
    const settled = lookahead.take(request(15));
    assert.ok(!(settled instanceof Promise));
    assert.equal(settled.result.record.scroll, 15);
    const carousel = (offset, count) => {
      const input = request(offset);
      input.q.plan.cache = 0;
      input.q.carousel = { item: 40, shrink: 10, count };
      return input;
    };
    await lookahead.take(carousel(13, 10));
    lookahead.onMotion(16);
    const updated = await lookahead.take(carousel(16, 2));
    assert.equal(updated.result.carousel.page.placement.shape.scroll, 80);
  } finally {
    held?.resolve();
    await session.close();
    engine.close();
  }
});

async function checkPrototypeScroll(padded) {
  const { BuildOwner } = await import('@urivf/core/framework/widgets/framework');
  const { Directionality } = await import('@urivf/core/framework/widgets/app-data');
  const { Viewport } = await import('@urivf/core/framework/widgets/viewport');
  const { SliverPrototypeExtentList } =
    await import('@urivf/core/framework/widgets/sliver-prototype-extent-list');
  const { SizedBox, SliverPadding } = await import('@urivf/core/framework/widgets/basic');
  const { LayoutBuilder } = await import('@urivf/core/framework/widgets/layout-builder');
  const { EdgeInsets } = await import('@urivf/core/framework/painting/edge-insets');
  const engine = webTaffySession(module),
    calls = [];
  const session = tracedNativeSession(engine, calls);
  const pipeline = new PipelineOwner({ taffy: session }),
    offset = ViewportOffset.zero();
  const owner = new BuildOwner(
    { clock: { now: () => 0 }, readStatus: () => 'open' },
    () => {},
    () => {},
  );
  let available = 60;
  const rows = SliverPrototypeExtentList.builder({
    prototypeItem: new LayoutBuilder((_, c) => new SizedBox(undefined, c.maxWidth < 100 ? 62 : 40)),
    itemCount: 60,
    itemBuilder: (_, index) => (index < available ? new SizedBox() : null),
    addAutomaticKeepAlives: false,
    addRepaintBoundaries: false,
    addSemanticIndexes: false,
  });
  const viewport = new Viewport({
    offset,
    crossAxisDirection: AxisDirection.right,
    cacheExtent: 10,
    slivers: [
      padded
        ? new SliverPadding({ padding: EdgeInsets.fromLTRB(4, 3, 4, 13), sliver: rows })
        : rows,
    ],
  });
  const element = new Directionality('ltr', viewport).createElement();
  try {
    element.mount(undefined, owner);
    owner.flushBuild();
    const root = (pipeline.rootNode = element.findRenderObject());
    const layout = async (width, pixels, expectedHeight) => {
      calls.length = 0;
      offset.correctBy(pixels - offset.pixels);
      root.markNeedsLayout();
      await pipeline.flushLayout({ width, height: 120 });
      const list = padded ? root.center.child : root.center;
      assert.equal(list.child.size.height, expectedHeight);
      assert.equal(list.firstChild.size.height, expectedHeight);
      assert.equal(
        root.center.geometry.scrollExtent,
        (padded ? 16 : 0) + expectedHeight * available,
      );
      assert.equal(
        list.childScrollOffset(list.firstChild),
        list.indexOf(list.firstChild) * expectedHeight,
      );
    };
    await layout(120, 0, 40);
    await layout(120, 59, 40);
    assert.ok(calls.includes('padded_scroll_start'));
    const finish = padded ? 'padded_list_finish' : 'list_geometry';
    assert.ok(
      !calls.includes('extent_page') && !calls.includes(finish) && !calls.includes('viewport_step'),
    );
    await layout(78, 65, 62);
    assert.ok(calls.includes('extent_page') && calls.includes(finish));
    await layout(78, 14, 62);
    assert.ok(!calls.includes('extent_page') && !calls.includes(finish));
    available = 5;
    await layout(78, 225, 62);
    assert.ok(calls.includes(finish), 'An early end must use the actual child spans');
  } finally {
    pipeline.rootNode = null;
    if (element.mounted) element.unmount();
    pipeline.dispose();
    offset.dispose();
    await session.close();
    engine.close();
  }
}

test('padded prototype rows reuse a prepared scroll and remeasure on resize', () =>
  checkPrototypeScroll(true));
test('unpadded prototype rows reuse a prepared scroll and remeasure on resize', () =>
  checkPrototypeScroll(false));

test('prepared scrolls match the individual engine operations across axis and cache boundaries', () => {
  const engine = webTaffySession(module);
  try {
    for (const [offset, extent, horizontal, reverse] of [
      [-5, 25, true, false],
      [0, 0, false, false],
      [70, 92, true, true],
      [250, 180, false, true],
    ]) {
      const plan = { main: 80, anchor: 0, offset, cache: 30, reverse: false, shrink: false };
      const axis = { main: plan.main, horizontal, reverse };
      const input = {
        plan,
        carousel: null,
        extent,
        axis,
        cross: 30,
        direction: horizontal ? 1 : 2,
        cross_direction: horizontal ? 2 : 1,
        debug: true,
      };
      const result = engine.scrollPlan(input);
      assert.deepEqual(result.plan, engine.viewportPlan(plan));
      assert.deepEqual(
        result.begin,
        engine.viewportStep({ start: result.plan.forward, cursor: null, geometry: null }),
      );
      const d = result.begin.child;
      const { shape } = engine.listGeometry({
        range: {
          scroll: d.scroll,
          paint_extent: d.paint,
          cache_origin: d.origin,
          cache_extent: d.cache,
          from: 0,
          to: extent,
        },
        extent,
        clipped: null,
        children: [],
        policy: 'BoxAdapter',
        overlap: 0,
        last_index: 0,
        paint_last: null,
      });
      assert.deepEqual(result.placement.shape, shape);
      assert.deepEqual(
        result.placement.end,
        engine.viewportStep({
          start: null,
          cursor: result.begin.cursor,
          geometry: {
            axis,
            paint_origin: shape.origin,
            paint: shape.paint,
            visible: shape.paint > 0,
            scroll: shape.scroll,
            layout: shape.layout,
            cache: shape.cache,
            maximum: shape.maximum,
            obstruction: shape.obstruction,
            correction: null,
          },
        }),
      );
      assert.equal(engine.scrollPlan({ ...input, extent: null }).placement, null);
    }
  } finally {
    engine.close();
  }
});
const example = {
  min_width: 0,
  max_width: 40,
  min_height: 0,
  max_height: Infinity,
  horizontal: true,
  flip_main: true,
  flip_cross: false,
  alignment: 'Start',
  run_alignment: 'Start',
  cross_alignment: 'Start',
  spacing: 2,
  run_spacing: 3.5,
  children: [
    { width: 22.5, height: 6 },
    { width: 20, height: 8 },
  ],
};

test('TS packet bytes and installed Rust WASM agree on the same Wrap fixture', () => {
  const bytes = encode_layout_wrap(example, 7);
  const expected = Buffer.from(
    '00000000' + // contract version follows the generated fingerprint
      '78000000' +
      '07000000' +
      '0000000000000000' +
      '0000000000004440' +
      '0000000000000000' +
      '000000000000f07f' +
      '010000000100000000000000000000000000000000000000' +
      '0000000000000040' +
      '0000000000000c40' +
      '02000000' +
      '0000000000803640' +
      '0000000000001840' +
      '0000000000003440' +
      '0000000000002040',
    'hex',
  );
  expected.writeUInt32LE(taffyVersion, 0);
  assert.deepEqual(Buffer.from(bytes), expected);
  assert.throws(() => decode_layout_wrap(bytes.subarray(0, 10), 7));
  const engine = webTaffySession(module);
  assert.deepEqual(engine.layoutWrap(example), {
    size: { width: 22.5, height: 17.5 },
    overflow: false,
    offsets: [
      { x: 0, y: 0 },
      { x: 2.5, y: 9.5 },
    ],
  });
  assert.deepEqual(engine.layoutWrap({ ...example, children: [] }), {
    size: { width: 0, height: 0 },
    overflow: false,
    offsets: [],
  });
  engine.close();
  assert.throws(() => engine.layoutWrap(example), /closed/);
});

class Fixed extends RenderBox {
  constructor(width, height) {
    super();
    this.preferred = { width, height };
  }
  performLayout(c) {
    return c.constrain(this.preferred);
  }
  computeDryLayout(c) {
    return c.constrain(this.preferred);
  }
  computeDryBaseline() {
    return 3;
  }
}

test('an IPC-delayed Wrap publishes one complete layout and keeps dry queries read-only', async () => {
  const engine = webTaffySession(module);
  let resume;
  let calls = 0;
  const session = {
    deferred: true,
    remote: true,
    pipelineRules: engine.pipelineRules,
    compareBox: engine.compareBox,
    compareSliver: engine.compareSliver,
    positionedBaseline: engine.positionedBaseline,
    layoutWrap(input) {
      calls++;
      return new Promise((resolve) => {
        resume = () => resolve(engine.layoutWrap(input));
      });
    },
    close() {},
  };
  const children = [new Fixed(22.5, 6), new Fixed(20, 8)];
  const wrap = new RenderWrap({ textDirection: 'rtl', spacing: 2, runSpacing: 3.5, children });
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(wrap);
  const flush = owner.flushLayout({ width: 40, height: 25 });
  assert.equal(calls, 1);
  assert.equal(wrap.hasSize, false);
  assert.throws(() => wrap.constraints, /constraints/i);
  assert.equal(children[0].hasSize, false);
  resume();
  await flush;
  assert.deepEqual(wrap.size, { width: 40, height: 25 });
  assert.deepEqual(
    children.map((c) => c.layoutOffset),
    [
      { x: 17.5, y: 0 },
      { x: 20, y: 9.5 },
    ],
  );
  await owner.flushLayout({ width: 40, height: 25 });
  assert.equal(calls, 1);
  const dry = wrap.getDryLayout(new BoxConstraints(0, 90));
  resume();
  assert.deepEqual(await dry, { width: 44.5, height: 8 });
  const baseline = wrap.getDryBaseline(new BoxConstraints(0, 90), 'alphabetic');
  resume();
  assert.equal(await baseline, 3);
  assert.deepEqual(children[1].layoutOffset, { x: 20, y: 9.5 });
  const pending = owner.flushLayout({ width: 80, height: 25 }, () => false);
  assert.deepEqual(wrap.size, { width: 40, height: 25 });
  assert.equal(wrap.constraints.maxWidth, 40);
  resume();
  await pending;
  assert.deepEqual(wrap.size, { width: 40, height: 25 });
  assert.equal(wrap.needsLayout, true);
  owner.setRoot(undefined);
  owner.dispose();
  engine.close();
});

test('Wrap, Padding and constrained children share one persistent Rust tree', async () => {
  const wasm = webTaffySession(module);
  const calls = [];
  const session = {
    deferred: false,
    remote: false,
    pipelineRules: wasm.pipelineRules,
    compareBox: wasm.compareBox,
    compareSliver: wasm.compareSliver,
    layoutTree(input) {
      const result = wasm.layoutTree(input);
      calls.push({
        changed: input.changed.length,
        visited: result.visited,
        returned: result.changed.length,
        removed: input.removed.length,
      });
      return result;
    },
    layoutWrap() {
      throw new Error('expected a single tree operation');
    },
    close() {
      wasm.close();
    },
  };
  const leaf = new RenderConstrainedBox(BoxConstraints.tight({ width: 12, height: 14 }));
  const sibling = new RenderConstrainedBox(BoxConstraints.tight({ width: 10, height: 8 }));
  const padded = new RenderPadding({ left: 3, right: 2, top: 1, bottom: 2 }, leaf);
  const root = new RenderWrap({ children: [padded, sibling], spacing: 1, textDirection: 'ltr' });
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(root);
  owner.flushLayout({ width: 30, height: 30 });
  assert.deepEqual(calls, [{ changed: 4, visited: 4, returned: 4, removed: 0 }]);
  assert.deepEqual(padded.size, { width: 17, height: 17 });
  assert.deepEqual(leaf.layoutOffset, { x: 3, y: 1 });
  assert.deepEqual(sibling.layoutOffset, { x: 18, y: 0 });
  owner.flushLayout({ width: 30, height: 30 });
  assert.equal(calls.length, 1);
  leaf.additionalConstraints = BoxConstraints.tight({ width: 20, height: 14 });
  owner.flushLayout({ width: 30, height: 30 });
  assert.deepEqual(calls.at(-1), { changed: 1, visited: 3, returned: 3, removed: 0 });
  assert.deepEqual(sibling.layoutOffset, { x: 0, y: 17 });
  assert.deepEqual(root.getDryLayout(new BoxConstraints(0, 15)), { width: 15, height: 25 });
  assert.deepEqual(sibling.layoutOffset, { x: 0, y: 17 });
  assert.equal(root.getMinIntrinsicWidth(Infinity), 25);
  assert.equal(root.getMaxIntrinsicWidth(Infinity), 36);
  assert.equal(root.getMinIntrinsicHeight(30), 25);
  assert.equal(root.getDryBaseline(new BoxConstraints(0, 30), 'alphabetic'), null);
  root.setChildren([sibling]);
  owner.flushLayout({ width: 30, height: 30 });
  assert.equal(calls.at(-1).removed, 2);
  owner.setRoot(undefined);
  owner.dispose();
  session.close();
});

test('a paragraph leaf is sized from its width rows and asks only for an uncovered width', () => {
  const engine = webTaffySession(module);
  const node = (id, children, extra = {}) => ({
    id,
    text: null,
    fixed: null,
    delegate: null,
    rule: null,
    children,
    constrained: null,
    minimum: null,
    external_revision: null,
    align: null,
    flex: null,
    stack: null,
    padding: null,
    wrap: null,
    ...extra,
  });
  const row = (from, up_to, height, longest_line) => ({
    from,
    up_to,
    height,
    longest_line,
    max_intrinsic: 130,
    alphabetic: 11,
    ideographic: 14,
  });
  const text = (rows, longest_line = false) => ({
    soft_wrap: true,
    ellipsis: false,
    longest_line,
    min_intrinsic: 24,
    max_intrinsic: 130,
    rows,
  });
  const run = (width, changed = [], query = 'Layout', argument = 0) =>
    engine.layoutTree({
      root: 1,
      bounds: {
        min_width: 0,
        max_width: width,
        min_height: 0,
        max_height: 500,
      },
      changed,
      removed: [],
      ready: [],
      request_forecast: false,
      query,
      argument,
    });
  const padding = { left: 0, top: 0, right: 0, bottom: 0 };
  try {
    const rows = [row(57, 60, 48, 56.5), row(130, Infinity, 16, 130)];
    const first = run(60, [
      node(1, [2], { padding }),
      node(2, [], { external_revision: 1, text: text(rows) }),
    ]);
    assert.equal(first.handle, 0);
    assert.deepEqual(first.demands, []);
    assert.ok(first.modeled > 0);
    // The parent basis takes the available width; the row supplies the height.
    assert.deepEqual(first.size, { width: 60, height: 48 });
    assert.deepEqual(run(58).size, { width: 58, height: 48 });
    assert.deepEqual(run(200).size, { width: 130, height: 16 });
    assert.equal(run(200, [], 'MinWidth').scalar, 24);
    assert.equal(run(200, [], 'MaxWidth').scalar, 130);
    assert.equal(run(200, [], 'MinHeight', 59).scalar, 48);

    const uncovered = run(40);
    assert.notEqual(uncovered.handle, 0);
    assert.equal(uncovered.demands.length, 1);
    assert.deepEqual(
      [uncovered.demands[0].id, uncovered.demands[0].kind, uncovered.demands[0].bounds.max_width],
      [2, 'Layout', 40],
    );
    const answered = engine.resumeTree({
      handle: uncovered.handle,
      measured: [{ size: { width: 40, height: 80 }, scalar: null }],
      cancel: false,
    });
    assert.equal(answered.handle, 0);
    assert.deepEqual(answered.size, { width: 40, height: 80 });

    // The longest line is the width basis only when the paragraph asks for it.
    const tight = run(60, [node(2, [], { external_revision: 2, text: text(rows, true) })]);
    assert.deepEqual(tight.size, { width: 56.5, height: 48 });

    assert.throws(() =>
      run(60, [
        node(2, [], {
          external_revision: 3,
          text: text([row(61, 60, 48, 56.5)]),
        }),
      ]),
    );
    assert.throws(() => run(60, [node(2, [], { text: text(rows) })]));
  } finally {
    engine.close();
  }
});

test('laying out a registered subtree at other bounds invalidates its cached parent', () => {
  const engine = webTaffySession(module);
  const bounds = { min_width: 0, max_width: 60, min_height: 0, max_height: 50 };
  const node = (id, children, constrained) => ({
    id,
    text: null,
    fixed: null,
    delegate: null,
    rule: null,
    children,
    constrained,
    minimum: null,
    external_revision: null,
    align: null,
    flex: null,
    stack: null,
    padding: null,
    wrap: null,
  });
  const run = (root, limits, changed = []) =>
    engine.layoutTree({
      root,
      bounds: limits,
      changed,
      removed: [],
      ready: [],
      request_forecast: false,
      query: 'Layout',
      argument: 0,
    });
  try {
    const child = node(2, [], { ...bounds, min_width: 50, max_width: 50 });
    assert.equal(run(1, bounds, [node(1, [2], null), child]).size.width, 50);
    assert.equal(run(1, bounds).visited, 0);
    assert.equal(run(2, { ...bounds, max_width: 20 }).size.width, 20);
    const parent = run(1, bounds);
    assert.equal(parent.visited, 2);
    assert.equal(parent.size.width, 50);
    assert.ok(parent.changed.length || parent.restored.length);
  } finally {
    engine.close();
  }
});

test('Rust Flex resumes in measurement order and preserves its caller after nested work', async () => {
  const wasm = webTaffySession(module);
  const start = {
    bounds: { min_width: 0, max_width: 100, min_height: 0, max_height: 40 },
    check_unbounded: true,
    policy: {
      horizontal: true,
      maximize: true,
      alignment: 'Start',
      cross: 'Baseline',
      flip_main: true,
      flip_cross: false,
      spacing: 4,
      items: [
        { flex: 1, tight: true },
        { flex: 0, tight: false },
      ],
    },
  };
  const first = wasm.layoutFlex({ handle: 0, start, measured: [], cancel: false });
  assert.deepEqual(
    first.requests.map((r) => r.index),
    [1],
  );
  const nested = wasm.layoutFlex({ handle: 0, start, measured: [], cancel: false });
  wasm.layoutFlex({ handle: nested.handle, start: null, measured: [], cancel: true });
  const next = wasm.layoutFlex({
    handle: first.handle,
    start: null,
    measured: [{ size: { width: 26, height: 18 }, baseline: 7 }],
    cancel: false,
  });
  assert.deepEqual(
    next.requests.map((r) => [r.index, r.bounds.min_width, r.bounds.max_width]),
    [[0, 70, 70]],
  );
  assert.throws(
    () => wasm.layoutFlex({ handle: first.handle, start: null, measured: [], cancel: false }),
    /handle/,
  );
  const done = wasm.layoutFlex({
    handle: next.handle,
    start: null,
    measured: [{ size: { width: 70, height: 22 }, baseline: 12 }],
    cancel: false,
  });
  assert.deepEqual(done.result, {
    size: { width: 100, height: 23 },
    baseline: 12,
    used: 100,
    overflow: 0,
    offsets: [
      { x: 30, y: 0 },
      { x: 0, y: 5 },
    ],
  });
  const flex = new RenderFlex(
    'horizontal',
    4,
    [
      { flex: 1, fit: 'tight' },
      { flex: 0, fit: 'loose' },
    ],
    'max',
    'baseline',
    { textBaseline: 'alphabetic', textDirection: 'rtl' },
  );
  flex.setChildren([new Fixed(70, 22), new Fixed(26, 18)]);
  flex.setLayoutSession(wasm);
  await flex.layout(new BoxConstraints(0, 100, 0, 40));
  assert.deepEqual(flex.size, { width: 100, height: 22 });
  assert.deepEqual(flex.children[0].layoutOffset, { x: 30, y: 0 });
  wasm.close();
});

test('mixed tree resumes after the external child and respects a clean second frame', async () => {
  const wasm = webTaffySession(module);
  const order = [];
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    layoutTree: async (q) => {
      const r = wasm.layoutTree(q);
      order.push(['tree', r.demands.length]);
      return r;
    },
    resumeTree: async (q) => {
      order.push(['resume', q.measured.length]);
      return wasm.resumeTree(q);
    },
  };
  class Measured extends Fixed {
    performLayout(c) {
      order.push(['child', c.maxWidth]);
      return super.performLayout(c);
    }
  }
  const child = new Measured(18, 12);
  const inner = new RenderConstrainedBox(new BoxConstraints(), child);
  const root = new RenderPadding({ left: 3, top: 2, right: 4, bottom: 1 }, inner);
  const owner = new PipelineOwner({ taffy: session });
  try {
    owner.setRoot(root);
    await owner.flushLayout({ width: 35, height: 28 });
    assert.deepEqual(order, [
      ['tree', 1],
      ['child', 28],
      ['resume', 1],
    ]);
    assert.deepEqual(inner.layoutOffset, { x: 3, y: 2 });
    await owner.flushLayout({ width: 35, height: 28 });
    assert.equal(order.length, 3);
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    wasm.close();
  }
});

test('grid pages preserve reverse-axis tile positions, row boundaries and partial final rows', () => {
  const session = webTaffySession(module);
  try {
    const tile = session.gridMetrics({
      cross_extent: 150,
      fixed_count: null,
      maximum: 48,
      main_spacing: 2,
      cross_spacing: 2,
      ratio: 2,
      main_extent: 15,
      reverse: true,
    });
    const q = { tile, from: 17, end: 34, child_count: 7, page_start: null, page_length: 128 };
    const result = session.gridPage(q);
    assert.equal(tile.count, 3);
    assert.equal(result.first, 3);
    assert.equal(result.last, 5);
    assert.equal(result.total, 49);
    assert.equal(result.offsets.length, 3);
    assert.equal(result.offsets[0].y, 17);
    assert.ok(Math.abs(result.offsets[0].x - 2 * tile.cross_stride) < 1e-10);
    assert.equal(session.gridPage({ ...q, child_count: 0 }).total, 0);
  } finally {
    session.close();
  }
});

test('retrying a discarded mixed-tree frame publishes offsets omitted from the second Rust diff', async () => {
  const wasm = webTaffySession(module);
  let current = true;
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    layoutTree: async (q) => wasm.layoutTree(q),
    resumeTree: async (q) => {
      const reply = wasm.resumeTree(q);
      if (!reply.handle) current = false;
      return reply;
    },
  };
  const child = new Fixed(20, 10),
    padding = new RenderPadding(
      { left: 12, right: 4, top: 7, bottom: 1 },
      new RenderConstrainedBox(new BoxConstraints(), child),
    );
  const owner = new PipelineOwner({ taffy: session });
  try {
    owner.setRoot(padding);
    await owner.flushLayout({ width: 48, height: 24 }, () => current);
    assert.equal(current, false);
    assert.equal(child.hasSize, false);
    assert.deepEqual(child.layoutOffset, { x: 0, y: 0 });
    await owner.flushLayout({ width: 48, height: 24 });
    assert.deepEqual(padding.child.layoutOffset, { x: 12, y: 7 });
    assert.deepEqual(child.size, { width: 32, height: 16 });
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    wasm.close();
  }
});

test('a superseded viewport cancels its Rust measurement handle before calling the child', async () => {
  const wasm = webTaffySession(module);
  const requested = Promise.withResolvers(),
    release = Promise.withResolvers();
  const resumed = [],
    measured = [];
  let first = true,
    current = true;
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    async layoutTree(input) {
      const reply = wasm.layoutTree(input);
      if (first && reply.handle) {
        first = false;
        requested.resolve(reply.handle);
        await release.promise;
      }
      return reply;
    },
    async resumeTree(input) {
      resumed.push(input);
      return wasm.resumeTree(input);
    },
  };
  class Child extends Fixed {
    performLayout(c) {
      measured.push(c.maxWidth);
      return super.performLayout(c);
    }
  }
  const child = new Child(20, 10);
  const root = new RenderPadding(
    { left: 3, top: 0, right: 3, bottom: 0 },
    new RenderConstrainedBox(new BoxConstraints(), child),
  );
  const owner = new PipelineOwner({ taffy: session });
  try {
    owner.setRoot(root);
    const old = owner.flushLayout({ width: 50, height: 20 }, () => current);
    const handle = await requested.promise;
    current = false;
    release.resolve();
    await old;
    assert.deepEqual(resumed, [{ handle, measured: [], cancel: true }]);
    assert.deepEqual(measured, []);
    assert.equal(owner.didPublishLayout, false);
    await owner.flushLayout({ width: 70, height: 20 });
    assert.deepEqual(measured, [64]);
    assert.equal(child.size.width, 64);
    assert.equal(owner.didPublishLayout, true);
  } finally {
    release.resolve();
    owner.setRoot(undefined);
    owner.dispose();
    wasm.close();
  }
});

test('a mixed tree measures flex phases once and resumes the containing padding and alignment', async () => {
  const wasm = webTaffySession(module),
    operations = [],
    children = [];
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    layoutTree: async (q) => {
      operations.push('layout');
      return wasm.layoutTree(q);
    },
    resumeTree: async (q) => {
      operations.push('resume');
      return wasm.resumeTree(q);
    },
  };
  class Measured extends Fixed {
    constructor(name, width, height) {
      super(width, height);
      this.name = name;
    }
    performLayout(c) {
      children.push([this.name, c.minWidth, c.maxWidth]);
      return super.performLayout(c);
    }
  }
  const fixed = new Measured('natural', 12, 10),
    flexible = new Measured('remaining', 0, 8);
  const row = new RenderFlex(
    'horizontal',
    2,
    [
      { flex: 1, fit: 'tight' },
      { flex: 0, fit: 'loose' },
    ],
    'max',
    'center',
    { textDirection: 'ltr' },
  );
  row.setChildren([flexible, fixed]);
  const align = new RenderPositionedBox({ child: row, widthFactor: 1, heightFactor: 1 });
  const root = new RenderPadding({ left: 5, top: 2, right: 5, bottom: 2 }, align);
  const owner = new PipelineOwner({ taffy: session });
  try {
    owner.setRoot(root);
    await owner.flushLayout({ width: 74, height: 34 });
    assert.deepEqual(operations, ['layout', 'resume', 'resume']);
    assert.deepEqual(children, [
      ['natural', 0, Infinity],
      ['remaining', 50, 50],
    ]);
    assert.deepEqual(fixed.layoutOffset, { x: 52, y: 0 });
    assert.deepEqual(flexible.layoutOffset, { x: 0, y: 1 });
    assert.deepEqual(row.layoutOffset, { x: 0, y: 10 });
    assert.deepEqual(align.layoutOffset, { x: 5, y: 2 });
    await owner.flushLayout({ width: 74, height: 34 });
    assert.equal(operations.length, 3);
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    wasm.close();
  }
});

test('viewport sequences preserve reverse growth, cache clipping and scroll correction', () => {
  const session = webTaffySession(module);
  try {
    const centered = session.viewportPlan({
      main: 590,
      anchor: 0,
      offset: 0,
      cache: 250,
      reverse: false,
      shrink: false,
    });
    assert.ok(Object.is(centered.forward.scroll, 0));
    assert.ok(Object.is(centered.forward.overlap, -0));
    const plan = session.viewportPlan({
      main: 200,
      anchor: 0.5,
      offset: 30,
      cache: 40,
      reverse: true,
      shrink: false,
    });
    assert.deepEqual(plan.reverse, {
      scroll: 0,
      overlap: 0,
      layout: 130,
      paint: 70,
      cache: 110,
      origin: 0,
    });
    assert.deepEqual(plan.forward, {
      scroll: 0,
      overlap: 0,
      layout: 70,
      paint: 130,
      cache: 170,
      origin: 0,
    });
    const start = session.viewportStep({ start: plan.forward, cursor: null, geometry: null });
    assert.equal(start.child.paint, 130);
    const next = session.viewportStep({
      start: null,
      cursor: start.cursor,
      geometry: {
        maximum: 35,
        obstruction: 4,
        axis: { main: 200, horizontal: false, reverse: true },
        correction: null,
        paint_origin: -4,
        paint: 24,
        scroll: 40,
        layout: 20,
        cache: 30,
        visible: true,
      },
    });
    assert.equal(next.offset, 66);
    assert.deepEqual(next.physical, { x: 0, y: 110 });
    assert.equal(next.child.preceding, 40);
    assert.equal(next.cursor.shrink, 35);
    assert.equal(next.cursor.obstruction, 4);
    assert.equal(next.child.paint, 110);
    const corrected = session.viewportStep({
      start: null,
      cursor: next.cursor,
      geometry: {
        maximum: 35,
        obstruction: 4,
        axis: { main: 200, horizontal: false, reverse: true },
        correction: -3,
        paint_origin: 0,
        paint: 0,
        scroll: 0,
        layout: 0,
        cache: 0,
        visible: false,
      },
    });
    assert.equal(corrected.correction, -3);
    assert.equal(corrected.offset, null);
    assert.deepEqual(
      session.sliverRange({
        scroll: 25,
        paint_extent: 30,
        cache_origin: -10,
        cache_extent: 45,
        from: 5,
        to: 48,
      }),
      { paint: 23, cache: 33 },
    );
    assert.equal(
      session.prepareParagraph({
        bounds: { min_width: Infinity, max_width: Infinity, min_height: 0, max_height: Infinity },
        soft_wrap: true,
        ellipsis: false,
        intrinsic: false,
      }).min_width,
      Infinity,
    );
  } finally {
    session.close();
  }
});

test('one async delegate can serve two views and recover after a child throws', async () => {
  const order = [];
  let release,
    fail = true;
  const gate = new Promise((resolve) => (release = resolve));
  class Delegate extends MultiChildLayoutDelegate {
    async performLayout(parent) {
      order.push('enter ' + parent.width);
      const first = await this.layoutChild(
        'a',
        new BoxConstraints(0, parent.width, 0, parent.height),
      );
      if (parent.width === 50) await gate;
      const second = await this.layoutChild(
        'b',
        BoxConstraints.tight({ width: first.width + 1, height: first.height }),
      );
      this.positionChild('b', { x: first.width, y: parent.height - second.height });
      order.push('exit ' + parent.width);
    }
    shouldRelayout() {
      return false;
    }
  }
  class Second extends Fixed {
    performLayout(c) {
      if (fail) {
        fail = false;
        throw Error('child measurement failed');
      }
      return super.performLayout(c);
    }
  }
  const delegate = new Delegate();
  const view = (width) => {
    const session = webTaffySession(module),
      owner = new PipelineOwner({ taffy: session });
    const a = new Fixed(width / 5, 4),
      b = new Second(1, 1);
    const box = new RenderCustomMultiChildLayoutBox(delegate, [a, b]);
    a.parentData.id = 'a';
    b.parentData.id = 'b';
    owner.setRoot(box);
    return { b, owner, session, layout: () => owner.flushLayout({ width, height: 12 }) };
  };
  const first = view(50),
    second = view(80);
  try {
    const one = first.layout(),
      two = second.layout();
    await Promise.resolve();
    assert.deepEqual(order, ['enter 50']);
    release();
    await assert.rejects(one, /child measurement failed/);
    await two;
    assert.deepEqual(order, ['enter 50', 'enter 80', 'exit 80']);
    assert.deepEqual(second.b.layoutOffset, { x: 16, y: 8 });
    assert.equal(first.b.hasSize, false);
    await first.layout();
    assert.deepEqual(first.b.layoutOffset, { x: 10, y: 8 });
  } finally {
    release();
    for (const v of [first, second]) {
      v.owner.setRoot(undefined);
      v.owner.dispose();
      v.session.close();
    }
  }
});

test('new box constraints are checked by the engine before the layout hook and custom constraints keep their hooks', async () => {
  const impl = webTaffySession(module),
    events = [];
  let release,
    delayed = true;
  const session = {
    ...impl,
    deferred: true,
    remote: true,
    compareBox(q) {
      events.push('check');
      if (!delayed) return impl.compareBox(q);
      return new Promise((resolve) => {
        release = () => resolve(impl.compareBox(q));
      });
    },
  };
  class Leaf extends Fixed {
    performLayout(c) {
      events.push('layout');
      return super.performLayout(c);
    }
  }
  const leaf = new Leaf(7, 12);
  leaf.setLayoutSession(session);
  try {
    const pending = leaf.layout(new BoxConstraints(0, 17, 0, 20));
    assert.deepEqual(events, ['check']);
    assert.equal(leaf.hasSize, false);
    assert.throws(() => leaf.layout(new BoxConstraints(0, 17, 0, 20)), /reentrant|active/);
    release();
    await pending;
    delayed = false;
    await leaf.layout(new BoxConstraints(0, 17, 0, 20));
    assert.deepEqual(events, ['check', 'layout']);
    await assert.rejects(
      async () => leaf.layout(new BoxConstraints(3, 2)),
      /BoxConstraints|valid|normal/i,
    );
    assert.deepEqual(leaf.size, { width: 7, height: 12 });
    class Custom extends BoxConstraints {
      debugAssertIsValid(o) {
        events.push('custom valid');
        return super.debugAssertIsValid(o);
      }
      equals(other) {
        events.push('custom equals');
        return super.equals(other);
      }
    }
    await leaf.layout(new Custom(0, 18, 0, 20));
    assert.ok(events.includes('custom equals'));
    assert.ok(events.indexOf('custom valid') < events.indexOf('custom equals'));
  } finally {
    leaf.dispose();
    impl.close();
  }
});

test('external dry measurements can disagree with a published wet layout', () => {
  const session = webTaffySession(module);
  class Leaf extends Fixed {
    computeDryLayout(c) {
      return c.constrain({ width: 7, height: 9 });
    }
  }
  const leaf = new Leaf(40, 16);
  const box = new RenderPadding({ left: 2, top: 3, right: 2, bottom: 3 }, leaf);
  box.setLayoutSession(session);
  try {
    const c = new BoxConstraints(0, 80, 0, 80);
    box.layout(c);
    assert.deepEqual(box.size, { width: 44, height: 22 });
    assert.deepEqual(box.getDryLayout(c), { width: 11, height: 15 });
    assert.deepEqual(leaf.size, { width: 40, height: 16 });
    assert.deepEqual(leaf.layoutOffset, { x: 2, y: 3 });
  } finally {
    session.close();
  }
});

test('a mixed Wrap preserves per-child intrinsic inputs and baseline types', () => {
  const session = webTaffySession(module),
    queries = [];
  class Leaf extends Fixed {
    computeMinIntrinsicWidth(value) {
      queries.push(value);
      return 13;
    }
    computeMaxIntrinsicWidth(value) {
      queries.push(value);
      return 17;
    }
    computeDryBaseline(_c, kind) {
      return kind === 'alphabetic' ? 3 : 7;
    }
    computeDistanceToActualBaseline(kind) {
      return kind === 'alphabetic' ? 3 : 7;
    }
  }
  const leaf = new Leaf(10, 12),
    p = new RenderPadding({ left: 2, top: 4, right: 2, bottom: 1 }, leaf);
  const root = new RenderWrap({ children: [p], textDirection: 'ltr' });
  root.setLayoutSession(session);
  try {
    const c = new BoxConstraints(0, 80);
    root.layout(c);
    assert.equal(root.getMinIntrinsicWidth(Infinity), 17);
    assert.equal(root.getMaxIntrinsicWidth(Infinity), 21);
    assert.deepEqual(queries, [Infinity, Infinity]);
    assert.equal(root.getDryBaseline(c, 'ideographic'), 11);
    assert.equal(root.getDistanceToActualBaseline('alphabetic'), 7);
  } finally {
    session.close();
  }
});

test('section offsets retain fractional boundaries and measured heights across width changes and reattachment', async () => {
  const first = webTaffySession(module),
    second = webTaffySession(module),
    observer = () => {};
  const index = new SectionExtentIndex(4, { estimatedExtent: 3.2 });
  try {
    index._attach(observer);
    assert.equal(await index.indexAtOffset(6.4, first), 2);
    await index._configure(100, null, null, 'vertical', first);
    await index._measure(0, 0, first);
    await index._measure(1, 2.4, first);
    const boundary = index.prefix(2);
    assert.deepEqual(await index.ranks([0, boundary - 0.01, boundary, 100], first), [1, 1, 2, 3]);
    assert.equal(await index.indexAtOffset(boundary, first), 2);
    await index._configure(160, null, null, 'vertical', first);
    assert.equal(index.measurement(1), 'invalidated');
    await index._measure(1, 5.3, first);
    await index._configure(100, null, null, 'vertical', first);
    assert.equal(index.measurement(1), 'measured');
    assert.equal(index.prefix(2), boundary);
    index._detach(observer);
    index._attach(observer);
    await index._configure(100, null, null, 'vertical', second);
    assert.equal(index.prefix(2), boundary);
    assert.deepEqual(await index.ranks([boundary], second), [2]);
  } finally {
    index._detach(observer);
    first.close();
    second.close();
  }
});
test('a detached section index closes a late native handle and can reopen', async () => {
  const wasm = webTaffySession(module),
    observer = () => {},
    index = new SectionExtentIndex(3);
  let resolve, late;
  const closed = [];
  const delayed = {
    ...wasm,
    sectionOpen(q) {
      return new Promise((done) => {
        resolve = () => {
          late = wasm.sectionOpen(q);
          done(late);
        };
      });
    },
    sectionClose(id) {
      closed.push(id);
      return wasm.sectionClose(id);
    },
  };
  try {
    index._attach(observer);
    const opening = index._configure(300, null, null, 'vertical', delayed);
    const lookup = index.ranks([0], delayed);
    index._detach(observer);
    resolve();
    await assert.rejects(opening, /detached/);
    await assert.rejects(lookup, /detached/);
    assert.deepEqual(closed, [late.handle]);
    index._attach(observer);
    await index._configure(300, null, null, 'vertical', wasm);
    assert.deepEqual(await index.ranks([601], wasm), [2]);
  } finally {
    index._detach(observer);
    wasm.close();
  }
});

test('list paint positions reflect leading gaps, reverse growth and fixed list overflow', () => {
  const session = webTaffySession(module);
  try {
    const query = {
      range: { scroll: 10, paint_extent: 20, cache_origin: -5, cache_extent: 40, from: 16, to: 41 },
      extent: 41,
      clipped: null,
      policy: 'Grid',
      overlap: 0,
      last_index: 3,
      paint_last: null,
      children: [
        { offset: 0, extent: 9 },
        { offset: 16, extent: 5 },
        { offset: 30, extent: 9 },
      ],
    };
    const placed = session.listGeometry(query);
    assert.equal(placed.shape.paint, 20);
    assert.equal(placed.shape.cache, 25);
    assert.deepEqual(placed.positions, [
      { main: -10, reverse: 21, visible: false },
      { main: 6, reverse: 9, visible: true },
      { main: 20, reverse: -9, visible: false },
    ]);
    const fixed = session.listGeometry({
      ...query,
      range: { ...query.range, scroll: 0 },
      policy: 'Fixed',
      paint_last: 3,
    });
    assert.equal(fixed.shape.overflow, true);
    assert.equal(fixed.shape.paint, 4);
    assert.equal(session.wheelExtent({ count: 4, item: 16 }).maximum, 48);
    assert.equal(session.wheelExtent({ count: 0, item: 16 }).intrinsic, 0);
    assert.deepEqual(session.wheelExtent({ count: null, item: 16 }), {
      intrinsic: 0,
      minimum: -Infinity,
      maximum: Infinity,
    });
  } finally {
    session.close();
  }
});

test('finite grid windows keep partial leading cells, overscroll and zero-column windows bounded', () => {
  const view = webTaffySession(module);
  const axes = {
    viewport: { width: 90, height: 60 },
    cell: { width: 20, height: 15 },
    columns: 10,
    rows: 8,
  };
  try {
    assert.deepEqual(view.gridDimensions(axes), { width: 110, height: 60 });
    const position = { axes, pixels: { x: 41, y: 17 }, cache: 2 };
    const window = view.gridWindow(position);
    assert.equal(window.first_column, 1);
    assert.equal(window.first_row, 1);
    assert.deepEqual(window.xs, [-21, -1, 19, 39, 59, 79]);
    assert.deepEqual(window.ys, [-2, 13, 28, 43, 58]);
    assert.deepEqual(
      view.gridWindow({ ...position, axes: { ...axes, rows: 9000000000, columns: 0 } }).ys,
      [],
    );
    assert.equal(
      view.gridWindow({ ...position, axes: { ...axes, rows: 999, columns: 999 }, cache: 20000 })
        .oversize,
      true,
    );
  } finally {
    view.close();
  }
});
test('pinned and stretched header geometry and reverse fill positions agree with their child constraints', () => {
  const session = webTaffySession(module),
    view = {
      scroll: 40,
      paint: 90,
      cache: 160,
      cache_origin: -10,
      preceding: 60,
      overlap: 4,
      viewport: 100,
    };
  try {
    const header = session.persistentHeader({
      view,
      minimum: 24,
      maximum: 80,
      pinned: true,
      floating: true,
      stretch: false,
      previous: 46,
      effective: 36,
      upright: true,
    });
    assert.equal(header.effective, 30);
    assert.equal(header.extent, 50);
    assert.equal(header.geometry.layout, 40);
    assert.equal(header.geometry.paint, 50);
    assert.equal(header.geometry.origin, 4);
    assert.equal(header.overlaps, true);
    const fill = session.fillRemaining({
      view: { ...view, overlap: -12 },
      scroll_body: false,
      overscroll: true,
      intrinsic: 64,
      upright: false,
    });
    assert.equal(fill.extent, 76);
    assert.equal(fill.geometry.paint, 36);
    assert.equal(fill.geometry.layout, 24);
    assert.equal(fill.position, 0);
  } finally {
    session.close();
  }
});

function shapedTextFixture() {
  const resources = new ResourceRegistry(),
    font = resources.allocateId('font');
  resources.register({ ...font, kind: 'font' }, () => {});
  const text = {
    layout(input) {
      const resource = resources.allocateId('paragraph');
      resources.register({ ...resource, kind: 'paragraph' }, () => {});
      return {
        resource,
        input,
        indexUnit: 'utf16',
        width: input.width,
        height: 12,
        alphabeticBaseline: 9,
        ideographicBaseline: 10,
        minIntrinsicWidth: 8,
        maxIntrinsicWidth: 72,
        longestLine: 72,
        overflow: false,
        unresolvedGlyphs: 0,
        lines: [],
      };
    },
    hit(layout) {
      return { position: layout.input.width >= 100 ? 1 : 0, affinity: 'downstream' };
    },
    glyphAt(layout) {
      return {
        start: 0,
        end: 1,
        direction: 'ltr',
        bounds: { x: layout.input.width / 4, y: 1, width: 3, height: 9 },
      };
    },
  };
  return { resources, font, text };
}

test('sibling rows measure paragraphs when first laid out and resize them from shared width rows', async () => {
  const engine = webTaffySession(module);
  const packets = [];
  const session = {
    ...engine,
    deferred: true,
    remote: true,
    async layoutTree(request) {
      packets.push(request.ready.length);
      return engine.layoutTree(request);
    },
    async layoutPreparedTree(packet) {
      packets.push({ prepared: packet.prepared.length, ready: packet.request.ready.length });
      return engine.layoutPreparedTree(packet);
    },
    async resumeTree(request) {
      packets.push('resume');
      return engine.resumeTree(request);
    },
  };
  const { resources, font, text } = shapedTextFixture();
  function paragraph(width) {
    const backend = {
      ...text,
      layout(input) {
        const result = text.layout(input);
        const lineWidth = Math.min(input.width, width);
        return {
          ...result,
          width: lineWidth,
          longestLine: lineWidth,
          maxIntrinsicWidth: width,
          minIntrinsicWidth: width,
        };
      },
    };
    return new RenderParagraph(
      new TextSpan({ text: 'item' }),
      { textDirection: 'ltr' },
      { resources, font, text: backend, scale: 1 },
    );
  }
  function row(width, spacing = 2) {
    const box = new RenderFlex(
      'horizontal',
      spacing,
      [
        { flex: 0, fit: 'loose' },
        { flex: 1, fit: 'tight' },
      ],
      'max',
      'center',
      { textDirection: 'ltr' },
    );
    box.setChildren([paragraph(width), paragraph(20)]);
    return box;
  }
  class Parent extends RenderBox {
    performLayout(c) {
      return layoutSteps(this, function* () {
        for (const child of this.children)
          yield* readLayout(child.layout(c, { parentUsesSize: true }));
        return c.biggest;
      });
    }
  }
  const parent = new Parent();
  const rows = [row(12), row(12), row(27), row(27, 5)];
  parent.setChildren(rows);
  const owner = new PipelineOwner({ taffy: session });
  try {
    owner.setRoot(parent);
    await owner.flushLayout({ width: 70, height: 24 });
    assert.deepEqual(packets, [0, 'resume', 'resume', 2, 1, 'resume', 0, 'resume', 'resume']);
    assert.deepEqual(
      rows.map((box) => box.children[1].size.width),
      [56, 56, 41, 38],
    );
    assert.deepEqual(
      rows.map((box) => box.children[1].layoutOffset.x),
      [14, 14, 29, 32],
    );
    packets.length = 0;
    await owner.flushLayout({ width: 90, height: 28 });
    // Each unwrapped paragraph shared its width row after the first layout, so
    // the engine sizes every row without a measurement round trip. The second
    // row equals the first, so its placement joins the next request.
    assert.deepEqual(packets, [0, { prepared: 1, ready: 2 }, 0]);
    assert.deepEqual(
      rows.map((box) => box.children[1].size.width),
      [76, 76, 61, 58],
    );
    packets.length = 0;
    await owner.flushLayout({ width: 110, height: 28 });
    assert.deepEqual(packets, [0, { prepared: 1, ready: 2 }, 0]);
    assert.deepEqual(
      rows.map((box) => box.children[1].size.width),
      [96, 96, 81, 78],
    );
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    for (const box of rows) {
      const leaves = [...box.children];
      box.setChildren([]);
      for (const leaf of leaves) leaf.dispose();
    }
    engine.close();
    resources.dispose();
  }
});

test('focused IME queries use the last painted paragraph while native layout shapes a new width', async () => {
  const wasm = webTaffySession(module);
  let hold = false,
    release;
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    measuredSize(q) {
      return hold
        ? new Promise((resolve) => {
            release = () => resolve(wasm.measuredSize(q));
          })
        : wasm.measuredSize(q);
    },
  };
  const { resources, font, text } = shapedTextFixture();
  class Editor extends RenderEditable {
    get coreEditingGeometry() {
      return {
        coordinates: 'editable-local',
        epoch: 1,
        width: this.size.width,
        height: this.size.height,
        caret: { x: 0, y: 0, width: 1, height: 8 },
        caretBaseline: { x: 0, y: 7 },
        selectionRects: [],
      };
    }
  }
  const owner = new PipelineOwner({ taffy: session }),
    editor = new Editor(),
    id = { id: 'ime-layout', generation: 1 };
  const metrics = {
    logicalWidth: 200,
    logicalHeight: 100,
    scale: 1,
    viewportGeneration: 1,
    nativeSurfaceGeneration: null,
  };
  try {
    const layout = {
      context: { resources, font, text, scale: 1 },
      options: { text: new TextSpan({ text: 'x' }), textDirection: 'ltr' },
      expands: true,
      maxLines: null,
      minLines: null,
    };
    editor.textLayout = layout;
    editor.editingValue = {
      selection: { anchor: 0, focus: 0 },
      composing: { status: 'none' },
      focused: true,
      cursorVisible: true,
    };
    owner.setRoot(editor);
    await owner.flushLayout({ width: 80, height: 30 });
    editor.commitTextInputGeometries({ owner: id, metrics }).commit();
    const original = editor.readTextInputGeometry(id, metrics),
      rect = editor.getCharacterBounds(0, 1)[0];
    assert.ok(original);
    assert.equal(rect.x, 20);
    editor.textLayout = {
      ...layout,
      options: { ...layout.options, text: new TextSpan({ text: 'x' }) },
    };
    editor.editingValue = {
      selection: { anchor: 0, focus: 1 },
      composing: { status: 'none' },
      focused: true,
      cursorVisible: false,
    };
    assert.equal(editor.needsLayout, false, 'moving a handle must retain the shaped paragraph');
    hold = true;
    const pending = owner.flushLayout({ width: 120, height: 30 });
    assert.equal(typeof release, 'function');
    assert.equal(editor.readTextInputGeometry(id, metrics), original);
    assert.equal(editor.getCharacterBounds(0, 1)[0].x, 20);
    hold = false;
    release();
    await pending;
    const next = editor.commitTextInputGeometries({ owner: id, metrics });
    assert.equal(editor.readTextInputGeometry(id, metrics, next.token).clip.width, 120);
    next.commit();
    assert.equal(editor.getCharacterBounds(0, 1)[0].x, 30);
  } finally {
    owner.setRoot(undefined);
    editor.dispose();
    owner.dispose();
    wasm.close();
    resources.dispose();
  }
});

test('a repeated linear policy publishes its actual external measurement with the prepared tree', async () => {
  const wasm = webTaffySession(module),
    calls = [];
  const session = {
    ...wasm,
    publishPreparedTrees(items) {
      calls.push([
        'prepared',
        ...items.flatMap((item) => item.leaves.map((leaf) => leaf.size.width)),
      ]);
      return wasm.publishPreparedTrees(items);
    },
    layoutTree(q) {
      calls.push(['start', q.ready[0]?.size.width ?? null]);
      return wasm.layoutTree(q);
    },
    resumeTree(q) {
      calls.push(['resume']);
      return wasm.resumeTree(q);
    },
  };
  const child = new Fixed(18, 8),
    inner = new RenderConstrainedBox(new BoxConstraints(), child),
    root = new RenderPadding({ left: 2, top: 1, right: 2, bottom: 1 }, inner),
    owner = new PipelineOwner({ taffy: session });
  try {
    owner.setRoot(root);
    await owner.flushLayout({ width: 40, height: 24 });
    await owner.flushLayout({ width: 60, height: 24 });
    await owner.flushLayout({ width: 40, height: 24 });
    assert.deepEqual(calls, [
      ['start', null],
      ['resume'],
      ['start', null],
      ['resume'],
      ['prepared', 36],
    ]);
    assert.deepEqual(child.size, { width: 36, height: 22 });
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    wasm.close();
  }
});
test('fixed carousel scroll plan agrees with scalar edge lookup and the actual visible child spans', () => {
  const engine = webTaffySession(module);
  try {
    for (const [scroll, count, horizontal, reverse] of [
      [0, 20, true, false],
      [31.5, 20, true, false],
      [179.999, 20, false, true],
      [180, 3, true, true],
      [0, 1, false, false],
      [0, 0, true, false],
      [720, 3, true, false],
    ]) {
      const input = {
        plan: { main: 375, anchor: 0, offset: scroll, cache: 0, reverse: false, shrink: false },
        carousel: { count, item: 180, shrink: 100 },
        extent: null,
        axis: { main: 375, horizontal, reverse },
        cross: 150,
        direction: horizontal ? (reverse ? 3 : 1) : reverse ? 0 : 2,
        cross_direction: horizontal ? 2 : 1,
        debug: true,
      };
      const prepared = engine.scrollPlan(input);
      const original = engine.carouselPlan({
        viewport: 375,
        paint: 375,
        scroll,
        item: 180,
        weights: [],
        consume: false,
        shrink: 100,
        window: null,
      });
      const lookup = (kind, value) =>
        engine.carouselLookup({ plan: original, kind, value, exhausted: false });
      const { page, ...edges } = prepared.carousel;
      assert.deepEqual({ ...edges, page: null }, original);
      if (original.first >= count) {
        assert.equal(page, null);
        continue;
      }
      const last = Math.min(original.last, count - 1);
      assert.equal(page.rows.length, last - original.first + 1);
      const children = page.rows.map(({ offset, extent, bounds }, i) => {
        const index = original.first + i;
        assert.equal(offset, lookup('Offset', index));
        assert.equal(
          extent,
          original.slots.find((slot) => slot.index === index)?.extent ?? original.step,
        );
        assert.deepEqual(
          [bounds.min_width, bounds.max_width, bounds.min_height, bounds.max_height],
          horizontal ? [extent, extent, 150, 150] : [150, 150, extent, extent],
        );
        return { offset, extent };
      });
      assert.equal(page.trailing, lookup('Trailing', last));
      const list = engine.listGeometry({
        children,
        policy: 'Fixed',
        clipped: null,
        overlap: 0,
        last_index: last,
        paint_last: original.last,
        extent: lookup('Total', count),
        range: {
          scroll,
          paint_extent: 375,
          cache_origin: 0,
          cache_extent: 375,
          from: children[0].offset,
          to: page.trailing,
        },
      });
      assert.deepEqual(page.placement, list);
      assert.deepEqual(prepared.placement.shape, list.shape);
    }
    const many = engine.carouselPlan({
      viewport: 256,
      paint: 256,
      scroll: 0,
      item: 1,
      weights: [],
      consume: false,
      shrink: 0,
      window: { count: 1000, cross: 20, horizontal: true },
    });
    assert.equal(many.page, null);
    assert.equal(
      engine.carouselLookup({ plan: many, kind: 'Offset', value: 129, exhausted: false }),
      129,
    );
  } finally {
    engine.close();
  }
});

test('weighted carousel extents interpolate around the first maximum in both terminal and cached space', () => {
  const view = webTaffySession(module);
  try {
    const plan = view.carouselPlan({
      viewport: 120,
      paint: 120,
      scroll: 10,
      item: null,
      weights: [1, 3, 2],
      consume: true,
      shrink: 4,
      window: null,
    });
    assert.deepEqual(
      plan.slots.map((s) => [s.index, s.offset, s.extent]),
      [
        [-1, 10, 10],
        [0, 20, 40],
        [1, 60, 50],
        [2, 110, 20],
      ],
    );
    const lookup = (kind, value, exhausted = false) =>
      view.carouselLookup({ plan, kind, value, exhausted });
    assert.equal(lookup('Maximum', 60), 0);
    assert.equal(lookup('Offset', 3), 130);
    assert.equal(lookup('Trailing', 2, true), 190);
    const fixed = view.carouselPlan({
      viewport: 100,
      paint: 100,
      scroll: 25,
      item: 40,
      weights: [],
      consume: false,
      shrink: 8,
      window: null,
    });
    assert.deepEqual(
      fixed.slots.map((s) => [s.index, s.offset, s.extent]),
      [
        [0, 20, 20],
        [3, 120, 20],
      ],
    );
  } finally {
    view.close();
  }
});

test('single-child delegate resumes each size, constraint and position callback in the originating view', async () => {
  let unblock;
  const gate = new Promise((resolve) => {
    unblock = resolve;
  });
  const calls = [];
  class Shared extends SingleChildLayoutDelegate {
    async getSize(c) {
      const engine = this.layoutEngine;
      calls.push('size ' + c.maxWidth);
      if (c.maxWidth === 40) await gate;
      assert.equal(this.layoutEngine, engine);
      return c.biggest;
    }
    async getConstraintsForChild(c) {
      calls.push('child ' + c.maxWidth);
      return c.loosen();
    }
    async getPositionForChild(size, child) {
      calls.push('position ' + size.width);
      await Promise.resolve();
      return this.layoutEngine.toolbarPosition({
        kind: 'Desktop',
        size,
        child,
        above: { x: 100, y: 20 },
        below: { x: 0, y: 0 },
        fits_above: null,
      });
    }
    shouldRelayout() {
      return false;
    }
  }
  const shared = new Shared();
  const views = [40, 60].map((width) => {
    const session = webTaffySession(module),
      owner = new PipelineOwner({ taffy: session });
    const child = new Fixed(8, 4);
    owner.setRoot(new RenderCustomSingleChildLayoutBox(shared, child));
    return { width, session, owner, child };
  });
  try {
    const pending = views.map(({ owner, width }) => owner.flushLayout({ width, height: 16 }));
    assert.deepEqual(calls, ['size 40']);
    assert.equal(views[0].child.hasSize, false);
    unblock();
    await Promise.all(pending);
    for (const { width, child } of views) {
      const order = calls.filter((call) => call.endsWith(' ' + width));
      assert.deepEqual(order, ['size ' + width, 'child ' + width, 'position ' + width]);
      assert.deepEqual(child.layoutOffset, { x: width - 8, y: 12 });
    }
  } finally {
    unblock();
    for (const { owner, session } of views) {
      owner.setRoot(undefined);
      owner.dispose();
      session.close();
    }
  }
});

test('toolbar overflow and page cursors preserve hidden actions, RTL and repeated item measurement', () => {
  const session = webTaffySession(module);
  const bounds = { min_width: 0, max_width: 100, min_height: 0, max_height: 50 };
  try {
    const children = [
      [20, 12],
      [45, 10],
      [45, 8],
      [12, 5],
    ].map(([width, height]) => ({ width, height }));
    const q = {
      bounds,
      count: 4,
      open: false,
      above: true,
      rtl: true,
      children: children.slice(0, 3),
    };
    const closed = session.materialToolbar(q);
    assert.deepEqual(closed.visible, [0, 1]);
    assert.deepEqual(
      closed.positions.map((p) => [p.index, p.offset.x]),
      [
        [1, 20],
        [0, 0],
      ],
    );
    const opened = session.materialToolbar({ ...q, open: true, children });
    assert.deepEqual(opened.visible, [0, 2, 3]);
    assert.deepEqual(
      opened.positions.map((p) => [p.index, p.offset.y]),
      [
        [2, 0],
        [3, 8],
        [0, 13],
      ],
    );
    assert.deepEqual(opened.size, { width: 45, height: 25 });
    const row = session.toolbarRow({ bounds, heights: [10, 12, 8] });
    const page = { bounds, row, back: 10, next: 10, divider: 1, count: 3 };
    for (const requested of [0, 1]) {
      const measured = [];
      let step = session.toolbarPage({
        ...page,
        requested,
        cursor: { index: 0, first: 0, page: 0, x: 0, repeat: false },
        measured: null,
      });
      while (step.slot) {
        measured.push([step.cursor.index, step.slot.max_width]);
        step = session.toolbarPage({
          ...page,
          requested,
          cursor: step.cursor,
          measured: [45, 45, 30][step.cursor.index],
        });
      }
      assert.deepEqual(
        measured,
        requested === 0
          ? [
              [0, 90],
              [1, 90],
            ]
          : [
              [0, 90],
              [1, 90],
              [1, 80],
              [2, 80],
            ],
      );
      assert.equal(step.cursor.page, requested);
      assert.equal(step.has_next, true);
      assert.deepEqual(step.size, { width: requested === 0 ? 56 : 67, height: 12 });
    }
  } finally {
    session.close();
  }
});

test('native linear trees share a host publication and keep the old frame readable until it finishes', async () => {
  const wasm = webTaffySession(module);
  let release,
    block = false;
  const packets = [];
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    publishPreparedTrees(items) {
      if (!block) return wasm.publishPreparedTrees(items);
      packets.push(items);
      return new Promise((resolve) => {
        release = () => resolve(wasm.publishPreparedTrees(items));
      });
    },
  };
  const leaves = [new Fixed(9, 6), new Fixed(12, 7)];
  const chains = leaves.map(
    (leaf) =>
      new RenderPadding(
        { left: 2, top: 1, right: 2, bottom: 1 },
        new RenderConstrainedBox(new BoxConstraints(), leaf),
      ),
  );
  class Parent extends RenderBox {
    performLayout(c) {
      return layoutSteps(this, function* () {
        for (const child of this.children)
          yield* readLayout(child.layout(c, { parentUsesSize: true }));
        return c.biggest;
      });
    }
  }
  const root = new Parent();
  root.setChildren(chains);
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(root);
  try {
    await owner.flushLayout({ width: 40, height: 20 });
    await owner.flushLayout({ width: 60, height: 20 });
    block = true;
    const frame = owner.flushLayout({ width: 40, height: 20 });
    for (let i = 0; i < 20 && !release; i++) await Promise.resolve();
    assert.deepEqual(
      packets.map((p) => p.length),
      [2],
    );
    assert.equal(root.size.width, 60);
    for (const leaf of leaves) assert.equal(leaf.size.width, 56);
    release();
    await frame;
    assert.equal(root.size.width, 40);
    for (const leaf of leaves) assert.equal(leaf.size.width, 36);
    const bad = { ...packets[0][0], expected: { width: 500, height: 20 } };
    assert.throws(() => wasm.publishPreparedTrees([bad]), /prepared tree geometry differs|Taffy/);
    assert.throws(
      () => wasm.publishPreparedTrees([packets[0][0], packets[0][0]]),
      /overlapping|Taffy/,
    );
    assert.equal(wasm.publishPreparedTrees(packets[0]).count, 2);
    const axis = { main: 80, horizontal: false, reverse: false };
    const plan = { main: 80, anchor: 0, offset: 10, cache: 50, reverse: false, shrink: false };
    const viewport = {
      owner: 1,
      plan,
      cross: 40,
      axis,
      direction: 2,
      cross_direction: 1,
      user: 0,
      debug: true,
    };
    const request = {
      viewport,
      revision: 0,
      basis: 0,
      prepared: packets[0],
      slivers: [{ extent: 100, grid: null }],
    };
    const jointly = wasm.scrollFrame(request);
    assert.deepEqual(jointly.limits, { minimum: 0, maximum: 20 });
    const list = {
      list: {
        policy: 'List',
        children: [{ offset: 0, extent: 100 }],
        range: {
          scroll: 10,
          paint_extent: 80,
          cache_origin: 0,
          cache_extent: 130,
          from: 0,
          to: 100,
        },
        extent: 100,
        clipped: null,
        overlap: 0,
        last_index: 0,
        paint_last: null,
      },
      view: {
        scroll: 10,
        paint: 80,
        cache: 130,
        cache_origin: 0,
        preceding: 0,
        overlap: 0,
        viewport: 80,
      },
      insets: { before: 0, main: 0, cross: 0 },
      leading: { paint: 0, cache: 0 },
      axis,
      cursor: jointly.begin.cursor,
    };
    const finished = wasm.finishPreparedScrollList({ request: list, prepared: packets[0] });
    assert.deepEqual(finished.placement, wasm.paddedListFinish(list));
    assert.throws(
      () => wasm.finishPreparedScrollList({ request: list, prepared: [bad] }),
      /prepared|Taffy/,
    );
  } finally {
    release?.();
    owner.setRoot(undefined);
    owner.dispose();
    wasm.close();
  }
});

test('varied sliver search verifies current extents before advancing past a predicted rank', async () => {
  const engine = webTaffySession(module);
  const calls = [];
  let lengths = [0, 15.5, 8, 12, null];
  const manager = {
    estimatedChildCount: null,
    get childCount() {
      return lengths.length;
    },
  };
  class List extends RenderSliverVariedExtentList {
    get layoutDimensions() {
      return {};
    }
  }
  const list = new List({
    childManager: manager,
    itemExtentBuilder(index) {
      calls.push(index);
      return lengths[index] ?? null;
    },
  });
  list.setLayoutSession(engine);
  try {
    assert.equal(await list.indexToLayoutOffset(-1, 7), 35.5);
    assert.deepEqual(calls.splice(0), [0, 1, 2, 3, 4]);
    assert.equal(await list.getMinChildIndexForScrollOffset(15.5, -1), 1);
    assert.deepEqual(calls.splice(0), [0, 1]);
    lengths = [30, 1, 2, null];
    assert.equal(await list.getMaxChildIndexForScrollOffset(15.5, -1), 0);
    assert.deepEqual(calls.splice(0), [0]);
    lengths = [0, 0, 2, null];
    assert.equal(await list.getMinChildIndexForScrollOffset(20, -1), 2);
    assert.deepEqual(calls.splice(0), [0, 1, 2, 3]);
    assert.equal(await list.getMinChildIndexForScrollOffset(0, -1), 0);
    assert.deepEqual(calls, []);
  } finally {
    list.dispose();
    engine.close();
  }
});

test('Material segment group resolves expanded and intrinsic axes before positioning vertical RTL children', () => {
  const view = webTaffySession(module);
  try {
    const bounds = { min_width: 10, max_width: 90, min_height: 30, max_height: 120 };
    const axis = { bounds, count: 3, horizontal: false, expanded: true, lengths: [] };
    assert.deepEqual(view.segmentMain(axis), { measure: false, main: 40 });
    assert.equal(view.segmentMain({ ...axis, expanded: false }).measure, true);
    assert.equal(view.segmentMain({ ...axis, expanded: false, lengths: [8, 15, 12] }).main, 15);
    const result = view.segmentGroup({
      bounds,
      main: 15,
      cross: [24, 50, 40],
      horizontal: false,
      rtl: true,
    });
    assert.deepEqual(result.size, { width: 50, height: 45 });
    assert.deepEqual(result.segment, { width: 50, height: 15 });
    assert.deepEqual(
      result.offsets.map((p) => p.y),
      [30, 15, 0],
    );
    assert.deepEqual(
      view.segmentGroup({ bounds, main: 0, cross: [], horizontal: true, rtl: false }).size,
      { width: 10, height: 30 },
    );
  } finally {
    view.close();
  }
});

test('paragraph hit testing uses the published shaped text through a delayed resize and a discarded frame', async () => {
  const view = webTaffySession(module);
  let gate,
    hold = false,
    accept = true;
  const session = {
    ...view,
    deferred: true,
    remote: true,
    measuredSize(q) {
      return hold
        ? new Promise((resolve) => {
            gate = () => resolve(view.measuredSize(q));
          })
        : view.measuredSize(q);
    },
  };
  const { resources, font, text } = shapedTextFixture();
  const paragraph = new RenderParagraph(
    new TextSpan({ text: 'xy' }),
    { textDirection: 'ltr' },
    { resources, font, text, scale: 1 },
  );
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(paragraph);
  const hit = () => paragraph.getPositionForOffset({ x: 0, y: 0 }).offset;
  try {
    await owner.flushLayout({ width: 80, height: 20 });
    assert.equal(hit(), 0);
    hold = true;
    const pending = owner.flushLayout({ width: 120, height: 20 }, () => accept);
    assert.equal(typeof gate, 'function');
    assert.equal(paragraph.paragraph.input.width, 80);
    assert.equal(hit(), 0);
    accept = false;
    gate();
    await pending;
    assert.equal(hit(), 0);
    assert.equal(paragraph.paragraph.input.width, 80);
    hold = false;
    await owner.flushLayout({ width: 120, height: 20 });
    assert.equal(paragraph.paragraph.input.width, 120);
    assert.equal(hit(), 1);
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    paragraph.dispose();
    view.close();
    resources.dispose();
  }
});

test('tree reparenting between native views registers new render handles and leaves a clean flush idle', async () => {
  function view() {
    const engine = webTaffySession(module);
    const calls = [];
    const session = {
      ...engine,
      deferred: true,
      remote: true,
      layoutTree: async (q) => {
        const result = engine.layoutTree(q);
        calls.push({
          registered: q.changed.length,
          removed: q.removed.length,
          visited: result.visited,
        });
        return result;
      },
    };
    const owner = new PipelineOwner({ taffy: session });
    const slot = new RenderPadding({ left: 2, right: 1, top: 3, bottom: 1 });
    const root = new RenderWrap({ children: [slot], textDirection: 'ltr' });
    owner.setRoot(root);
    return {
      owner,
      engine,
      slot,
      root,
      calls,
      flush: () => owner.flushLayout({ width: 100, height: 40 }),
    };
  }
  const a = view(),
    b = view();
  const leaf = new RenderConstrainedBox(BoxConstraints.tightFor(17, 8));
  try {
    a.slot.child = leaf;
    await a.flush();
    await b.flush();
    assert.deepEqual(leaf.layoutOffset, { x: 2, y: 3 });
    a.slot.child = undefined;
    b.slot.child = leaf;
    await b.flush();
    await a.flush();
    assert.equal(leaf.owner, b.owner);
    assert.deepEqual(leaf.size, { width: 17, height: 8 });
    assert.equal(a.calls.at(-1).removed, 1);
    assert.ok(b.calls.at(-1).registered >= 2);
    const before = [a.calls.length, b.calls.length];
    await a.flush();
    await b.flush();
    assert.deepEqual([a.calls.length, b.calls.length], before);
  } finally {
    for (const v of [a, b]) {
      v.owner.setRoot(undefined);
      v.owner.dispose();
      v.engine.close();
    }
  }
});

test('closing a native session while its reply is outstanding keeps previously published geometry', async () => {
  const wasm = webTaffySession(module);
  let release,
    hold = false,
    closes = 0;
  const session = createTaffySession(
    { deferred: true, remote: true },
    {
      pipeline_rules: (input) => wasm.pipelineRules(input),
      compare_box: (input) => wasm.compareBox(input),
      layout_wrap: async (q) => {
        if (hold)
          await new Promise((resolve) => {
            release = resolve;
          });
        return wasm.layoutWrap(q);
      },
    },
    async () => {
      closes++;
    },
  );
  const owner = new PipelineOwner({ taffy: session });
  const children = [new Fixed(30, 5), new Fixed(20, 8)];
  const root = new RenderWrap({ children, textDirection: 'ltr' });
  owner.setRoot(root);
  try {
    await owner.flushLayout({ width: 80, height: 25 });
    assert.equal(children[1].layoutOffset.y, 0);
    hold = true;
    const pending = owner.flushLayout({ width: 35, height: 25 });
    await session.close();
    release();
    await assert.rejects(pending, /session closed/);
    assert.equal(root.size.width, 80);
    assert.equal(children[1].layoutOffset.y, 0);
    assert.equal(closes, 1);
  } finally {
    release?.();
    owner.setRoot(undefined);
    owner.dispose();
    await session.close();
    wasm.close();
  }
});

test('two-dimensional paint plans retain leading-edge clipping, invisible cells and reverse-axis offsets', () => {
  const engine = webTaffySession(module);
  try {
    const result = engine.viewportTiles({
      viewport: { width: 80, height: 50 },
      reverse_x: true,
      reverse_y: true,
      children: [
        { offset: { x: -3, y: 41 }, size: { width: 20, height: 12 } },
        { offset: { x: 80, y: 0 }, size: { width: 10, height: 12 } },
        { offset: { x: -5, y: -2 }, size: { width: 95, height: 60 } },
        { offset: { x: 8, y: 4 }, size: { width: 0, height: 9 } },
      ],
    });
    assert.deepEqual(
      result.map((r) => [r.extent.width, r.extent.height, r.offset.x, r.offset.y]),
      [
        [17, 9, 63, -3],
        [0, 0, -10, 38],
        [90, 58, -10, -8],
        [0, 0, 72, 37],
      ],
    );
  } finally {
    engine.close();
  }
});

test('a folded menu selects the screen before imposing anchor width and flipping a nested panel', () => {
  const session = webTaffySession(module);
  const area = { left: 0, top: 0, right: 400, bottom: 200 },
    hinge = { left: 195, top: 0, right: 205, bottom: 200 };
  const anchor = { left: 360, top: 140, right: 390, bottom: 160 };
  try {
    const region = session.menuRegion({
      area,
      obstacles: [hinge],
      anchor: { x: 375, y: 150 },
      distance: 'Edge',
      normalize: true,
    });
    assert.deepEqual(region, { ...area, left: 205 });
    assert.deepEqual(
      session.menuPanelBounds({
        region,
        limits: { min_width: 0, max_width: 220, min_height: 0, max_height: 190 },
        width: 30,
      }),
      { min_width: 30, max_width: 195, min_height: 0, max_height: 190 },
    );
    const offset = session.menuPanelPosition({
      region,
      anchor,
      position: null,
      preferred: { x: 390, y: 160 },
      adjustment: { x: 2, y: 0 },
      child: { width: 90, height: 70 },
      factor: 1,
      rtl: false,
      directional: false,
      nested: true,
    });
    assert.deepEqual(offset, { x: 268, y: 70 });
    const popup = session.popupPosition({
      screen: region,
      position: { left: 360, right: 10, top: 195, bottom: 0 },
      size: { width: 400, height: 200 },
      child: { width: 90, height: 70 },
      rtl: false,
    });
    assert.deepEqual(popup, { x: 300, y: 130 });
    assert.deepEqual(
      session.tooltipPosition({
        size: { width: 80, height: 60 },
        child: { width: 75, height: 12 },
        target: { x: 60, y: 51 },
        vertical_offset: 4,
        margin: 10,
        prefer_below: true,
      }),
      { x: 2.5, y: 35 },
    );
  } finally {
    session.close();
  }
});

test('table combines builtin policies in Rust and calls custom maximum, minimum and flex in order', async () => {
  const engine = webTaffySession(module),
    calls = [];
  class Custom extends TableColumnWidth {
    maxIntrinsicWidth() {
      calls.push('max');
      return Promise.resolve(20);
    }
    minIntrinsicWidth() {
      calls.push('min');
      return 10;
    }
    flex() {
      calls.push('flex');
      return null;
    }
  }
  const width = new MaxColumnWidth(new FractionColumnWidth(0.25), new Custom());
  const box = new Fixed(10, 8);
  const table = new RenderTable({ children: [[box]], defaultColumnWidth: width });
  table.setLayoutSession(engine);
  try {
    await table.layout(new BoxConstraints(0, 100, 0, 50));
    assert.deepEqual(calls, ['max', 'min', 'flex']);
    assert.equal(box.size.width, 25);
    assert.equal(await new FractionColumnWidth(0.2).minIntrinsicWidth([], Infinity, engine), 0);
  } finally {
    table.dispose();
    engine.close();
  }
});

test('a platform view starts its reservation only when the bounded layout is published', async () => {
  const wasm = webTaffySession(module);
  let release,
    hold = true;
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    platformSize: (q) =>
      hold
        ? new Promise((resolve) => {
            release = () => resolve(wasm.platformSize(q));
          })
        : wasm.platformSize(q),
  };
  const owner = new PipelineOwner({ taffy: session }),
    started = [];
  const reservation = (id) => ({ identity: { instanceId: id }, start: () => started.push(id) });
  const view = new RenderPlatformView(reservation(4), true, () => {});
  owner.setRoot(view);
  try {
    const rejected = owner.flushLayout({ width: 90, height: 50 }, () => false);
    release();
    await rejected;
    assert.deepEqual(started, []);
    assert.equal(view.platformViewId, undefined);
    hold = false;
    await owner.flushLayout({ width: 90, height: 50 });
    assert.deepEqual(started, [4]);
    assert.equal(view.platformViewId, 4);
    view.update(reservation(9), true);
    hold = true;
    const resized = owner.flushLayout({ width: 120, height: 50 });
    assert.equal(view.platformViewId, 4);
    assert.equal(view.size.width, 90);
    release();
    await resized;
    assert.deepEqual(started, [4, 9]);
    assert.equal(view.platformViewId, 9);
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    view.dispose();
    wasm.close();
  }
});

test('a newly decoded image invalidates its natural size without changing the last published frame', async () => {
  const wasm = webTaffySession(module),
    resources = new ResourceRegistry();
  let hold = false,
    release;
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    layoutImage: (q) =>
      hold
        ? new Promise((resolve) => {
            release = () => resolve(wasm.layoutImage(q));
          })
        : wasm.layoutImage(q),
  };
  const owner = new PipelineOwner({ taffy: session });
  const picture = new RenderImage(),
    parent = new RenderPositionedBox({ child: picture });
  owner.setRoot(parent);
  try {
    await owner.flushLayout({ width: 100, height: 90 });
    assert.deepEqual(picture.size, { width: 0, height: 0 });
    const resource = resources.allocateId('image');
    resources.register({ ...resource, kind: 'image' }, () => {});
    picture.image = Image.fromResource(resources, resource, 40, 20);
    hold = true;
    const pending = owner.flushLayout({ width: 100, height: 90 });
    assert.deepEqual(picture.size, { width: 0, height: 0 });
    if (!release) await new Promise((resolve) => setImmediate(resolve));
    release();
    await pending;
    assert.deepEqual(picture.size, { width: 40, height: 20 });
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    parent.dispose();
    picture.dispose();
    wasm.close();
    resources.dispose();
  }
});

test('nested animated tree layout publishes row clip edges before painting and preserves the parent rows', async () => {
  const wasm = webTaffySession(module);
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    treeRowOffset: (q) => Promise.resolve(wasm.treeRowOffset(q)),
  };
  const animations = treeNodesAnimationMap();
  function range(from, to, value) {
    return dartNamedRecord(
      0,
      ['fromIndex', 'toIndex', 'value'],
      [
        ['fromIndex', boxSourceDartInt(from)],
        ['toIndex', boxSourceDartInt(to)],
        ['value', boxSourceDartDouble(value)],
      ],
    );
  }
  animations.set(new UniqueKey(), range(1, 4, 0.75));
  animations.set(new UniqueKey(), range(2, 3, 0.8));
  const calls = [];
  let sliver;
  class Manager extends RenderSliverBoxChildManager {
    get estimatedChildCount() {
      return 5;
    }
    get childCount() {
      return 5;
    }
    createChild(index, { after }) {
      if (index < 0 || index >= 5) return;
      this.current = index;
      sliver.insert(new Fixed(20, 10), after ?? undefined);
    }
    didAdoptChild(child) {
      child.parentData.index = this.current;
    }
    removeChild(child) {
      sliver.remove(child);
    }
    setDidUnderflow() {}
    estimateMaxScrollOffset() {
      return 50;
    }
  }
  sliver = new RenderTreeSliver({
    childManager: new Manager(),
    itemExtentBuilder: (i) => {
      calls.push(i);
      return i >= 0 && i < 5 ? 10 : null;
    },
    activeAnimations: animations,
    indentation: 8,
  });
  const offset = ViewportOffset.zero();
  const root = new RenderViewport({
    crossAxisDirection: AxisDirection.right,
    offset,
    children: [sliver],
    center: sliver,
  });
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(root);
  const paint = new PaintingContext();
  try {
    await owner.flushLayout({ width: 80, height: 100 });
    assert.equal(sliver.indexOf(sliver.firstChild), 0);
    assert.equal(sliver.indexOf(sliver.lastChild), 4);
    assert.ok(Math.abs(sliver.paintRowEdge(4).end - 37) < 1e-9);
    const before = calls.length;
    sliver.sourcePaint(paint, Offset.zero);
    assert.equal(calls.length, before);
    assert.equal(await sliver.getMinChildIndexForScrollOffset(9, -1), 0);
    assert.equal(await sliver.getMaxChildIndexForScrollOffset(15, -1), 2);
  } finally {
    paint.dispose();
    owner.setRoot(undefined);
    owner.dispose();
    root.dispose();
    sliver.dispose();
    offset.dispose();
    wasm.close();
  }
});

test('revisited native Wrap branches verify both measured leaves before publication', async () => {
  const engine = webTaffySession(module);
  const batches = [];
  const session = {
    ...engine,
    deferred: true,
    remote: true,
    publishPreparedTrees(items) {
      batches.push(
        items.map((item) =>
          item.fingerprint ? 'issued' : item.leaves.map((leaf) => leaf.size.width),
        ),
      );
      return engine.publishPreparedTrees(items);
    },
  };
  const leaves = [new Fixed(24, 8), new Fixed(16, 9)];
  const children = leaves.map(
    (child) => new RenderPadding({ left: 1, right: 1, top: 0, bottom: 0 }, child),
  );
  const root = new RenderWrap({ children, spacing: 2, textDirection: 'ltr' });
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(root);
  try {
    for (const width of [55, 35, 55]) await owner.flushLayout({ width, height: 30 });
    assert.deepEqual(batches.at(-1), ['issued']);
    assert.deepEqual(
      leaves.map((child) => child.size.width),
      [24, 16],
    );
    assert.equal(children[1].layoutOffset.x, 28);
    await owner.flushLayout({ width: 35, height: 30 });
    assert.equal(children[1].layoutOffset.y, 8);
  } finally {
    owner.setRoot(undefined);
    engine.close();
  }
});

test('official menu and toolbar geometry respects safe areas, direction and a variable-height selected item', () => {
  const session = webTaffySession(module);
  try {
    const plan = session.contextMenuPlan({
      size: { width: 500, height: 300 },
      padding: { left: 0, right: 0, top: 0, bottom: 0 },
      spacing: 20,
      action_width: 250,
    });
    assert.equal(plan.landscape, true);
    assert.equal(plan.sheet.max_width, 250);
    const placement = session.contextMenuPlace({
      safe: plan.safe,
      landscape: plan.landscape,
      anchor: { left: 40, top: 50, right: 100, bottom: 120 },
      original: { width: 100, height: 100 },
      location: 'End',
      sheet: { width: 250, height: 100 },
      spacing: 20,
      progress: 1,
      drag: { x: 3, y: 4 },
      scale: 1,
    });
    assert.deepEqual(placement.preview, {
      size: { width: 190, height: 190 },
      offset: { x: 293, y: 59 },
    });
    assert.deepEqual(placement.sheet, { x: 23, y: 59 });
    const dropdown = session.dropdownPanel({
      screen: { width: 200, height: 260 },
      anchor: { left: 40, top: 98, right: 140, bottom: 138 },
      heights: [48, 64, 72],
      selected: 1,
      index: 1,
      minimum: 48,
      padding: { left: 0, right: 0, top: 8, bottom: 8 },
      rtl: true,
      max_height: null,
      menu_width: 110,
      child: null,
    });
    assert.equal(dropdown.slot.max_height, 164);
    assert.deepEqual(dropdown.offset, { x: 30, y: 48 });
    assert.equal(dropdown.scroll, 6);
    assert.equal(dropdown.selected_offset, 56);
    const bar = session.navigationToolbar({
      size: { width: 120, height: 30 },
      leading: 40,
      trailing: { width: 25, height: 10 },
      middle: { width: 38, height: 18 },
      spacing: 8,
      center: true,
      rtl: true,
    });
    assert.deepEqual(bar.middle, { x: 34, y: 6 });
    assert.equal(bar.slot.max_width, 39);
  } finally {
    session.close();
  }
});

test('alternating widths restore earlier Rust geometry while retaining child placement order', async () => {
  const engine = webTaffySession(module);
  const runs = [];
  const observe = (result) => {
    runs.push(...result.restored);
    return result;
  };
  const session = {
    ...engine,
    layoutTree: (q) => observe(engine.layoutTree(q)),
    resumeTree: (q) => observe(engine.resumeTree(q)),
  };
  const children = Array.from(
    { length: 8 },
    () => new RenderConstrainedBox(BoxConstraints.tightFor(21, 8)),
  );
  const root = new RenderWrap({ children, spacing: 2, textDirection: 'ltr' });
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(root);
  try {
    for (const width of [100, 50, 100, 50]) {
      await owner.flushLayout({ width, height: 60 });
      assert.deepEqual(children[3].layoutOffset, width === 100 ? { x: 69, y: 0 } : { x: 23, y: 8 });
    }
    assert.ok(
      runs.some((r) => r.first !== r.last),
      'consecutive nodes share a restore range',
    );
  } finally {
    owner.setRoot(undefined);
    engine.close();
  }
});

test('Rust issues the next external measurement batch for a revisited width including layout overrides', async () => {
  const wasm = webTaffySession(module),
    batches = [],
    proofs = [],
    calls = [];
  let reusedTickets = 0;
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    layoutTree(q) {
      batches.push(q.ready.map((m) => m.size.width));
      return wasm.layoutTree(q);
    },
    publishPreparedTrees(items) {
      for (const item of items)
        if (item.fingerprint) {
          proofs.push(item.fingerprint);
          assert.deepEqual(item.leaves, []);
        }
      const reply = wasm.publishPreparedTrees(items);
      reusedTickets += reply.forecasts.filter((r) => r.ticket && !r.forecast).length;
      return reply;
    },
  };
  class ObservedLeaf extends Fixed {
    constructor(name, width) {
      super(width, 8);
      this.name = name;
    }
    layout(c, o) {
      calls.push(this.name);
      return super.layout(c, o);
    }
  }
  const children = [new ObservedLeaf('a', 34), new ObservedLeaf('b', 42)].map(
    (child) => new RenderPadding({ left: 1, top: 0, right: 1, bottom: 0 }, child),
  );
  const root = new RenderWrap({ children, spacing: 0, textDirection: 'ltr' }),
    owner = new PipelineOwner({ taffy: session });
  owner.setRoot(root);
  try {
    for (const width of [60, 35, 60, 35, 60, 35, 60]) {
      calls.length = 0;
      await owner.flushLayout({ width, height: 40 });
      assert.deepEqual(calls, ['a', 'b']);
    }
    assert.equal(children[0].child.size.width, 34);
    assert.equal(children[1].child.size.width, 42);
    assert.ok(proofs.length > 0);
    assert.ok(reusedTickets > 0);
    const before = proofs.length;
    children[1].child.preferred = { width: 1, height: 8 };
    calls.length = 0;
    await owner.flushLayout({ width: 35, height: 40 });
    assert.deepEqual(calls, ['a', 'b']);
    assert.equal(children[1].child.size.width, 1);
    assert.equal(proofs.length, before);
    assert.equal(children[1].layoutOffset.y, 8);
  } finally {
    owner.setRoot(undefined);
    wasm.close();
  }
});

test('a section viewport preserves the anchor inside its row when a leading section grows on resize', async () => {
  const { RenderSliverSectionList } =
    await import('@urivf/core/framework/rendering/sliver-section-list');
  const wasm = webTaffySession(module);
  const corrections = [];
  const session = {
    ...wasm,
    deferred: true,
    remote: true,
    sectionAnchor: async (q) => {
      const result = wasm.sectionAnchor(q);
      if (result.correction !== null) corrections.push(result.correction);
      return result;
    },
  };
  const index = new SectionExtentIndex(8, { estimatedExtent: 10 });
  let sliver;
  class Row extends Fixed {
    performLayout(c) {
      return c.constrain({
        width: 1,
        height: this.parentData.index === 0 && c.maxWidth < 90 ? 18 : 10,
      });
    }
  }
  class Manager extends RenderSliverBoxChildManager {
    get estimatedChildCount() {
      return 8;
    }
    get childCount() {
      return 8;
    }
    createChild(i, { after }) {
      if (i < 0 || i >= 8) return;
      this.index = i;
      sliver.insert(new Row(1, 10), after ?? undefined);
    }
    didAdoptChild(child) {
      child.parentData.index = this.index;
    }
    removeChild(child) {
      sliver.remove(child);
    }
    setDidUnderflow() {}
  }
  sliver = new RenderSliverSectionList({ childManager: new Manager(), extentIndex: index });
  const offset = ViewportOffset.zero(),
    root = new RenderViewport({
      crossAxisDirection: AxisDirection.right,
      offset,
      children: [sliver],
      center: sliver,
      cacheExtent: 80,
    });
  const owner = new PipelineOwner({ taffy: session });
  owner.setRoot(root);
  try {
    await owner.flushLayout({ width: 100, height: 32 });
    index.requestItem(2, { offset: 3 });
    await owner.flushLayout({ width: 100, height: 32 });
    assert.equal(offset.pixels, 23);
    assert.deepEqual(index.anchor, { index: 2, offset: 3 });
    const pending = owner.flushLayout({ width: 80, height: 32 });
    assert.deepEqual(index.anchor, { index: 2, offset: 3 });
    await pending;
    assert.deepEqual(corrections, [23, 8]);
    assert.equal(offset.pixels, 31);
    assert.equal(index.prefix(2), 28);
    assert.deepEqual(index.anchor, { index: 2, offset: 3 });
  } finally {
    owner.setRoot(undefined);
    owner.dispose();
    root.dispose();
    sliver.dispose();
    offset.dispose();
    wasm.close();
  }
});

async function checkVariableRowScroll(padded) {
  const { BuildOwner } = await import('@urivf/core/framework/widgets/framework');
  const { Directionality } = await import('@urivf/core/framework/widgets/app-data');
  const { Viewport } = await import('@urivf/core/framework/widgets/viewport');
  const { SliverList, KeepAlive } = await import('@urivf/core/framework/widgets/sliver');
  const { SizedBox, SliverPadding } = await import('@urivf/core/framework/widgets/basic');
  const { EdgeInsets } = await import('@urivf/core/framework/painting/edge-insets');
  const { ValueKey } = await import('@urivf/core/foundation/key');
  const { FrameScheduler } = await import('@urivf/core/framework/scheduler/scheduler');
  const { registerTickerScheduler, unregisterTickerScheduler } =
    await import('@urivf/core/internal/framework/widgets/ticker-scheduler');
  const engine = webTaffySession(module);
  const calls = [];
  const session = tracedNativeSession(engine, calls);
  const pipeline = new PipelineOwner({ taffy: session }),
    offset = ViewportOffset.zero();
  const rows = Array.from({ length: 24 }, (_, i) => ({ id: i, height: 14 + (i % 3) * 5 }));
  const dimensions = { width: 100, height: 50 },
    clock = { now: () => 0 },
    scheduler = new FrameScheduler(clock, () => {});
  const owner = new BuildOwner(
    {
      clock,
      scheduler,
      readMetrics: () => ({
        ...dimensions,
        scale: 1,
        textScale: 1,
        safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
        keyboardInset: 0,
      }),
      readStatus: () => 'open',
    },
    async () => {},
    (cb) => scheduler.addPostFrame(cb),
  );
  const wrap = (child) =>
    padded ? new SliverPadding({ padding: EdgeInsets.fromLTRB(3, 0, 4, 0), sliver: child }) : child;
  const build = () =>
    new Directionality(
      'ltr',
      new Viewport({
        crossAxisDirection: AxisDirection.right,
        offset,
        cacheExtent: 0,
        slivers: [
          wrap(
            SliverList.builder({
              itemCount: rows.length,
              addAutomaticKeepAlives: false,
              addRepaintBoundaries: false,
              addSemanticIndexes: false,
              findChildIndexCallback: (key) => {
                const i = rows.findIndex((r) => r.id === key.value);
                return i < 0 ? null : i;
              },
              itemBuilder: (_ctx, i) =>
                new KeepAlive({
                  key: new ValueKey(rows[i].id),
                  keepAlive: rows[i].id === 0,
                  child: new SizedBox(undefined, rows[i].height),
                }),
            }),
          ),
        ],
      }),
    );
  const element = build().createElement();
  registerTickerScheduler(owner, scheduler);
  try {
    element.mount(undefined, owner);
    owner.flushBuild();
    pipeline.rootNode = element.findRenderObject();
    const root = pipeline.rootNode,
      sliver = padded ? root.firstChild.child : root.firstChild;
    const flush = async () => {
      owner.flushBuild();
      await pipeline.flushLayout(dimensions);
    };
    await flush();
    const first = sliver.firstChild;
    assert.equal(sliver.indexOf(first), 0);
    calls.length = 0;
    offset.correctBy(1);
    root.markNeedsLayout();
    await flush();
    assert.ok(!calls.includes('list_advance'));
    assert.equal(sliver.indexOf(sliver.lastChild), 2);
    for (const [pixels, last] of [
      [7, 2],
      [7.125, 3],
    ]) {
      calls.length = 0;
      offset.correctBy(pixels - offset.pixels);
      root.markNeedsLayout();
      await flush();
      assert.equal(sliver.indexOf(sliver.lastChild), last);
      if (padded) {
        assert.ok(calls.includes('padded_scroll_start'));
        assert.equal(calls.includes('padded_list_finish'), last === 3);
        for (let row = sliver.firstChild; row !== null; row = sliver.childAfter(row)) {
          assert.equal(sliver.childMainAxisPosition(row), sliver.childScrollOffset(row) - pixels);
        }
      }
    }
    for (const [pixels, index] of [
      [14, 0],
      [14.125, 1],
      [1, 0],
    ]) {
      offset.correctBy(pixels - offset.pixels);
      root.markNeedsLayout();
      await flush();
      assert.equal(sliver.indexOf(sliver.firstChild), index);
    }
    // Keep the total range and estimate unchanged; the interior spans differ.
    rows[0].height = 20;
    rows[1].height = 13;
    calls.length = 0;
    element.update(build());
    await flush();
    assert.equal(sliver.childScrollOffset(sliver.childAfter(first)), 20);
    if (padded) assert.ok(calls.includes('padded_list_finish'));
    rows[0].height = 14;
    rows[1].height = 19;
    element.update(build());
    await flush();
    offset.correctBy(169);
    root.markNeedsLayout();
    await flush();
    assert.ok(sliver.indexOf(sliver.firstChild) > 0);
    assert.ok(first.parentData.keptAlive);
    offset.correctBy(-170);
    root.markNeedsLayout();
    await flush();
    assert.equal(sliver.firstChild, first);
    rows.unshift({ id: 100, height: 9 });
    element.update(build());
    await flush();
    assert.equal(sliver.indexOf(first), 1);
    assert.equal(sliver.childScrollOffset(first), 9);
    rows.shift();
    element.update(build());
    await flush();
    assert.equal(sliver.firstChild, first);
    assert.equal(sliver.childScrollOffset(first), 0);
  } finally {
    pipeline.rootNode = null;
    if (element.mounted) element.unmount();
    pipeline.dispose();
    unregisterTickerScheduler(owner);
    offset.dispose();
    await session.close();
    engine.close();
  }
}
test('keyed variable rows retain the live child across reverse scrolling, insertion and deletion', () =>
  checkVariableRowScroll(false));
test('padded variable rows validate their measured spans across boundary crossings and edits', () =>
  checkVariableRowScroll(true));

test('input decoration groups independent measurements in their original callback order', () => {
  const session = webTaffySession(module);
  const q = {
    bounds: { min_width: 0, max_width: 200, min_height: 0, max_height: 100 },
    style: {
      padding: { left: 0, top: 0, right: 0, bottom: 0 },
      rtl: false,
      floating_height: 0,
      progress: 0,
      alignment: 0,
      outline: false,
      stroke_offset: 0,
      label: true,
      inline_label: false,
      inline_hint: true,
      collapsed: false,
      compact: false,
      align_hint: false,
      density: 0,
      gap: 0,
      expands: false,
      vertical: null,
    },
    present: Array.from({ length: 11 }, (_, i) => i >= 6),
    measured: Array(11).fill(null),
  };
  try {
    for (const expected of [[6, 7], [8, 9], [10]]) {
      const step = session.inputDecoration(q);
      assert.deepEqual(
        step.demands.map((d) => d.index),
        expected,
      );
      assert.equal(step.result, null);
      for (const d of step.demands) {
        const height = d.index === 10 ? d.bounds.min_height : 10;
        q.measured[d.index] = { size: { width: d.bounds.min_width, height }, baseline: 8 };
      }
    }
    const result = session.inputDecoration(q);
    assert.deepEqual(result.demands, []);
    assert.deepEqual(result.result.size, { width: 200, height: 62 });
  } finally {
    session.close();
  }
});

test('a repeated native Flex plan measures each child once when a baseline or size changes', async () => {
  const { measureFlex } = await import('../dist/framework/rendering/taffy-flex.js');
  const wasm = webTaffySession(module);
  let trips = 0,
    fixed = 26,
    base = 7;
  const session = createTaffySession(
    { deferred: true, remote: true },
    {
      layout_flex: async (q) => {
        trips++;
        return wasm.layoutFlex(q);
      },
    },
    async () => {},
  );
  const start = {
    bounds: { min_width: 0, max_width: 100, min_height: 0, max_height: 40 },
    check_unbounded: true,
    policy: {
      horizontal: true,
      maximize: true,
      alignment: 'Start',
      cross: 'Baseline',
      flip_main: false,
      flip_cross: false,
      spacing: 4,
      items: [
        { flex: 1, tight: true },
        { flex: 0, tight: false },
      ],
    },
  };
  const order = [];
  const measure = async (requests) =>
    requests.map((d) => {
      order.push(d.index);
      return {
        size: {
          width: d.index === 1 ? fixed : d.bounds.min_width,
          height: d.index === 1 ? 18 : 15,
        },
        baseline: d.index === 1 ? base : 12,
      };
    });
  try {
    const original = await measureFlex(session, start, measure);
    assert.equal(trips, 3);
    assert.deepEqual(order, [1, 0]);
    order.length = 0;
    assert.deepEqual(await measureFlex(session, start, measure), original);
    assert.equal(trips, 3);
    assert.deepEqual(order, [1, 0]);
    fixed = 21;
    base = 14;
    order.length = 0;
    const changed = await measureFlex(session, start, measure);
    assert.deepEqual(order, [1, 0]);
    assert.equal(changed.offsets[1].x, 79);
    assert.equal(changed.baseline, 14);
    assert.equal(trips, 6);
    await session.close();
    await assert.rejects(async () => measureFlex(session, start, measure), /closed/);
  } finally {
    wasm.close();
    await session.close();
  }
});

test('confirmed native resize cycles reconcile once before the next tree query, including a lost acknowledgement', async () => {
  const { publishLayoutBatch } = await import('@urivf/core/hosting/taffy');
  const wasm = webTaffySession(module);
  const events = [];
  let lose = false;
  const session = createTaffySession(
    { deferred: true, remote: true },
    {
      layout_tree: async (q, g) => {
        events.push(['layout', g]);
        return wasm.layoutTree(q);
      },
      publish_box_transition: async (q, g) => {
        events.push(['commit', g]);
        return wasm.publishBoxTransition(q);
      },
      restore_box_transition: async (q, g) => {
        events.push(['restore', g]);
        const result = wasm.restoreBoxTransition(q);
        if (lose) {
          lose = false;
          throw Error('lost receipt');
        }
        return result;
      },
    },
    async () => {},
  );
  const node = {
    id: 1,
    text: null,
    fixed: null,
    delegate: null,
    rule: null,
    children: [],
    padding: null,
    constrained: null,
    minimum: null,
    external_revision: null,
    align: null,
    flex: null,
    stack: null,
    wrap: null,
  };
  const bounds = (w) => ({ min_width: w, max_width: w, min_height: 8, max_height: 8 });
  const query = (w, changed = []) => ({
    root: 1,
    bounds: bounds(w),
    changed,
    removed: [],
    ready: [],
    request_forecast: false,
    query: 'Layout',
    argument: 0,
  });
  const batch = (w) => [
    {
      root: 1,
      known_return: 0,
      revisions: [],
      fingerprint: null,
      bounds: bounds(w),
      leaves: [],
      expected: { width: w, height: 8 },
    },
  ];
  try {
    await session.layoutTree(query(40, [node]));
    await publishLayoutBatch(session, batch(60));
    await publishLayoutBatch(session, batch(40));
    const sent = events.length;
    for (const w of [60, 40, 60])
      assert.equal((await publishLayoutBatch(session, batch(w))).count, 1);
    assert.equal(events.length, sent);
    lose = true;
    await assert.rejects(session.layoutTree(query(60)), /lost receipt/);
    assert.equal((await session.layoutTree(query(60))).visited, 0);
    assert.deepEqual(
      events.map((e) => e[0]),
      ['layout', 'commit', 'commit', 'restore', 'restore', 'layout'],
    );
    assert.ok(events.every((e, i) => i === 0 || events[i - 1][1] < e[1]));
    assert.throws(() => wasm.restoreBoxTransition({ before: 123456, after: 123457 }), /expired/);
  } finally {
    await session.close();
    wasm.close();
  }
});

test('session paragraph projections match Rust for every flag and retain unbounded probe validation', () => {
  const w = webTaffySession(module);
  const measure = layoutMeasurements(w);
  try {
    for (let flags = 0; flags < 8; flags++) {
      const q = {
        bounds: { min_width: -0, max_width: 82.5, min_height: 3, max_height: Infinity },
        soft_wrap: !!(flags & 4),
        ellipsis: !!(flags & 2),
        intrinsic: !!(flags & 1),
      };
      assert.deepEqual(measure.prepareParagraph(q), w.prepareParagraph(q));
      const probe = { ...q, bounds: { ...q.bounds, min_width: Infinity, max_width: Infinity } };
      assert.deepEqual(measure.prepareParagraph(probe), w.prepareParagraph(probe));
      assert.throws(
        () => measure.prepareParagraph({ ...q, bounds: { ...q.bounds, min_width: 90 } }),
        /invalid paragraph constraints/,
      );
    }
  } finally {
    w.close();
  }
});

test('applied sibling constraints share validated values while mutable records and signed zero are distinct', () => {
  const b = { min_width: 0, max_width: 20, min_height: 4, max_height: Infinity };
  const original = boxConstraintsFromTaffy(b, true);
  assert.equal(boxConstraintsFromTaffy({ ...b }, true), original);
  b.min_width = -0;
  const signed = boxConstraintsFromTaffy(b, true);
  assert.notEqual(signed, original);
  assert.ok(Object.is(signed.minWidth, -0));
  assert.ok(Object.isFrozen(signed));
  b.max_height = 2;
  assert.throws(() => boxConstraintsFromTaffy(b, true), /cannot be applied/);
});

test('transparent single boxes forward measured children and keep Rust validation for exceptional sizes', async () => {
  const { singleBoxLayout } = await import('../dist/framework/rendering/taffy-tree.js');
  const wasm = webTaffySession(module);
  let calls = 0;
  const session = createTaffySession(
    { deferred: true, remote: true },
    {
      layout_single: async (q) => {
        calls++;
        return wasm.layoutSingle(q);
      },
    },
    async () => {},
  );
  let measured = { width: 12, height: 8 };
  const child = { getDryLayout: () => measured };
  const layout = (maxWidth, policy = {}) =>
    singleBoxLayout({}, child, new BoxConstraints(0, maxWidth, 0, 30), true, session, policy);
  try {
    assert.deepEqual(await layout(40), measured);
    assert.deepEqual(await layout(50), measured);
    assert.equal(calls, 1);
    const padding = { left: 3, top: 1, right: 2, bottom: 3 };
    assert.deepEqual(await layout(50, { padding }), { width: 17, height: 12 });
    measured = { width: -0, height: 8 };
    const before = calls;
    assert.ok(Object.is((await layout(50)).width, 0));
    assert.equal(calls, before + 1);
    measured = { width: 27, height: 8 };
    await assert.rejects(
      layout(50, { constrained: { min_width: 0, max_width: 20, min_height: 0, max_height: 30 } }),
      /invalid measured/,
    );
  } finally {
    await session.close();
    wasm.close();
  }
});

test('one reserved frame matches the live three- and six-column padded grids through cache and scroll boundaries', async () => {
  const { scrollFrameFixture } = await import('./scroll-frame-fixture.mjs');
  for (const columns of [3, 6]) {
    const legacy = scrollFrameFixture(columns, { reserved: false }),
      frame = scrollFrameFixture(columns);
    const size = { width: columns === 3 ? 360 : 720, height: 220 };
    try {
      assert.deepEqual(
        frame.grids.map((grid) => grid.delegate.semanticIndexOffset),
        [0, 6, 12],
      );
      for (const y of [0, 15, 17, 22, 275, 281, 600, 1]) {
        for (const f of [legacy, frame]) {
          f.move(y);
          f.calls.length = 0;
          await f.pipeline.flushLayout(size);
        }
        assert.deepEqual(frame.snapshot(), legacy.snapshot());
        if (y === 17 || y === 22) assert.deepEqual(frame.calls, ['scroll_frame']);
      }
      frame.calls.length = 0;
      frame.viewport.offset.correctBy(1);
      frame.viewport.offset.notifyListeners();
      assert.deepEqual(frame.calls, []);
      await frame.pipeline.flushLayout(size);
      assert.deepEqual(frame.calls, ['scroll_frame']);
      assert.equal(frame.viewport.center.constraints.scrollOffset, 2);
      frame.calls.length = 0;
      await frame.pipeline.flushLayout(size);
      assert.deepEqual(frame.calls, []);
      const lastGrid = frame.viewport.children.at(-1).child;
      const BuiltIn = lastGrid.gridDelegate.constructor;
      let customLayouts = 0;
      lastGrid.gridDelegate = new (class extends BuiltIn {
        getLayout(...args) {
          ++customLayouts;
          return super.getLayout(...args);
        }
      })({ crossAxisCount: columns });
      for (const f of [frame, legacy]) {
        f.move(18);
        f.calls.length = 0;
        await f.pipeline.flushLayout(size);
      }
      assert.equal(customLayouts, 1);
      assert.deepEqual(frame.snapshot(), legacy.snapshot());
      assert.ok(frame.calls.includes('scroll_frame') && frame.calls.includes('content_extents'));
    } finally {
      await frame.close();
      await legacy.close();
    }
  }
});

test('a new width measures the heading and resumes the reserved frame in the same request', async () => {
  const { scrollFrameFixture } = await import('./scroll-frame-fixture.mjs');
  const extents = [];
  const separateBoxes = [];
  const frame = scrollFrameFixture(3, {
    intercept(name, request) {
      if (name === 'resume_scroll_frame' && request.box_extent !== null)
        extents.push(request.box_extent);
      if (name === 'list_geometry' && request.policy === 'BoxAdapter') separateBoxes.push(request);
    },
  });
  const legacy = scrollFrameFixture(3, { reserved: false });
  try {
    for (const width of [260, 360, 260, 360]) {
      const size = { width, height: 220 };
      await frame.pipeline.flushLayout(size);
      await legacy.pipeline.flushLayout(size);
      assert.deepEqual(frame.snapshot(), legacy.snapshot());
    }
    assert.deepEqual(extents, [72, 73, 74, 35, 36, 37]);
    assert.deepEqual(separateBoxes, []);
  } finally {
    await frame.close();
    await legacy.close();
  }
});

test('scroll cursors split bounded packets and recover an undelivered handle for just the same viewport', () => {
  const wasm = webTaffySession(module);
  const start = (owner, slivers) =>
    wasm.scrollFrame({
      viewport: {
        owner,
        plan: { main: 80, anchor: 0, offset: 10, cache: 50, reverse: false, shrink: false },
        cross: 40,
        axis: { main: 80, horizontal: false, reverse: false },
        direction: 2,
        cross_direction: 1,
        user: 1,
        debug: true,
      },
      slivers,
      revision: 0,
      basis: 0,
      prepared: [],
    });
  const unknown = { extent: null, grid: null },
    measured = { extent: 20, grid: null };
  try {
    const lost = start(1, [unknown]),
      other = start(2, [unknown]);
    let result = start(1, Array(12).fill(measured));
    assert.ok(result.handle && !result.measure && result.items.length < 12);
    assert.equal(wasm.cancelScrollFrame(lost.handle), false);
    assert.equal(wasm.cancelScrollFrame(other.handle), true);
    const handle = result.handle;
    result = wasm.resumeScrollFrame({ handle, measured: null, box_extent: null, prepared: [] });
    assert.deepEqual(result.limits, { minimum: 0, maximum: 160 });
    assert.throws(
      () => wasm.resumeScrollFrame({ handle, measured: null, box_extent: null, prepared: [] }),
      /expired/,
    );
  } finally {
    wasm.close();
  }
});
