// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2026 phantom. All rights reserved.
// Adapted from Doroti SectionExtentIndex. See licenses/section-list-sources.json.
import { execution } from './layout-context.ts';
import {
  PublishedLayoutValue,
  afterLayout,
  layoutSteps,
  readLayout,
  type LayoutResult,
} from './layout-result.ts';
import type { TaffySession } from '../../hosting/taffy.ts';
import { supportsSectionScroll } from '../../hosting/taffy.ts';
import type { SectionWindowInput } from '../../hosting/taffy.generated.ts';
import { invariant } from '../../foundation/errors.ts';
import type { TextScaler } from '../painting/text-scaler.ts';
import { Axis } from '../painting/basic-types.ts';

export type SectionExtentMeasurement = 'unmeasured' | 'measured' | 'invalidated';
interface Configuration {
  readonly width: number;
  readonly revision: object | null;
  readonly axis: Axis;
  readonly environment: SectionExtentEnvironment | null;
  readonly extents: Float64Array;
  readonly prefixes: Float64Array;
  lease?: {
    session: TaffySession;
    handle: number;
    ranks: Map<number, number>;
    edits: number;
    revision: number;
  };
  pending?: { session: TaffySession; task: Promise<number> };
  version: number;
  readonly states: Uint8Array;
}
export interface SectionAnchor {
  readonly index: number;
  readonly offset: number;
}
/** @internal Metric dependencies captured by the canonical sliver Widget. */
export interface SectionExtentEnvironment {
  readonly deviceScale: number;
  readonly textScale: number;
  readonly textScaler: TextScaler | null;
  readonly boldText: boolean;
  readonly direction: 'ltr' | 'rtl' | null;
  readonly locale: string | null;
}
function sameEnvironment(
  a: SectionExtentEnvironment | null,
  b: SectionExtentEnvironment | null,
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.deviceScale === b.deviceScale &&
      a.textScale === b.textScale &&
      a.textScaler === b.textScaler &&
      a.boldText === b.boldText &&
      a.direction === b.direction &&
      a.locale === b.locale)
  );
}

/** Bounded height estimates for lazy, variable-height sections. Estimates only
 * locate work; the renderer always lays out visible children at their real size.
 * One index belongs to one mounted sliver. Width/revision caches are limited to
 * two configurations, and a revision uses object identity. */
export class SectionExtentIndex {
  readonly count: number;
  readonly estimatedExtent: number;
  private epoch = 0;
  private current: Configuration | null = null;
  private previous: Configuration | null = null;
  private observer: (() => void) | null = null;
  private request: SectionAnchor | null = null;
  private readonly anchorValue = new PublishedLayoutValue<SectionAnchor>({ index: 0, offset: 0 });
  private requestGeneration = 0;
  constructor(
    count: number,
    { estimatedExtent = 300 }: { readonly estimatedExtent?: number } = {},
  ) {
    invariant(
      Number.isSafeInteger(count) && count >= 0 && count <= 4096,
      'invalid-section-count',
      'Section count must be between zero and 4096',
    );
    invariant(
      Number.isFinite(estimatedExtent) &&
        estimatedExtent > 0 &&
        Number.isFinite(estimatedExtent * count),
      'invalid-section-estimate',
      'Section estimate and total must be finite and positive',
    );
    this.count = count;
    this.estimatedExtent = estimatedExtent;
    Object.defineProperties(this, {
      count: { writable: false, configurable: false },
      estimatedExtent: { writable: false, configurable: false },
    });
  }
  get cachedConfigurations(): number {
    return this.current === null ? 0 : this.previous === null ? 1 : 2;
  }
  get numericStorageBytes(): number {
    return this.cachedConfigurations * (this.count * 17 + 8);
  }
  get totalExtent(): number {
    return this.prefix(this.count);
  }
  get anchor(): SectionAnchor {
    return Object.freeze({ ...this.anchorValue.value });
  }
  requestItem(index: number, { offset = 0 }: { readonly offset?: number } = {}): void {
    this.checkIndex(index);
    invariant(
      Number.isFinite(offset) && offset >= 0,
      'invalid-section-anchor',
      'Section anchor offset must be finite and nonnegative',
    );
    this.requestGeneration++;
    this.request = { index, offset };
    this.observer?.();
  }
  /** Invalidating a section keeps its old height as an estimate. The next
   * materialization measures it again, without creating offscreen children. */
  invalidate(index: number): void {
    this.checkIndex(index);
    if (this.current) this.current.states[index] = 2;
    if (this.previous) this.previous.states[index] = 2;
    this.observer?.();
  }
  measurement(index: number): SectionExtentMeasurement {
    this.checkIndex(index);
    const state = this.current?.states[index] ?? 0;
    return state === 1 ? 'measured' : state === 2 ? 'invalidated' : 'unmeasured';
  }
  prefix(count: number): number {
    invariant(
      Number.isSafeInteger(count) && count >= 0 && count <= this.count,
      'invalid-section-prefix',
      'Section prefix must be within the item count',
    );
    if (this.current === null) return count * this.estimatedExtent;
    return this.current.prefixes[count]!;
  }
  indexAtOffset(offset: number, session: TaffySession): LayoutResult<number> {
    invariant(Number.isFinite(offset), 'invalid-section-offset', 'Section offset must be finite');
    return afterLayout(this.ranks([offset], session), (ranks) => ranks[0]!);
  }
  ranks(offsets: number[], session: TaffySession): LayoutResult<number[]> {
    const config = this.current;
    if (!config)
      return session.sectionRanks({
        handle: 0,
        count: this.count,
        estimate: this.estimatedExtent,
        offsets,
      });
    return afterLayout(this.ensureLease(config, session), (handle) => {
      const lease = config.lease!;
      if (
        lease.edits === 0 &&
        !session.closed &&
        offsets.every((offset) => lease.ranks.has(offset))
      )
        return offsets.map((offset) => lease.ranks.get(offset)!);
      const revision = lease.revision;
      return afterLayout(
        session.sectionRanks({
          handle,
          count: this.count,
          estimate: this.estimatedExtent,
          offsets,
        }),
        (result) => {
          if (config.lease === lease && !lease.edits && revision === lease.revision) {
            for (let i = 0; i < offsets.length; i++) {
              if (lease.ranks.size >= 64 && !lease.ranks.has(offsets[i]!))
                lease.ranks.delete(lease.ranks.keys().next().value!);
              lease.ranks.set(offsets[i]!, result[i]!);
            }
          }
          return result;
        },
      );
    });
  }
  private ensureLease(config: Configuration, session: TaffySession): LayoutResult<number> {
    if (config.lease?.session === session) return config.lease.handle;
    if (config.pending?.session === session) return config.pending.task;
    this.release(config);
    const epoch = this.epoch,
      version = config.version;
    const task = afterLayout(
      session.sectionOpen({ extents: Array.from(config.extents) }),
      (result) => {
        if (
          this.epoch !== epoch ||
          config.version !== version ||
          (this.current !== config && this.previous !== config)
        ) {
          if (!session.closed) this.closeLease(session, result.handle);
          throw new Error('Section index detached during layout');
        }
        config.lease = { session, handle: result.handle, ranks: new Map(), edits: 0, revision: 0 };
        config.prefixes.set(result.prefixes);
        return result.handle;
      },
    );
    if (!(task instanceof Promise)) return task;
    const promise = task.finally(() => {
      if (config.pending?.task === promise) delete config.pending;
    });
    config.pending = { session, task: promise };
    return promise;
  }
  /** @internal Use one read of the existing Rust index during an ordinary scroll.
   * A size edit, replacement index or detached view invalidates the ranked window. */
  _stableScroll(
    width: number,
    revision: object | null,
    environment: SectionExtentEnvironment | null,
    axis: Axis,
    session: TaffySession,
  ) {
    const config = this.current,
      lease = config?.lease;
    if (
      !supportsSectionScroll(session) ||
      Object.getPrototypeOf(this) !== SectionExtentIndex.prototype ||
      !config ||
      !lease ||
      lease.session !== session ||
      lease.edits ||
      this.request ||
      config.width !== width ||
      config.revision !== revision ||
      config.axis !== axis ||
      !sameEnvironment(config.environment, environment)
    )
      return;
    const version = lease.revision;
    const current = () =>
      this.current === config &&
      config.lease === lease &&
      !session.closed &&
      !lease.edits &&
      lease.revision === version;
    return {
      current,
      read: (view: SectionWindowInput) =>
        current() && Number.isFinite(view.scroll + view.paint + view.viewport) &&
        Number.isFinite(view.scroll + view.origin)
          ? afterLayout(session.sectionScroll({ handle: lease.handle, view }), (result) =>
              current() ? result : undefined,
            )
          : undefined,
    };
  }
  private release(config: Configuration | null): void {
    if (!config) return;
    const lease = config.lease;
    config.version++;
    delete config.pending;
    delete config.lease;
    if (lease && !lease.session.closed) this.closeLease(lease.session, lease.handle);
  }
  private closeLease(session: TaffySession, handle: number): void {
    const reply = session.sectionClose(handle);
    if (reply instanceof Promise) void reply.catch(() => {});
  }
  /** @internal Only the owning sliver may configure and measure this index. */
  _attach(observer: () => void): void {
    invariant(
      this.observer === null || this.observer === observer,
      'section-index-already-attached',
      'A SectionExtentIndex cannot be shared by mounted slivers',
    );
    this.observer = observer;
  }
  /** @internal */
  _detach(observer: () => void): void {
    if (this.observer === observer) {
      this.observer = null;
      this.epoch++;
      this.release(this.current);
      this.release(this.previous);
    }
  }
  /** @internal */
  _configure(
    width: number,
    revision: object | null,
    environment: SectionExtentEnvironment | null = null,
    axis: Axis,
    session: TaffySession,
  ): LayoutResult<boolean> {
    invariant(
      Number.isFinite(width) && width >= 0,
      'invalid-section-width',
      'Section width must be finite and nonnegative',
    );
    if (
      this.current?.width === width &&
      this.current.revision === revision &&
      this.current.axis === axis &&
      sameEnvironment(this.current.environment, environment)
    )
      return afterLayout(this.ensureLease(this.current, session), () => false);
    if (
      this.previous?.width === width &&
      this.previous.revision === revision &&
      this.previous.axis === axis &&
      sameEnvironment(this.previous.environment, environment)
    ) {
      [this.current, this.previous] = [this.previous, this.current];
      return afterLayout(this.ensureLease(this.current!, session), () => true);
    }
    const next: Configuration = {
      width,
      revision,
      axis,
      environment: environment === null ? null : Object.freeze({ ...environment }),
      extents: new Float64Array(this.count),
      prefixes:
        this.current?.prefixes.slice() ??
        Float64Array.from({ length: this.count + 1 }, (_, n) => n * this.estimatedExtent),
      version: 0,
      states: new Uint8Array(this.count),
    };
    for (let i = 0; i < this.count; i++) {
      const extent = this.current?.extents[i] ?? this.estimatedExtent;
      next.extents[i] = extent;
      next.states[i] = this.current === null ? 0 : 2;
    }
    this.release(this.previous);
    this.previous = this.current;
    this.current = next;
    return afterLayout(this.ensureLease(next, session), () => true);
  }
  /** @internal */
  _measure(index: number, extent: number, session: TaffySession): LayoutResult<void> {
    this.checkIndex(index);
    const config = this.current;
    invariant(
      config !== null && Number.isFinite(extent) && extent >= 0,
      'invalid-section-measurement',
      'Section measurement requires a configuration and a finite nonnegative extent',
    );
    if (config.extents[index] === extent) {
      config.states[index] = 1;
      return;
    }
    return layoutSteps(this, function* () {
      const handle = yield* readLayout(this.ensureLease(config, session));
      const lease = config.lease!;
      lease.revision++;
      lease.edits++;
      lease.ranks.clear();
      try {
        const prefixes = yield* readLayout(session.sectionChange({ handle, index, extent }));
        if (config.lease !== lease) return;
        config.prefixes.set(prefixes, index + 1);
        config.extents[index] = extent;
        config.states[index] = 1;
      } finally {
        lease.edits--;
      }
    });
  }
  /** @internal */
  _takeRequest(): SectionAnchor | null {
    const request = this.request;
    this.request = null;
    if (request && execution.draft) {
      const generation = this.requestGeneration;
      execution.draft.onDiscard(() => {
        if (this.requestGeneration === generation) this.request = request;
      });
    }
    return request;
  }
  /** @internal */
  _didLayout(index: number, offset: number): void {
    this.anchorValue.value = { index, offset };
  }
  private checkIndex(index: number): void {
    invariant(
      Number.isSafeInteger(index) && index >= 0 && index < this.count,
      'invalid-section-index',
      'Section index must be within the item count',
    );
  }
}
