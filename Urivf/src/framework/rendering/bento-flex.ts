// SPDX-License-Identifier: BSD-3-Clause
import {
  encode_layout_flex,
  type ChildDemand,
  type ChildMeasurement,
  type FlexPlacement,
  type FlexStart,
} from '../../hosting/taffy.generated.ts';
import { isEngineLayoutSession, type TaffySession } from '../../hosting/taffy.ts';
import { layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';

type Wave = { requests: ChildDemand[]; measured: ChildMeasurement[] };
type Plan = { waves: Wave[]; result: FlexPlacement };
const plans = new WeakMap<TaffySession, Map<string, Plan>>();
function sameMeasurements(a: ChildMeasurement[], b: ChildMeasurement[]): boolean {
  return (
    a.length === b.length &&
    a.every((m, i) => {
      const n = b[i]!;
      return (
        Object.is(m.size.width, n.size.width) &&
        Object.is(m.size.height, n.size.height) &&
        Object.is(m.baseline, n.baseline)
      );
    })
  );
}

/** Rust determines every demand and placement. A repeated layout still visits
 * each child and baseline. A changed answer resumes with the measured prefix. */
export function measureFlex(
  session: TaffySession,
  start: FlexStart,
  measure: (wave: ChildDemand[]) => LayoutResult<ChildMeasurement[]>,
): LayoutResult<FlexPlacement> {
  return layoutSteps(undefined, function* () {
    const request = { start, handle: 0, measured: [], cancel: false };
    let cache: Map<string, Plan> | undefined;
    let key = '';
    if (isEngineLayoutSession(session) && start.policy.items.length <= 32) {
      cache = plans.get(session);
      if (!cache) plans.set(session, (cache = new Map()));
      key = String.fromCharCode(...encode_layout_flex(request, 0));
    }
    const plan = cache?.get(key);
    const waves: Wave[] = [];
    if (plan) {
      let matches = true;
      for (const wave of plan.waves) {
        const measured = yield* readLayout(measure(wave.requests));
        waves.push({ requests: wave.requests, measured });
        if (!sameMeasurements(measured, wave.measured)) {
          matches = false;
          break;
        }
      }
      if (matches) {
        if (session.closed) throw Error('Taffy session is closed');
        return plan.result;
      }
    }
    let step = yield* readLayout(session.layoutFlex(request));
    let index = 0;
    while (!step.result) {
      let measured: ChildMeasurement[];
      try {
        // A deterministic Rust start and equal preceding answers reproduce the
        // very same demand up to and including the first changed answer.
        measured = waves[index]?.measured ?? (yield* readLayout(measure(step.requests)));
        if (cache)
          waves[index] = {
            requests: step.requests,
            measured: measured.map((m) => ({ size: { ...m.size }, baseline: m.baseline })),
          };
      } catch (error) {
        try {
          yield* readLayout(
            session.layoutFlex({ handle: step.handle, start: null, measured: [], cancel: true }),
          );
        } catch {
          /* Closing the session also retires its outstanding handle. */
        }
        throw error;
      }
      step = yield* readLayout(
        session.layoutFlex({ handle: step.handle, start: null, measured, cancel: false }),
      );
      index++;
    }
    if (cache) {
      if (cache.size >= 128 && !cache.has(key)) cache.delete(cache.keys().next().value!);
      cache.set(key, {
        waves,
        result: {
          ...step.result,
          size: { ...step.result.size },
          offsets: step.result.offsets.map((p) => ({ ...p })),
        },
      });
    }
    return step.result;
  });
}
