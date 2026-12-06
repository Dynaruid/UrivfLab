// SPDX-License-Identifier: BSD-3-Clause
import type {
  ScrollPlanResult,
  PaintAxis,
  SliverRecord,
  SliverResponse,
  BoxScrollPlacement,
  ScrollInsets,
  PaddedScrollStart,
  PaddedListResult,
  SliverMetrics,
  ScrollPlanRequest,
  FixedListHint,
  PaddedFixedList,
  ListGeometry,
  MeasuredListHint,
} from '../../hosting/taffy.generated.ts';
import { submitScrollList } from './taffy-tree.ts';
import { canPrefetchScroll } from '../../hosting/taffy.ts';
import { afterLayout, type LayoutResult } from './layout-result.ts';
import type { TaffySession } from '../../hosting/taffy.ts';
import type { SliverConstraints } from './sliver.ts';

export type PreparedScroll = {
  result: ScrollPlanResult;
  carousel: ScrollPlanRequest['carousel'];
  axis: PaintAxis;
  session: TaffySession;
  debug: boolean;
  padded?: {
    insets: ScrollInsets;
    start: PaddedScrollStart;
    measured?: MeasuredListHint | undefined;
  };
  directFixed?: PaddedFixedList;
  finished?: BoxScrollPlacement;
};
export const scrollPlanConstraints = new WeakMap<SliverConstraints, PreparedScroll>();
export const measuredPadding = new WeakMap<object, { insets: ScrollInsets; child: object }>();
export const measuredFixedLists = new WeakMap<object, FixedListHint>();
export const measuredLists = new WeakMap<object, MeasuredListHint>();
export type InnerScroll = {
  outer: PreparedScroll;
  insets: ScrollInsets;
  view: SliverMetrics;
  start: PaddedScrollStart;
  finish?: PaddedListResult;
  fixed?: PaddedFixedList;
};
export const innerScrollConstraints = new WeakMap<SliverConstraints, InnerScroll>();

export function sameFields<T extends object>(a: T, b: T): boolean {
  return (Object.keys(a) as (keyof T)[]).every((key) => Object.is(a[key], b[key]));
}

type Request = {
  session: TaffySession;
  q: ScrollPlanRequest;
  insets?: ScrollInsets | undefined;
  fixed?: FixedListHint | undefined;
  measured?: MeasuredListHint | undefined;
};
const noInsets: ScrollInsets = { before: 0, main: 0, cross: 0 };
type Candidate = { request: Request; value: LayoutResult<PreparedScroll | undefined> };
function run({ session, q, insets, fixed, measured }: Request): LayoutResult<PreparedScroll> {
  const base = { session, axis: q.axis, debug: q.debug, carousel: q.carousel };
  return insets || fixed
    ? afterLayout(
        session.paddedScrollStart({
          scroll: q,
          insets: insets ?? noInsets,
          fixed: fixed ?? null,
          measured: measured ?? null,
        }),
        (start) => {
          const plan: PreparedScroll = { ...base, result: start.scroll };
          if (insets) plan.padded = { start, insets, measured };
          // An unwrapped list may consume the same engine page only if zero
          // insets produced precisely the constraints sent to the actual child.
          else if (start.fixed && sameFields(start.record, start.scroll.record))
            plan.directFixed = start.fixed;
          return plan;
        },
      )
    : afterLayout(session.scrollPlan(q), (result) => ({ ...base, result }));
}
/** Use the time between input delivery and layout for one read-only host call.
 * Never queue speculation behind real work; consume only exactly matching inputs. */
export class ScrollLookahead {
  private last?: Request;
  private candidate: Candidate | undefined;
  onMotion(offset: number): void {
    const last = this.last;
    if (
      !last ||
      this.candidate ||
      !Number.isFinite(offset) ||
      !canPrefetchScroll(last.session) ||
      Object.is(offset, last.q.plan.offset)
    )
      return;
    const request = { ...last, q: { ...last.q, plan: { ...last.q.plan, offset } } };
    // Keep at most one speculative request until layout consumes it.
    try {
      const value = run(request);
      const candidate: Candidate = { request, value };
      this.candidate = candidate;
      if (value instanceof Promise)
        candidate.value = value.then(
          (plan) => (candidate.value = plan),
          () => (candidate.value = undefined),
        );
    } catch {
      /* A real layout reports errors through the normal path. */
    }
  }
  take(request: Request): LayoutResult<PreparedScroll> {
    this.last = request;
    const saved = this.candidate;
    this.candidate = undefined;
    const prev = saved?.request,
      q = request.q;
    if (
      saved &&
      prev &&
      prev.session === request.session &&
      prev.insets === request.insets &&
      prev.fixed === request.fixed &&
      prev.measured === request.measured &&
      (prev.q.carousel === q.carousel ||
        (!!prev.q.carousel && !!q.carousel && sameFields(prev.q.carousel, q.carousel))) &&
      sameFields(prev.q.plan, q.plan) &&
      sameFields(prev.q.axis, q.axis) &&
      Object.is(prev.q.extent, q.extent) &&
      Object.is(prev.q.cross, q.cross) &&
      prev.q.direction === q.direction &&
      prev.q.cross_direction === q.cross_direction &&
      prev.q.debug === q.debug
    )
      return afterLayout(saved.value, (plan) => plan ?? run(request));
    return run(request);
  }
}

export function matchingFixedList(fixed: PaddedFixedList | undefined, list: ListGeometry) {
  if (!fixed || list.policy !== 'Fixed' || list.clipped) return;
  const { page, finish, extent } = fixed;
  const offsets = page.offsets;
  const count = offsets.length - 1;
  if (
    list.last_index !== page.first + count - 1 ||
    list.paint_last !== page.paint_last ||
    list.children.length !== count ||
    !Object.is(list.range.from, offsets[0]) ||
    !Object.is(list.range.to, offsets[count]) ||
    !Object.is(list.extent, finish.list.shape.scroll)
  )
    return;
  if (
    list.children.every(
      (child, i) => Object.is(child.offset, offsets[i]) && Object.is(child.extent, extent),
    )
  )
    return finish;
}

export function finishInnerList(
  sliver: object,
  inner: InnerScroll,
  list: ListGeometry,
): LayoutResult<PaddedListResult> {
  const fixed = matchingFixedList(inner.fixed, list);
  if (fixed) return fixed;
  const eligible =
    list.policy === 'List' &&
    !list.clipped &&
    list.children.length <= 64 &&
    Number.isFinite(list.extent);
  const previous = inner.outer.padded?.measured;
  if (
    eligible &&
    inner.start.measured &&
    previous &&
    Object.is(previous.extent, list.extent) &&
    Object.is(previous.from, list.range.from) &&
    Object.is(previous.to, list.range.to) &&
    previous.children.length === list.children.length &&
    list.children.every(
      (c, i) =>
        Object.is(c.offset, previous.children[i]!.offset) &&
        Object.is(c.extent, previous.children[i]!.extent),
    )
  ) {
    return inner.start.measured;
  }
  return afterLayout(
    submitScrollList(inner.outer.session, {
      list,
      view: inner.view,
      insets: inner.insets,
      leading: inner.start.padding.before,
      axis: inner.outer.axis,
      cursor: inner.outer.result.begin.cursor,
    }),
    (result) => {
      if (eligible)
        measuredLists.set(sliver, {
          children: list.children.map(({ offset, extent }) => ({ offset, extent })),
          extent: list.extent,
          from: list.range.from,
          to: list.range.to,
        });
      else measuredLists.delete(sliver);
      return result;
    },
  );
}

export function approvedScrollRecord(
  plan: PreparedScroll,
  current: SliverRecord,
  session: TaffySession,
  debug: boolean,
  source: Pick<ScrollPlanResult, 'record' | 'valid_users'> = plan.result,
) {
  if (session !== plan.session || debug !== plan.debug || source.valid_users[current.user] !== true)
    return false;
  const expected = source.record;
  return (Object.keys(expected) as (keyof SliverRecord)[]).every(
    (key) => key === 'user' || Object.is(current[key], expected[key]),
  );
}

export function matchesScrollResponse(plan: PreparedScroll, g: SliverResponse): boolean {
  const s = (plan.finished ?? plan.result.placement)?.shape;
  if (!s) return false;
  return (
    !!g.axis &&
    Object.is(g.axis.main, plan.axis.main) &&
    g.axis.horizontal === plan.axis.horizontal &&
    g.axis.reverse === plan.axis.reverse &&
    g.correction === null &&
    g.visible === s.paint > 0 &&
    Object.is(g.paint_origin, s.origin) &&
    Object.is(g.paint, s.paint) &&
    Object.is(g.scroll, s.scroll) &&
    Object.is(g.layout, s.layout) &&
    Object.is(g.cache, s.cache) &&
    Object.is(g.maximum, s.maximum) &&
    Object.is(g.obstruction, s.obstruction)
  );
}
