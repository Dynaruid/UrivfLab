// SPDX-License-Identifier: BSD-3-Clause
import { ResourceAccounting } from './resources.ts';
import type { ResourceRegistry, ResourceAccountingRegistration } from './resources.ts';
import {
  admitAccountedTextLayoutResources,
  textLayoutOptionalHeadroom,
  textLimits,
} from '../ui/text.ts';
import type { TextInputCost } from '../ui/text.ts';
import { invariant } from '../foundation/errors.ts';
import type { TextLayout, TextLayoutInput, TextLayoutRequest } from '../ui/types.ts';

/** One service's costs follow actual logical producers and native retirement.
 * Identity tokens distinguish exact layouts even if a resource ID is reused;
 * the sidecar holds no paragraph, callback, resource body or additional lease. */
export class TextLayoutBudget {
  private readonly accounting: ResourceAccounting;
  private readonly identities = new WeakMap<TextLayout, object>();
  private readonly admittedCosts = new WeakMap<TextLayoutInput, TextInputCost>();
  constructor(private readonly registry: ResourceRegistry) {
    this.accounting = new ResourceAccounting(registry);
  }
  registration(
    layout: TextLayout,
    admitted: TextLayoutInput = layout.input,
  ): ResourceAccountingRegistration {
    const identity = this.identities.get(layout) ?? {},
      cost = this.admittedCosts.get(admitted);
    invariant(cost, 'unadmitted-text-layout', 'Paragraph registration requires its admitted input');
    this.identities.set(layout, identity);
    return { owner: this.accounting, identity, cost };
  }
  private snapshot(request: TextLayoutRequest, retained?: TextLayout) {
    const replacing = request.replacing,
      identity = replacing && this.identities.get(replacing);
    const previous = identity ? this.accounting.record(replacing!.resource, identity) : undefined;
    const retainedIdentity = retained && this.identities.get(retained);
    const reuse = retainedIdentity
      ? this.accounting.record(retained!.resource, retainedIdentity)
      : undefined;
    const totals = this.accounting.totals;
    const replacement = previous && previous.producers > 0 ? previous : undefined;
    const transitionLimit = textLimits.resources + textLimits.pageTransitionReserve;
    // Existing producers can drain after the page scope ends. An exact
    // replacement or a synchronous measurement can still use their budget.
    const producerLimit = this.registry._inPageTransition
      ? transitionLimit
      : Math.max(
          textLimits.resources,
          replacement || request.transient ? Math.min(totals.producers, transitionLimit) : 0,
        );
    return {
      ...totals,
      replacement,
      reusing: reuse !== undefined,
      producerLimit,
    };
  }
  admit(
    input: TextLayoutInput,
    request: TextLayoutRequest = {},
    retained?: TextLayout,
    cache?: {
      limitRetention?(capacity: number, except?: TextLayout): void;
      trimIdle(except?: TextLayout): void;
    },
  ): void {
    // Never read fields of a foreign/Proxy layout just to reject its identity.
    // Cost serialization may run caller toJSON code. Read live counts afterward,
    // just as the iterable admission path does, before checking any limit.
    const cost = admitAccountedTextLayoutResources(
      (candidate) => {
        cache?.limitRetention?.(
          textLayoutOptionalHeadroom(this.registry.accountedTotals),
          retained,
        );
        const residentsExceedLimit = (state: ReturnType<TextLayoutBudget['snapshot']>) => {
          const added = state.reusing ? 0 : 1;
          return (
            state.resident + added > textLimits.retainedResources ||
            state.residentUnits + candidate.units * added > textLimits.retainedUnits ||
            state.residentBytes + candidate.bytes * added > textLimits.retainedInputBytes
          );
        };
        let state = this.snapshot(request, retained);
        if (cache && residentsExceedLimit(state)) {
          cache.trimIdle(retained);
          state = this.snapshot(request, retained);
        }
        const replacement = state.replacement;
        // Reclaim optional work at the ordinary limit before using the page
        // reserve. Frame leases can outlive the retired cache owners.
        if (
          state.producers - (replacement ? 1 : 0) >= textLimits.resources ||
          state.producerUnits - (replacement?.units ?? 0) + candidate.units >
            textLimits.producerUnits ||
          state.producerBytes - (replacement?.bytes ?? 0) + candidate.bytes >
            textLimits.producerInputBytes ||
          residentsExceedLimit(state)
        ) {
          if (this.registry.reclaimOptionalResources()) {
            state = this.snapshot(request, retained);
            if (cache && residentsExceedLimit(state)) {
              cache.trimIdle(retained);
              state = this.snapshot(request, retained);
            }
          }
        }
        return state;
      },
      input,
      request,
      retained,
    );
    this.admittedCosts.set(input, cost);
  }
}
