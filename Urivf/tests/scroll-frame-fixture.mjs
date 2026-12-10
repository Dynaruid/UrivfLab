// SPDX-License-Identifier: BSD-3-Clause
import { FrameScheduler } from '@urivf/core/framework/scheduler/scheduler';
import {
  registerTickerScheduler,
  unregisterTickerScheduler,
} from '@urivf/core/internal/framework/widgets/ticker-scheduler';
import fs from 'node:fs';
import { BuildOwner } from '@urivf/core/framework/widgets/framework';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import { Viewport } from '@urivf/core/framework/widgets/viewport';
import {
  ColoredBox,
  SizedBox,
  SliverPadding,
  SliverToBoxAdapter,
} from '@urivf/core/framework/widgets/basic';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { SliverGrid } from '@urivf/core/framework/widgets/sliver';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { AxisDirection } from '@urivf/core/framework/painting/basic-types';
import { PipelineOwner } from '@urivf/core/framework/rendering/object';
import { ViewportOffset } from '@urivf/core/framework/rendering/viewport-offset';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';
import { createTaffySession } from '@urivf/core/hosting/taffy';
import { sliverShape } from '@urivf/core/framework/rendering/sliver';

export function scrollFrameFixture(columns, { reserved = true, intercept } = {}) {
  const module = new WebAssembly.Module(
    fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
  );
  const engine = webTaffySession(module),
    calls = [],
    commands = {};
  for (const [key, fn] of Object.entries(engine)) {
    if (typeof fn !== 'function') continue;
    if (!reserved && key === 'scrollFrame') continue;
    const name = key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
    commands[name] = async (q) => {
      calls.push(name);
      const reply = fn(q);
      if (intercept) await intercept(name, q, reply);
      return reply;
    };
  }
  const session = createTaffySession({ deferred: true, remote: true }, commands, async () => {});
  const clock = { now: () => 0 },
    scheduler = new FrameScheduler(clock, () => {});
  const pipeline = new PipelineOwner({ taffy: session }),
    owner = new BuildOwner(
      { clock, scheduler },
      () => {},
      (cb) => scheduler.addPostFrame(cb),
    );
  registerTickerScheduler(owner, scheduler);
  const offsets = [ViewportOffset.zero()];
  const grids = [0, 1, 2].map((group) =>
    SliverGrid.count({
      children: Array.from({ length: 6 }, () => new SizedBox(12, 12)),
      crossAxisCount: columns,
      semanticIndexOffset: group * 6,
    }),
  );
  const element = new Directionality(
    'ltr',
    new Viewport({
      crossAxisDirection: AxisDirection.right,
      offset: offsets[0],
      slivers: grids.flatMap((grid, i) => [
        new SliverToBoxAdapter({
          child: new LayoutBuilder(
            (_, bounds) =>
              new SizedBox(
                undefined,
                (bounds.maxWidth < 290 ? 72 : 35) + i,
                new ColoredBox({ color: 0xff222222 }),
              ),
          ),
        }),
        new SliverPadding({ padding: EdgeInsets.all(8), sliver: grid }),
      ]),
    }),
  ).createElement();
  element.mount(undefined, owner);
  owner.flushBuild();
  const viewport = element.findRenderObject();
  pipeline.setRoot(viewport);
  let limits;
  function move(y) {
    const offset = ViewportOffset.fixed(y);
    offset.applyContentDimensions = (min, max) => {
      limits = [min, max];
      return true;
    };
    viewport.offset = offset;
    offsets.push(offset);
  }
  function snapshot() {
    return {
      limits,
      slivers: viewport.children.map((child) => ({
        shape: sliverShape(child.geometry),
        point: child.parentData.paintOffset,
        grid: child.child?._frameGrid
          ? {
              shape: sliverShape(child.child.geometry),
              tiles: [...child.child.activeChildren].map((box) => [
                box.parentData.index,
                box.parentData.layoutOffset,
                box.parentData.crossAxisOffset,
                box.size.width,
                box.size.height,
              ]),
            }
          : undefined,
      })),
    };
  }
  async function close() {
    pipeline.setRoot(undefined);
    element.unmount();
    pipeline.dispose();
    for (const o of offsets) o.dispose();
    unregisterTickerScheduler(owner);
    scheduler.dispose();
    await session.close();
    engine.close();
  }
  return { pipeline, viewport, move, snapshot, grids, calls, close };
}
