// SPDX-License-Identifier: BSD-3-Clause
import type { PaintingContext } from '../painting/context.ts';
import type { Rect } from '../../ui/types.ts';

/** Drawn where a render object failed. Each failure owns one. */
export interface ErrorSurface {
  paint(context: PaintingContext, bounds: Rect): void;
  dispose(): void;
}
/** What a failed box takes on an axis without a limit. The engine sizes a failed node alike. */
export const failedExtent = Object.freeze({ width: 200, height: 100 });

// Resource bookkeeping no longer matches its owner after these, so nothing drawn later can be
// trusted. An app reaches them only through a defect in the framework or a renderer.
const ownershipCodes = new Set([
  'closed',
  'stale-owner',
  'invalid-owner',
  'stale-resource',
  'foreign-resource',
  'duplicate-resource',
  'invalid-resource-accounting',
  'text-cache-failed',
]);

/** Whether only the object that threw is affected, so the rest of the view may continue. */
export function isLocalFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  const local = (value: unknown): boolean => {
    if (!(value instanceof Error) || seen.has(value)) return true;
    seen.add(value);
    // A trapped module may have stopped halfway through a change to its memory.
    if (typeof WebAssembly === 'object' && value instanceof WebAssembly.RuntimeError) return false;
    if (ownershipCodes.has(String((value as { code?: unknown }).code))) return false;
    return local(value.cause) && (!(value instanceof AggregateError) || value.errors.every(local));
  };
  return local(error);
}
