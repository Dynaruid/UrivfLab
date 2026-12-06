// SPDX-License-Identifier: BSD-3-Clause
import type { Commands } from './taffy-session.generated.ts';
import {
  encode_publish_prepared_trees,
  type PreparedBoxTree,
  type PreparedReceipt,
} from './taffy.generated.ts';

type Reply<T> = T | Promise<T>;
type Transition = { before: number; after: number; packet: Uint8Array; receipt: PreparedReceipt };
function then<T, U>(result: Reply<T>, next: (value: T) => Reply<U>): Reply<U> {
  return result instanceof Promise ? result.then(next) : next(result);
}
function copyReceipt(r: PreparedReceipt): PreparedReceipt {
  // Only ticket-only replies are retained. The renderer hydrates its own copy.
  return { count: r.count, forecasts: r.forecasts.map((f) => ({ ...f })) };
}
function samePacket(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Two consecutive Rust commits must return to the identical registered state.
 * Only that exact cycle may run locally. A query or an edit first materializes
 * its outstanding half on the host. The surrounding session serializes calls. */
export function nativeBatchReplay(raw: Commands<boolean>, nextGeneration: () => number) {
  let last: Transition | undefined,
    reverse: Transition | undefined,
    outstanding: Transition | undefined;
  let current = 0;
  function synchronize<T>(
    generation: number,
    operation: (generation: number) => Reply<T>,
  ): Reply<T> {
    const step = outstanding;
    if (!step) return operation(generation);
    return then(
      raw.restore_box_transition({ before: step.before, after: step.after }, generation),
      (ok) => {
        if (!ok) throw Error('Taffy batch synchronization failed');
        outstanding = undefined;
        return operation(nextGeneration());
      },
    );
  }
  function barrier<I, O>(operation: (input: I, generation: number) => Reply<O>) {
    return (input: I, generation: number) => {
      last = reverse = undefined;
      current = 0;
      return synchronize(generation, (g) => operation(input, g));
    };
  }
  const commands: Commands<boolean> = {
    ...raw,
    scroll_frame: (q, g) =>
      q.prepared.length ? barrier(raw.scroll_frame)(q, g) : raw.scroll_frame(q, g),
    resume_scroll_frame: (q, g) =>
      q.prepared.length ? barrier(raw.resume_scroll_frame)(q, g) : raw.resume_scroll_frame(q, g),
    finish_prepared_scroll_list: barrier(raw.finish_prepared_scroll_list),
    layout_tree: barrier(raw.layout_tree),
    resume_tree: barrier(raw.resume_tree),
    layout_prepared_tree: barrier(raw.layout_prepared_tree),
    resume_prepared_tree: barrier(raw.resume_prepared_tree),
    publish_prepared_trees: barrier(raw.publish_prepared_trees),
    publish_box_transition: barrier(raw.publish_box_transition),
    restore_box_transition: barrier(raw.restore_box_transition),
  };
  function commit(items: PreparedBoxTree[], generation: number): Reply<PreparedReceipt> {
    if (
      !items.length ||
      items.length > 64 ||
      items.some((i) => i.revisions.length || i.leaves.length > 256)
    )
      return commands.publish_prepared_trees(items, generation);
    const packet = encode_publish_prepared_trees(items, 0);
    if (packet.byteLength > 65536) return commands.publish_prepared_trees(items, generation);
    if (last && reverse) {
      const step = last.before === current ? last : reverse;
      if (step.before === current && samePacket(step.packet, packet)) {
        current = step.after;
        outstanding = outstanding ? undefined : step;
        return copyReceipt(step.receipt);
      }
    }
    const prior = last;
    last = reverse = undefined;
    current = 0;
    return synchronize(generation, (g) => {
      // A pending restore can yield before the transport reads this batch.
      const sent = g === generation ? packet : encode_publish_prepared_trees(items, 0);
      return then(raw.publish_box_transition(items, g), (result) => {
        if (
          sent.byteLength <= 65536 &&
          result.before &&
          result.after &&
          result.before !== result.after &&
          result.receipt.forecasts.every((f) => f.ticket && !f.forecast)
        ) {
          last = {
            before: result.before,
            after: result.after,
            packet: sent,
            receipt: copyReceipt(result.receipt),
          };
          current = result.after;
          if (prior && prior.before === result.after && prior.after === result.before)
            reverse = prior;
        }
        return result.receipt;
      });
    });
  }
  return { commands, commit };
}
