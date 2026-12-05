// SPDX-License-Identifier: BSD-3-Clause
import type { TaffySession } from './taffy.ts';
import type {
  DirtyRoute,
  PipelineRules,
  ParagraphRequest,
  Bounds,
  ParagraphDemand,
  ParagraphWidthSource,
} from './taffy.generated.ts';

type Decision<T> = T | { fact: number; no: Decision<T>; yes: Decision<T> };
type Outcome = boolean | DirtyRoute;
export interface LayoutPolicy {
  paragraphs: PipelineRules['paragraphs'];
  boundary: Decision<boolean>;
  invalidate: Decision<DirtyRoute>;
}

// Collapse constant subtrees so overridden getters are observed only when the
// engine's decision needs them. The most significant input is observed first.
function compile<T extends Outcome>(values: readonly T[], fact = 0): Decision<T> {
  if (values.every((v) => v === values[0])) return values[0]!;
  const half = values.length / 2;
  return {
    fact,
    no: compile(values.slice(0, half), fact + 1),
    yes: compile(values.slice(half), fact + 1),
  };
}
export function decideLayout<T extends Outcome, C, A>(
  rule: Decision<T>,
  context: C,
  argument: A,
  read: (context: C, argument: A, fact: number) => boolean,
): T {
  while (typeof rule === 'object') rule = read(context, argument, rule.fact) ? rule.yes : rule.no;
  return rule;
}
const policies = new WeakMap<TaffySession, LayoutPolicy | Promise<LayoutPolicy>>();
export function prepareLayoutPolicy(session: TaffySession): LayoutPolicy | Promise<LayoutPolicy> {
  if (session.closed) throw Error('Taffy session is closed');
  const known = policies.get(session);
  if (known) return known;
  const finish = (rules: PipelineRules): LayoutPolicy => {
    if (
      rules.paragraphs.length !== 8 ||
      rules.boundary.length !== 16 ||
      rules.invalidate.length !== 32
    )
      throw Error('Invalid Taffy layout policy');
    const policy = {
      paragraphs: rules.paragraphs,
      boundary: compile(rules.boundary),
      invalidate: compile(rules.invalidate),
    };
    policies.set(session, policy);
    return policy;
  };
  const reply = session.pipelineRules(1);
  if (!(reply instanceof Promise)) return finish(reply);
  const pending = reply.then(finish).catch((error) => {
    policies.delete(session);
    throw error;
  });
  policies.set(session, pending);
  return pending;
}

/** Only ordinary, finite-lower-bound intervals are covered by the projection.
 * Other probes, malformed packets and their diagnostics go through Rust. */
export function hasProjectionBounds(b: Bounds): boolean {
  return (
    Number.isFinite(b.min_width) &&
    Number.isFinite(b.min_height) &&
    typeof b.max_width === 'number' &&
    typeof b.max_height === 'number' &&
    b.min_width >= 0 &&
    b.min_height >= 0 &&
    b.min_width <= b.max_width &&
    b.min_height <= b.max_height
  );
}
export function admittedParagraphDemand(
  session: TaffySession,
  q: ParagraphRequest,
): ParagraphDemand | undefined {
  const policy = policies.get(session);
  if (
    !policy ||
    policy instanceof Promise ||
    !hasProjectionBounds(q.bounds) ||
    typeof q.soft_wrap !== 'boolean' ||
    typeof q.ellipsis !== 'boolean' ||
    typeof q.intrinsic !== 'boolean'
  )
    return;
  const flags = (Number(q.soft_wrap) << 2) | (Number(q.ellipsis) << 1) | Number(q.intrinsic);
  const plan = policy.paragraphs[flags]!;
  const width = (source: ParagraphWidthSource) =>
    source === 'Minimum'
      ? q.bounds.min_width
      : source === 'Maximum'
        ? q.bounds.max_width
        : Infinity;
  return {
    inline_width: width(plan.inline),
    min_width: width(plan.min),
    max_width: width(plan.max),
    accept_natural_width: plan.allow_natural,
    accept_natural_height: plan.allow_natural,
  };
}
