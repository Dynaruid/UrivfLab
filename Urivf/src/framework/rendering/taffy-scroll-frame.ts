// SPDX-License-Identifier: BSD-3-Clause
import type {
  FrameGridPlacement,
  ListGeometry,
  ListPlacement,
  FramePlacement,
  FrameSliver,
  FrameViewport,
  ScrollFrameResult,
  SequenceResult,
  SliverShape,
} from '../../hosting/taffy.generated.ts';
import { requestScrollFrame, type TaffySession } from '../../hosting/taffy.ts';
import { execution, PublishedLayoutValue } from './layout-context.ts';
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import type { RenderSliver, SliverConstraints } from './sliver.ts';
import { sameFields } from './taffy-scroll.ts';
import { submitScrollFrame } from './taffy-tree.ts';

export interface FrameSource {
  content: object;
  spec: FrameSliver;
}
export interface GridFrame {
  grid: FrameGridPlacement;
  source: NonNullable<FrameSliver['grid']>;
  session: TaffySession;
}
interface FrameChild {
  session: TaffySession;
  item?: FramePlacement;
  grid?: GridFrame;
  resolveBoxExtent?(extent: number): LayoutResult<SliverShape>;
}
export const frameChildren = new WeakMap<SliverConstraints, FrameChild>();

/** Accept row projections only after the live child manager has finished its work. */
export function projectedGridList(frame: GridFrame, list: ListGeometry): ListPlacement | undefined {
  if (list.policy !== 'Grid' || list.clipped) return;
  const { tile, page, rows, inner } = frame.grid;
  const count = Math.max(
    0,
    Math.min(page.last ?? Infinity, frame.source.children - 1) - page.first + 1,
  );
  const points = page.offsets;
  if (
    !count ||
    list.children.length !== count ||
    list.extent !== inner.scroll ||
    list.range.from !== points[0]!.y ||
    list.range.to !== points[count - 1]!.y + tile.main ||
    !list.children.every((child, i) => child.offset === points[i]!.y && child.extent === tile.main)
  )
    return;
  let row = 0;
  const positions = list.children.map((child, i) => {
    if (i && child.offset !== points[i - 1]!.y) ++row;
    return rows[row]!;
  });
  return { shape: inner, positions };
}

const cursorKeys = [
  'shrink',
  'obstruction',
  'scroll',
  'initial',
  'layout',
  'max_paint',
  'preceding',
  'paint',
  'cache',
  'origin',
] as const;
const childKeys = ['scroll', 'preceding', 'overlap', 'paint', 'cache', 'origin'] as const;
function advance(step: SequenceResult, item: FramePlacement, horizontal: boolean): SequenceResult {
  const delta = item.advance,
    cursor = { ...step.cursor },
    child = { ...step.child };
  let bit = 1,
    i = 0;
  for (const key of cursorKeys) {
    if (delta.mask & bit) cursor[key] = delta.values[i++]!;
    bit <<= 1;
  }
  for (const key of childKeys) {
    if (delta.mask & bit) child[key] = delta.values[i++]!;
    bit <<= 1;
  }
  if (i !== delta.values.length) throw Error('Invalid scroll cursor delta');
  return {
    cursor,
    child,
    correction: null,
    offset: delta.offset,
    physical: horizontal ? { x: delta.physical, y: 0 } : { x: 0, y: delta.physical },
  };
}
interface Member extends FrameSource {
  node: RenderSliver;
}
type Registration = {
  session: TaffySession;
  members: Member[];
  revision: number;
  basis: number;
  pages: (FrameGridPlacement['page'] | undefined)[];
};
function equal(a: Member, b: Member) {
  if (a.node !== b.node || a.content !== b.content || a.spec.extent !== b.spec.extent) return false;
  const x = a.spec.grid,
    y = b.spec.grid;
  return x && y
    ? x.children === y.children && sameFields(x.insets, y.insets) && sameFields(x.policy, y.policy)
    : x === y;
}
let nextOwner = 0;
export class ViewportFrames {
  readonly id = ++nextOwner;
  private readonly registered = new PublishedLayoutValue<readonly Registration[]>([]);
  start(
    session: TaffySession,
    view: FrameViewport,
    nodes: readonly RenderSliver[],
    sample: () => number | undefined,
  ): LayoutResult<FrameRun> | undefined {
    if (nodes.length < 2 || nodes.length > 128) return;
    const members: Member[] = [];
    for (const node of nodes) {
      const source = node._scrollFrameSource?.(view);
      if (!source) break;
      members.push({ ...source, node });
    }
    if (members.length < 2 || !members.some((m) => m.spec.grid)) return;
    const registered = this.registered.value;
    const old = registered.find(
      (old) =>
        old.session === session &&
        members.length === old.members.length &&
        members.every((m, i) => equal(m, old.members[i]!)),
    );
    const state: Registration = {
      session,
      members,
      revision: old?.revision ?? 0,
      basis: old?.basis ?? 0,
      pages: old?.pages.slice() ?? [],
    };
    const run = new FrameRun(state, view, sample, () => {
      const previous = registered.find((entry) => entry !== old && entry.session === session);
      this.registered.value = previous ? [state, previous] : [state];
    });
    return afterLayout(run.start(), () => run);
  }
}
export class FrameRun {
  reply!: ScrollFrameResult;
  private index = 0;
  private slot = 0;
  private handle = 0;
  private active = true;
  constructor(
    private state: Registration,
    private view: FrameViewport,
    private sample: () => number | undefined,
    private save: () => void,
  ) {}
  private receive(reply: ScrollFrameResult) {
    this.reply = reply;
    this.handle = reply.handle;
    this.slot = 0;
    try {
      execution.draft?.checkContinuation();
    } catch (error) {
      this.cancel();
      throw error;
    }
  }
  start() {
    return layoutSteps(this, function* () {
      const s = this.state;
      const draft = execution.draft;
      const send = () =>
        submitScrollFrame(s.session, (prepared) =>
          requestScrollFrame(s.session, () => {
            draft?.checkContinuation();
            const latest = !prepared.length ? this.sample() : undefined;
            if (latest !== undefined && Number.isFinite(latest)) this.view.plan.offset = latest;
            return {
              viewport: this.view,
              revision: s.revision,
              basis: s.basis,
              slivers: s.revision ? [] : s.members.map((m) => m.spec),
              prepared,
            };
          }),
        );
      this.receive(yield* readLayout(send()));
      if (!this.reply.revision && s.revision) {
        s.revision = s.basis = 0;
        s.pages = [];
        this.receive(yield* readLayout(send()));
      }
      s.revision = this.reply.revision;
      if (!s.revision || !this.reply.start || !this.reply.begin)
        throw Error('Incomplete scroll reservation');
      execution.draft?.onDiscard(() => this.cancel());
    });
  }
  cancel() {
    const h = this.handle,
      session = this.state.session;
    this.active = false;
    this.handle = 0;
    if (h && !session.closed) {
      const cancelled = session.cancelScrollFrame(h);
      if (cancelled instanceof Promise) void cancelled.catch(() => {});
    }
  }
  private resume(shape: SliverShape | null, extent: number | null = null) {
    const h = this.handle;
    return afterLayout(
      submitScrollFrame(this.state.session, (prepared) =>
        this.state.session.resumeScrollFrame({
          handle: h,
          measured: shape,
          box_extent: extent,
          prepared,
        }),
      ),
      (r) => this.receive(r),
    );
  }
  prepare(node: RenderSliver, c: SliverConstraints) {
    const member = this.state.members[this.index];
    if (!this.active || member?.node !== node || c.userScrollDirection.index !== this.view.user) {
      this.cancel();
      return;
    }
    const item = this.reply.items[this.slot] ?? this.reply.pending;
    const child: FrameChild = { session: this.state.session };
    frameChildren.set(c, child);
    if (!item) {
      if (this.reply.measure && member.spec.grid === null)
        child.resolveBoxExtent = (extent) =>
          afterLayout(this.resume(null, extent), () => {
            const measured = this.reply.items[0];
            if (!measured) throw Error('Missing measured box sliver placement');
            member.spec = { ...member.spec, extent };
            return measured.shape;
          });
      return;
    }
    child.item = item;
    if (item.grid && member.spec.grid) {
      const page = item.grid.page;
      if (!page.offsets.length) {
        const old = this.state.pages[this.index];
        if (!old || old.page_start !== page.page_start)
          throw Error('Missing scroll frame tile coordinates');
        page.offsets = old.offsets;
      }
      this.state.pages[this.index] = page;
      child.grid = { session: this.state.session, grid: item.grid, source: member.spec.grid };
    }
  }
  finish(step: SequenceResult, shape: SliverShape): LayoutResult<SequenceResult | undefined> {
    return layoutSteps(this, function* () {
      if (!this.active) return;
      execution.draft?.checkContinuation();
      if (this.slot === this.reply.items.length && this.reply.measure)
        yield* readLayout(this.resume(shape));
      const item = this.reply.items[this.slot++];
      if (!item || !sameFields(item.shape, shape)) {
        this.cancel();
        return;
      }
      ++this.index;
      const next = advance(step, item, this.view.axis.horizontal);
      if (this.slot === this.reply.items.length && this.handle && !this.reply.measure)
        yield* readLayout(this.resume(null));
      if (this.index === this.state.members.length && this.reply.limits) {
        this.state.basis = this.reply.basis;
        this.save();
      }
      return next;
    });
  }
  limits() {
    if (this.active && this.index === this.state.members.length && this.reply.limits) {
      return this.reply.limits;
    }
  }
}
