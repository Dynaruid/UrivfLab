// SPDX-License-Identifier: BSD-3-Clause
// Reviewed Flutter custom_layout.dart and shifted_box.dart; exact selections and TS differences are in upstream coverage.
import type { TaffySession } from '../../hosting/taffy.ts';
import { captureLayout, inLayout } from './layout-context.ts';
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';
import { invariant } from '../../foundation/errors.ts';
import { Key, ValueKey, KeyMap, sameKey } from '../../foundation/key.ts';
import type { Listenable } from '../../foundation/notifier.ts';
import type { Size, Offset } from '../../ui/geometry.ts';
import { BoxConstraints, taffyBounds } from './constraints.ts';
import { RenderBox, ContainerBoxParentData } from './object.ts';
import { registerTaffyLayout } from './taffy-tree.ts';
import type { DelegatePolicy } from '../../hosting/taffy.generated.ts';
import type { RenderObject, PipelineOwner, TextBaseline } from './object.ts';
export type LayoutIdentifier = object | string | number | boolean | bigint | symbol;
/** Ordinary objects use identity; Urivf Key values opt into explicit value equality/hash. */
export function layoutIdKey(id: LayoutIdentifier): Key {
  invariant(
    id !== null && id !== undefined && !(typeof id === 'number' && Number.isNaN(id)),
    'invalid-layout-id',
    'Layout IDs must be non-null and reflexive',
  );
  return new ValueKey(
    id,
    Object,
    (a, b) => (a instanceof Key && b instanceof Key ? sameKey(a, b) : a === b),
    (value) => (value instanceof Key ? value.hashCode : value),
  );
}
function failures(errors: unknown[], message: string): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, message);
}
function attempt(errors: unknown[], callback: () => void): void {
  try {
    callback();
  } catch (error) {
    errors.push(error);
  }
}
function position(value: Offset): Offset {
  invariant(
    value && Number.isFinite(value.x) && Number.isFinite(value.y),
    'invalid-layout-position',
    'Custom layout positions must be finite',
  );
  return Object.freeze({ x: value.x, y: value.y });
}
/** How the engine lays a framework-owned delegate out without calling it. */
export interface TaffyDelegateRule {
  /** The delegate's rule. Its size axes default to the incoming maximum. */
  readonly policy: Partial<DelegatePolicy>;
  /** A multi-child delegate: the layout IDs of its children, in the rule's order. */
  readonly children?: readonly LayoutIdentifier[];
  /** Runs after the engine has placed the children. */
  placed?(child: (id: LayoutIdentifier) => RenderBox<RenderObject> | undefined): void;
}
type HasChild = (id: LayoutIdentifier) => boolean;
const delegateRules = new WeakMap<
  object,
  (delegate: never, has: HasChild) => TaffyDelegateRule | undefined
>();
/** @internal Framework delegates only. The rule must equal the delegate's own
 * getSize, child constraints and positions; a subclass keeps calling its methods.
 * `has` tells which layout IDs the box currently holds. */
export function registerTaffyDelegate<D extends object>(
  prototype: D,
  rule: (delegate: D, has: HasChild) => TaffyDelegateRule | undefined,
): void {
  delegateRules.set(prototype, rule);
}
function delegateRule(delegate: object, has: HasChild): TaffyDelegateRule | undefined {
  return delegateRules.get(Object.getPrototypeOf(delegate))?.(delegate as never, has);
}
const onlyChild: HasChild = () => true;
function delegatePolicy(rule: TaffyDelegateRule): DelegatePolicy {
  return {
    width: null,
    height: null,
    toolbar: null,
    tile: null,
    title: null,
    scaffold: null,
    ...rule.policy,
  };
}
export interface LayoutDelegateOptions {
  readonly relayout?: Listenable | null;
  readonly typeToken?: object | symbol;
}
abstract class SizeLayoutDelegate {
  readonly relayout: Listenable | null;
  readonly typeToken: object | symbol;
  constructor(options: LayoutDelegateOptions = {}) {
    this.relayout = options.relayout ?? null;
    this.typeToken = options.typeToken ?? this.constructor;
    invariant(
      !this.relayout ||
        (typeof this.relayout.addListener === 'function' &&
          typeof this.relayout.removeListener === 'function'),
      'invalid-layout-relayout',
      'relayout must implement Listenable',
    );
  }
  protected get layoutEngine(): TaffySession {
    const session = scopes.get(this)?.at(-1)?.session;
    invariant(
      session && !session.closed,
      'missing-taffy-session',
      'Layout delegate requires an open view session',
    );
    return session;
  }
  getSize(constraints: BoxConstraints): LayoutResult<Size> {
    return constraints.biggest;
  }
  abstract shouldRelayout(oldDelegate: SizeLayoutDelegate): boolean;
}
export abstract class SingleChildLayoutDelegate extends SizeLayoutDelegate {
  getConstraintsForChild(constraints: BoxConstraints): LayoutResult<BoxConstraints> {
    return constraints;
  }
  getPositionForChild(_size: Size, _childSize: Size): LayoutResult<Offset> {
    return { x: 0, y: 0 };
  }
  abstract override shouldRelayout(oldDelegate: SingleChildLayoutDelegate): boolean;
}
interface LayoutScope {
  readonly phase: 'size' | 'layout';
  readonly session?: TaffySession | undefined;
  readonly context?: ReturnType<typeof captureLayout>;
  readonly children?: KeyMap<RenderBox<RenderObject>>;
  readonly pending?: Set<RenderBox<RenderObject>>;
}
const scopes = new WeakMap<SizeLayoutDelegate, LayoutScope[]>();
function withScope<T>(delegate: SizeLayoutDelegate, scope: LayoutScope, callback: () => T): T {
  const stack = scopes.get(delegate) ?? [];
  scopes.set(delegate, stack);
  stack.push({ ...scope, context: captureLayout() });
  const entry = stack.at(-1)!;
  const pop = () => {
    const index = stack.lastIndexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    if (!stack.length) scopes.delete(delegate);
  };
  try {
    const result = callback();
    if (result instanceof Promise) return result.finally(pop) as T;
    pop();
    return result;
  } catch (error) {
    pop();
    throw error;
  }
}
// The same delegate instance may serve two views. Its helpers use its active
// scope, so an unrelated invocation waits while an async callback owns it.
const delegateLayouts = new WeakMap<
  SizeLayoutDelegate,
  { owner: RenderObject; done: Promise<void> }
>();
function invokeDelegate<T>(
  owner: RenderObject,
  delegate: SizeLayoutDelegate,
  scope: LayoutScope,
  callback: () => LayoutResult<T>,
): LayoutResult<T> {
  const running = delegateLayouts.get(delegate);
  if (running) {
    let ancestor: RenderObject | undefined = owner;
    while (ancestor && ancestor !== running.owner) ancestor = ancestor.parent;
    if (!ancestor) {
      const context = captureLayout();
      return running.done.then(() =>
        inLayout(context, () => invokeDelegate(owner, delegate, scope, callback), undefined),
      );
    }
  }
  const result = withScope(delegate, scope, callback);
  if (result instanceof Promise && !running) {
    const slot = {
      owner,
      done: result.then(
        () => {},
        () => {},
      ),
    };
    delegateLayouts.set(delegate, slot);
    // Clear before independent callers queued on done resume.
    void slot.done.then(() => {
      if (delegateLayouts.get(delegate) === slot) delegateLayouts.delete(delegate);
    });
  }
  return result;
}
export abstract class MultiChildLayoutDelegate extends SizeLayoutDelegate {
  private scope(): LayoutScope {
    const scope = scopes.get(this)?.at(-1);
    invariant(
      scope?.phase === 'layout',
      'inactive-custom-layout',
      'Child helpers are available only during this delegate performLayout, never getSize',
    );
    return scope;
  }
  hasChild(id: LayoutIdentifier): boolean {
    return this.scope().children!.has(layoutIdKey(id));
  }
  layoutChild(id: LayoutIdentifier, constraints: BoxConstraints): LayoutResult<Size> {
    const scope = this.scope();
    return inLayout(
      scope.context!,
      () =>
        layoutSteps(this, function* () {
          const child = scope.children!.get(layoutIdKey(id));
          invariant(child, 'missing-layout-child', 'Custom layout requested a non-existent child');
          invariant(
            constraints instanceof BoxConstraints,
            'invalid-custom-constraints',
            'layoutChild requires BoxConstraints',
          );
          constraints.debugAssertIsValid({ isAppliedConstraint: true });
          invariant(
            scope.pending!.delete(child),
            'duplicate-child-layout',
            'Each custom layout child must be laid out exactly once',
          );
          yield* readLayout(child.layout(constraints, { parentUsesSize: true }));
          return child.size;
        }),
      undefined,
    );
  }
  positionChild(id: LayoutIdentifier, offset: Offset): void {
    const scope = this.scope();
    const child = scope.children!.get(layoutIdKey(id));
    invariant(child, 'missing-layout-child', 'Custom layout positioned a non-existent child');
    inLayout(
      scope.context!,
      () => {
        child.layoutOffset = position(offset);
      },
      undefined,
    );
  }
  abstract performLayout(size: Size): LayoutResult<void>;
  abstract override shouldRelayout(oldDelegate: MultiChildLayoutDelegate): boolean;
  toString(): string {
    return this.constructor.name;
  }
}
export class MultiChildLayoutParentData extends ContainerBoxParentData<RenderBox<RenderObject>> {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'MultiChildLayoutParentData';
  id: LayoutIdentifier | undefined;
  override toString(): string {
    return `${super.toString()}; id=${String(this.id)}`;
  }
}
interface Subscription {
  readonly source: Listenable;
  readonly callback: () => void;
  active: boolean;
  pending: boolean;
  notified: boolean;
}
abstract class RenderDelegateBox<D extends SizeLayoutDelegate> extends RenderBox {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderDelegateBox';
  private current: D;
  private subscription: Subscription | undefined;
  private changingDelegate = false;
  constructor(
    delegate: D,
    private readonly family: abstract new (...args: never[]) => D,
  ) {
    super();
    invariant(
      delegate instanceof family,
      'invalid-layout-delegate',
      'Wrong custom layout delegate family',
    );
    this.current = delegate;
  }
  get delegate(): D {
    return this.current;
  }
  set delegate(value: D) {
    this.assertCanMutateLayoutProperty();
    invariant(
      !this.changingDelegate && value instanceof this.family,
      'invalid-layout-delegate',
      'Wrong or reentrant delegate update',
    );
    if (value === this.current) return;
    this.changingDelegate = true;
    const errors: unknown[] = [];
    try {
      const old = this.current,
        relayout = value.typeToken !== old.typeToken || value.shouldRelayout(old),
        next = this.attached ? this.subscribe(value.relayout) : undefined,
        previous = this.subscription;
      this.current = value;
      this.subscription = next;
      if (next) {
        next.pending = false;
        next.active = true;
      }
      this.retire(previous, errors);
      if (relayout || next?.notified) attempt(errors, () => this.markNeedsLayout());
    } finally {
      this.changingDelegate = false;
    }
    failures(errors, 'Custom layout delegate replacement failed');
  }
  private subscribe(source: Listenable | null): Subscription | undefined {
    if (!source) return;
    const entry: Subscription = {
      source,
      callback: () => {
        if (entry.active && this.attached && !this.debugDisposed) this.markNeedsLayout();
        else if (entry.pending) entry.notified = true;
      },
      active: false,
      pending: true,
      notified: false,
    };
    try {
      source.addListener(entry.callback);
      return entry;
    } catch (error) {
      entry.pending = false;
      const errors = [error];
      attempt(errors, () => source.removeListener(entry.callback));
      failures(errors, 'Custom layout listener registration failed');
      return;
    }
  }
  private retire(entry: Subscription | undefined, errors: unknown[]): void {
    if (!entry) return;
    entry.active = false;
    entry.pending = false;
    attempt(errors, () => entry.source.removeListener(entry.callback));
  }
  override attach(owner: PipelineOwner): void {
    invariant(!this.changingDelegate, 'reentrant-layout-delegate', 'Delegate binding is active');
    const attached = this.attached;
    super.attach(owner);
    if (attached) return;
    this.changingDelegate = true;
    try {
      const entry = this.subscribe(this.current.relayout);
      this.subscription = entry;
      if (entry) {
        entry.pending = false;
        entry.active = true;
        if (entry.notified) this.markNeedsLayout();
      }
    } catch (error) {
      const errors = [error];
      this.retire(this.subscription, errors);
      this.subscription = undefined;
      if (!this.parent) attempt(errors, () => super.detach());
      failures(errors, 'Custom layout attach failed');
    } finally {
      this.changingDelegate = false;
    }
  }
  override detach(): void {
    invariant(!this.changingDelegate, 'reentrant-layout-delegate', 'Delegate binding is active');
    this.changingDelegate = true;
    const errors: unknown[] = [];
    try {
      attempt(errors, () => super.detach());
      if (!this.attached) {
        const previous = this.subscription;
        this.subscription = undefined;
        this.retire(previous, errors);
      }
    } finally {
      this.changingDelegate = false;
    }
    failures(errors, 'Custom layout detach failed');
  }
  override dispose(): void {
    const errors: unknown[] = [];
    attempt(errors, () => super.dispose());
    if (this.debugDisposed) {
      const previous = this.subscription;
      this.subscription = undefined;
      this.retire(previous, errors);
    }
    failures(errors, 'Custom layout teardown failed');
  }
  protected callDelegate<T>(
    phase: LayoutScope['phase'],
    callback: (delegate: D) => LayoutResult<T>,
  ): LayoutResult<T> {
    const delegate = this.current;
    return invokeDelegate(this, delegate, { phase, session: this.layoutSession }, () =>
      callback(delegate),
    );
  }
  protected override computeDryLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return this.callDelegate('size', (delegate) =>
      afterLayout(delegate.getSize(constraints), (size) => {
        invariant(
          size &&
            typeof size.width === 'number' &&
            !Number.isNaN(size.width) &&
            typeof size.height === 'number' &&
            !Number.isNaN(size.height),
          'invalid-custom-size',
          'Custom layout size must contain numeric dimensions without NaN',
        );
        if (constraints.constructor !== BoxConstraints) return constraints.constrain(size);
        return this.requiredLayoutSession.delegateSize({
          bounds: taffyBounds(constraints),
          natural: size,
        });
      }),
    );
  }
  private intrinsicDimension(dimension: 'width' | 'height', input: number): LayoutResult<number> {
    const constraints =
      dimension === 'width'
        ? BoxConstraints.tightForFinite(Infinity, input)
        : BoxConstraints.tightForFinite(input, Infinity);
    return afterLayout(this.computeDryLayout(constraints), (size) =>
      Number.isFinite(size[dimension]) ? size[dimension] : 0,
    );
  }
  protected override computeMinIntrinsicWidth(height: number): LayoutResult<number> {
    return this.intrinsicDimension('width', height);
  }
  protected override computeMaxIntrinsicWidth(height: number): LayoutResult<number> {
    return this.intrinsicDimension('width', height);
  }
  protected override computeMinIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicDimension('height', width);
  }
  protected override computeMaxIntrinsicHeight(width: number): LayoutResult<number> {
    return this.intrinsicDimension('height', width);
  }
}
export class RenderCustomSingleChildLayoutBox extends RenderDelegateBox<SingleChildLayoutDelegate> {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderCustomSingleChildLayoutBox';
  static {
    registerTaffyLayout(this.prototype, {
      describe: (node) => ({ delegate: delegatePolicy(delegateRule(node.delegate, onlyChild)!) }),
      supports: (node) => node.children.length === 1 && !!delegateRule(node.delegate, onlyChild),
    });
  }
  constructor(delegate: SingleChildLayoutDelegate, child?: RenderBox<RenderObject>) {
    super(delegate, SingleChildLayoutDelegate);
    if (child) this.insert(child);
  }
  protected override get childCountLimit(): number {
    return 1;
  }
  get child(): RenderBox<RenderObject> | undefined {
    return this.children[0];
  }
  set child(value: RenderBox<RenderObject> | undefined) {
    this.setChildren(value ? [value] : []);
  }
  private childConstraints(constraints: BoxConstraints): LayoutResult<BoxConstraints> {
    return this.callDelegate('layout', (delegate) =>
      afterLayout(delegate.getConstraintsForChild(constraints), (child) => {
        invariant(
          child instanceof BoxConstraints,
          'invalid-custom-constraints',
          'Single child delegate must return BoxConstraints',
        );
        child.debugAssertIsValid({ isAppliedConstraint: true });
        return child;
      }),
    );
  }
  private childOffset(size: Size, child: Size): LayoutResult<Offset> {
    return this.callDelegate('layout', (delegate) =>
      afterLayout(delegate.getPositionForChild(size, child), position),
    );
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const size = yield* readLayout(this.getDryLayout(constraints));
      this.size = size;
      const child = this.child;
      if (child) {
        const inner = yield* readLayout(this.childConstraints(constraints));
        yield* readLayout(child.layout(inner, { parentUsesSize: !inner.isTight }));
        child.layoutOffset = yield* readLayout(
          this.childOffset(size, inner.isTight ? inner.smallest : child.size),
        );
      }
      return size;
    });
  }
  protected override computeDryBaseline(
    constraints: BoxConstraints,
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const child = this.child;
      if (!child) return null;
      const inner = yield* readLayout(this.childConstraints(constraints)),
        value = yield* readLayout(child.getDryBaseline(inner, baseline));
      if (value === null) return null;
      const size = yield* readLayout(this.getDryLayout(constraints));
      const childSize = inner.isTight
        ? inner.smallest
        : yield* readLayout(child.getDryLayout(inner));
      const position = yield* readLayout(this.childOffset(size, childSize));
      return this.requiredLayoutSession.positionedBaseline([
        { baseline: value, offset: position.y },
      ]);
    });
  }
  protected override computeDistanceToActualBaseline(
    baseline: TextBaseline,
  ): LayoutResult<number | null> {
    return layoutSteps(this, function* () {
      const child = this.child,
        value = (yield* readLayout(child?.getDistanceToActualBaseline(baseline))) ?? null;
      return child && value !== null
        ? this.requiredLayoutSession.positionedBaseline([
            { baseline: value, offset: child.layoutOffset.y },
          ])
        : null;
    });
  }
}
export class RenderCustomMultiChildLayoutBox extends RenderDelegateBox<MultiChildLayoutDelegate> {
  /** @internal Frame diagnostics name; constructor names are minified. */
  static readonly taffyBoundaryLabel: string = 'RenderCustomMultiChildLayoutBox';
  static {
    const child = (node: RenderCustomMultiChildLayoutBox, id: LayoutIdentifier) =>
      node.children.find((child) => (child.parentData as MultiChildLayoutParentData).id === id);
    const rule = (node: RenderCustomMultiChildLayoutBox) =>
      delegateRule(node.delegate, (id) => !!child(node, id));
    registerTaffyLayout(this.prototype, {
      describe: (node) => ({ delegate: delegatePolicy(rule(node)!) }),
      // Every child is one the rule names, and the rule names no other.
      supports(node) {
        const ids = rule(node)?.children;
        return (
          !!ids &&
          ids.length === node.children.length &&
          new Set(ids).size === ids.length &&
          node.children.every((child) => {
            const data = child.parentData;
            return data instanceof MultiChildLayoutParentData && ids.includes(data.id!);
          })
        );
      },
      children: (node) => rule(node)!.children!.map((id) => child(node, id)!),
      placed: (node) => rule(node)?.placed?.((id) => child(node, id)),
    });
  }
  constructor(
    delegate: MultiChildLayoutDelegate,
    children: readonly RenderBox<RenderObject>[] = [],
  ) {
    super(delegate, MultiChildLayoutDelegate);
    this.setChildren(children);
  }
  override setupParentData(child: RenderObject): void {
    invariant(
      child instanceof RenderBox,
      'invalid-custom-child',
      'Custom multi layout requires boxes',
    );
    if (!(child.parentData instanceof MultiChildLayoutParentData))
      child.parentData = new MultiChildLayoutParentData();
  }
  protected override performLayout(constraints: BoxConstraints): LayoutResult<Size> {
    return layoutSteps(this, function* () {
      const size = yield* readLayout(this.getDryLayout(constraints));
      this.size = size;
      const children = new KeyMap<RenderBox<RenderObject>>(),
        pending = new Set<RenderBox<RenderObject>>();
      for (const child of this.children) {
        const data = child.parentData;
        invariant(
          data instanceof MultiChildLayoutParentData && data.id !== undefined,
          'missing-layout-id',
          'Every custom multi layout child requires LayoutId',
        );
        const key = layoutIdKey(data.id);
        invariant(
          !children.has(key),
          'duplicate-layout-id',
          'Custom multi child IDs must be unique',
        );
        children.set(key, child);
        pending.add(child);
      }
      const delegate = this.delegate;
      yield* readLayout(
        invokeDelegate(
          this,
          delegate,
          { phase: 'layout', children, pending, session: this.layoutSession },
          () => delegate.performLayout(size),
        ),
      );
      invariant(
        pending.size === 0,
        'unlaid-custom-children',
        'Each custom layout child must be laid out exactly once',
      );
      return size;
    });
  }
}
