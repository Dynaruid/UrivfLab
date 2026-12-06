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
} from '../../hosting/taffy.generated.ts';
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
  padded?: { insets: ScrollInsets; start: PaddedScrollStart };
  finished?: BoxScrollPlacement;
};
export const scrollPlanConstraints = new WeakMap<SliverConstraints, PreparedScroll>();
export const measuredPadding = new WeakMap<object, { insets: ScrollInsets; child: object }>();
export const measuredFixedLists = new WeakMap<object, FixedListHint>();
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
};
function run({ session, q, insets, fixed }: Request): LayoutResult<PreparedScroll> {
  const base = { session, axis: q.axis, debug: q.debug, carousel: q.carousel };
  return insets
    ? afterLayout(
        session.paddedScrollStart({ scroll: q, insets, fixed: fixed ?? null }),
        (start) => ({
          ...base,
          result: start.scroll,
          padded: { start, insets },
        }),
      )
    : afterLayout(session.scrollPlan(q), (result) => ({ ...base, result }));
}
/** Use the time between input delivery and layout for one read-only host call.
 * Never queue speculation behind real work; consume only exactly matching inputs. */
export class ScrollLookahead {
  private last?: Request;
  private candidate: { request: Request; value: Promise<PreparedScroll | undefined> } | undefined;
  onMotion(offset: number): void {
    const last = this.last;
    if (
      !last ||
      !Number.isFinite(offset) ||
      !canPrefetchScroll(last.session) ||
      Object.is(offset, last.q.plan.offset)
    )
      return;
    const request = { ...last, q: { ...last.q, plan: { ...last.q.plan, offset } } };
    // Keep at most one speculative request until layout consumes it.
    if (this.candidate) return;
    try {
      this.candidate = { request, value: Promise.resolve(run(request)).catch(() => undefined) };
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
      return saved.value.then((plan) => plan ?? run(request));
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
