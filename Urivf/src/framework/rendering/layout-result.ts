// SPDX-License-Identifier: BSD-3-Clause
/** A WASM operation completes in the caller's stack. Host IPC resumes the same
 * calculation after its response arrives. Both results can be awaited by delegates. */
import { captureLayout, inLayout } from './layout-context.ts';
export { PublishedLayoutValue } from './layout-context.ts';

export type LayoutResult<T> = T | Promise<T>;

/** Yield only at an actual host boundary. A synchronous child runs inline. */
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

/** Sequential child measurement preserves delegate order across IPC boundaries. */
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
