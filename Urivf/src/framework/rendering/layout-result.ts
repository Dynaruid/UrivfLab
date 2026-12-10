// SPDX-License-Identifier: BSD-3-Clause
/** The layout engine always answers in the caller's stack. Only an asynchronous
 * user delegate makes a layout step a Promise; the steps then resume in order. */
import { captureLayout, inLayout } from './layout-context.ts';
export { PublishedLayoutValue } from './layout-context.ts';

export type LayoutResult<T> = T | Promise<T>;

/** Yield only for an asynchronous delegate. A synchronous child runs inline. */
export function* readLayout<T>(value: LayoutResult<T>): Generator<Promise<unknown>, T, unknown> {
  if (value instanceof Promise) return (yield value) as T;
  return value;
}

export function layoutSteps<C, T>(
  receiver: C,
  calculate: (this: C) => Generator<Promise<unknown>, LayoutResult<T>, unknown>,
): LayoutResult<T> {
  const steps = calculate.call(receiver);
  function resume(step: IteratorResult<Promise<unknown>, LayoutResult<T>>): LayoutResult<T> {
    if (step.done) return step.value;
    const context = captureLayout();
    return step.value.then(
      (value) => inLayout(context, (value) => resume(steps.next(value)), value),
      (error) => inLayout(context, (error) => resume(steps.throw(error)), error),
    );
  }
  return resume(steps.next());
}

/** Sequential child measurement preserves delegate order across asynchronous delegates. */
export function mapLayout<T, U>(
  items: readonly T[],
  measure: (item: T, index: number) => LayoutResult<U>,
): LayoutResult<U[]> {
  return layoutSteps(undefined, function* () {
    const values: U[] = [];
    for (let i = 0; i < items.length; i++) values.push(yield* readLayout(measure(items[i]!, i)));
    return values;
  });
}

export function afterLayout<T, U>(
  value: LayoutResult<T>,
  next: (value: T) => LayoutResult<U>,
): LayoutResult<U> {
  if (!(value instanceof Promise)) return next(value);
  const context = captureLayout();
  return value.then((value) => inLayout(context, next, value));
}
