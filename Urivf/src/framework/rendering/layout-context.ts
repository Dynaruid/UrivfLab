// SPDX-License-Identifier: BSD-3-Clause
import type { PipelineOwner, RenderBox, RenderObject } from './object.ts';

export type IntrinsicQueryKind = 'minWidth' | 'maxWidth' | 'minHeight' | 'maxHeight';
export type LayoutQueryKind = IntrinsicQueryKind | 'dry' | 'dryBaseline' | 'baseline';

interface Execution {
  active?: RenderObject | undefined;
  callbacks: { root: RenderObject; owner: PipelineOwner }[];
  queries: { render: RenderBox<RenderObject>; kind: LayoutQueryKind }[];
  draft?: LayoutDraft | undefined;
}

// A suspended layout must not leave global mutation guards installed on the event loop.
export let execution: Execution = { callbacks: [], queries: [] };
export function captureLayout(): Execution {
  return {
    ...execution,
    callbacks: execution.callbacks.slice(),
    queries: execution.queries.slice(),
  };
}
export function inLayout<C, T>(context: Execution, action: (arg: C) => T, arg: C): T {
  const previous = execution;
  execution = context;
  try {
    return action(arg);
  } finally {
    execution = previous;
  }
}

type ApplyField = (value: unknown, owner: object, draft: LayoutDraft) => void;
interface FieldWrite {
  value: unknown;
  apply: ApplyField;
}
interface OwnerWrite extends FieldWrite {
  field: string;
  additional?: Map<string, FieldWrite>;
}
const interruptedLayout = Symbol('interrupted layout');
export class LayoutDraft {
  constructor(private readonly current: () => boolean) {}
  private readonly writes = new Map<object, OwnerWrite>();
  private notifications: (() => void)[] | undefined;
  afterPublication(callback: () => void): void {
    (this.notifications ??= []).push(callback);
  }
  private readonly discarded = new Set<() => void>();
  onDiscard(callback: () => void): void {
    this.discarded.add(callback);
  }
  readonly visited = new Set<RenderObject>();
  stale = false;
  get obsolete(): boolean {
    if (!this.stale && !this.current()) this.stale = true;
    return this.stale;
  }
  checkContinuation(): void {
    if (this.obsolete) throw interruptedLayout;
  }
  interrupted(error: unknown): boolean {
    return error === interruptedLayout && this.stale;
  }

  read<T>(owner: object, field: string, published: T): T {
    const first = this.writes.get(owner);
    const entry = first?.field === field ? first : first?.additional?.get(field);
    return entry ? (entry.value as T) : published;
  }

  write<T, O extends object>(
    owner: O,
    field: string,
    value: T,
    apply: (value: T, owner: O, draft: LayoutDraft) => void,
  ): void {
    const first = this.writes.get(owner);
    if (!first) {
      this.writes.set(owner, { field, value, apply: apply as ApplyField });
      return;
    }
    if (first.field === field) {
      first.value = value;
      first.apply = apply as ApplyField;
    } else {
      (first.additional ??= new Map()).set(field, { value, apply: apply as ApplyField });
    }
  }

  finish(current: boolean): void {
    if (current && !this.stale) {
      for (const [owner, first] of this.writes) {
        first.apply(first.value, owner, this);
        if (first.additional)
          for (const next of first.additional.values()) next.apply(next.value, owner, this);
      }
      if (this.notifications) for (const notify of this.notifications) notify();
    } else {
      for (const notify of this.discarded) notify();
      for (const node of this.visited) if (!node.debugDisposed) node.markNeedsLayout();
    }
  }
}

/** A geometry field that remains readable by input while a new layout is suspended. */
export class PublishedLayoutValue<T> {
  constructor(
    private published: T,
    private readonly didPublish?: (value: T) => void,
  ) {}
  private static commit<T>(value: T, owner: PublishedLayoutValue<T>, draft: LayoutDraft): void {
    owner.publish(value, draft);
  }
  private publish(value: T, draft?: LayoutDraft): void {
    if (Object.is(this.published, value)) return;
    this.published = value;
    if (this.didPublish && draft) draft.afterPublication(() => this.didPublish!(value));
    else this.didPublish?.(value);
  }
  get value(): T {
    return execution.draft ? execution.draft.read(this, 'value', this.published) : this.published;
  }
  set value(next: T) {
    const draft = execution.draft;
    if (draft) {
      if (!Object.is(next, draft.read(this, 'value', this.published)))
        draft.write(this, 'value', next, PublishedLayoutValue.commit);
    } else this.publish(next);
  }
}
