// SPDX-License-Identifier: BSD-3-Clause
import { hasProjectionBounds } from '../../hosting/taffy-pipeline.ts';
import { execution } from './layout-context.ts';
import {
  isEngineLayoutSession,
  publishLayoutBatch,
  supportsPreparedScrollList,
  type TaffySession,
} from '../../hosting/taffy.ts';
import type {
  AlignPolicy,
  Bounds,
  DelegatePolicy,
  BoxGeometry,
  GeometryChange,
  BoxNode,
  WrapPolicy,
  Padding,
  TreeQuery,
  TreeResult,
  TreeForecast,
  RootForecast,
  ExternalRevision,
  PreparedBoxTree,
  PreparedReceipt,
  PaddedListRequest,
  PaddedListResult,
  ScrollListReceipt,
  ScrollFrameResult,
  ReadyBox,
  NodeMeasurement,
  NodeDemand,
  RulePolicy,
  SingleBox,
  SinglePlacement,
  TextPolicy,
} from '../../hosting/taffy.generated.ts';
import type { RenderBox, RenderObject } from './object.ts';
import { taffyBoundaryLabel } from './boundary-label.ts';
import type { Size } from '../../ui/geometry.ts';
import { BoxConstraints, boxConstraintsFromTaffy, taffyBounds as bounds } from './constraints.ts';
import { afterLayout, layoutSteps, readLayout, type LayoutResult } from './layout-result.ts';

type Box = RenderBox<RenderObject>;
type Policy = {
  minimum?: Size;
  flex?: NonNullable<BoxNode['flex']>;
  stack?: NonNullable<BoxNode['stack']>;
  align?: AlignPolicy;
  wrap?: WrapPolicy;
  padding?: Padding;
  constrained?: Bounds;
  rule?: RulePolicy;
  delegate?: DelegatePolicy;
};
/** One fixed sizing rule of a single-child box. Name exactly one rule. */
export function taffyRule(rule: Partial<RulePolicy>): RulePolicy {
  return { limit: null, aspect: null, offstage: false, ...rule };
}
type LinearShape = { policy: string; id: number; box: Box; boxes: Box[] };
type RowMeasurement = { index: number; bounds: Bounds; size: Size };
type SiblingMeasurements = {
  outer: Bounds;
  nodes: BoxNode[];
  waves: RowMeasurement[][];
  geometry: BoxGeometry[] | undefined;
};
/** Only ordinary childless paragraphs may be premeasured for a new sibling. */
export const paragraphMeasurementPrototypes = new WeakSet<object>();
/** A paragraph leaf that shares its measured width rows with the engine. The
 * leaf stays a measurement boundary: an uncovered width is still measured here. */
export interface TaffyTextLeaf<T extends Box = Box> {
  /** Measurements for the node's current input, or undefined when it has none to share. */
  model(node: T): TextPolicy | undefined;
  /** Changes whenever `model` would return different measurements. */
  version(node: T): number;
  /** The engine's size differed from the frontend layout. Measure this node here from now on. */
  disable(node: T): void;
}
const textLeaves = new WeakMap<object, TaffyTextLeaf>();
export function registerTaffyTextLeaf<T extends Box>(prototype: T, leaf: TaffyTextLeaf<T>): void {
  textLeaves.set(prototype, leaf as unknown as TaffyTextLeaf);
}
function textLeaf(box: Box): TaffyTextLeaf | undefined {
  const leaf = textLeaves.get(Object.getPrototypeOf(box));
  return leaf && !box.children.length && !layoutHooks.some((key) => Object.hasOwn(box, key))
    ? leaf
    : undefined;
}
/** A childless-looking box whose size is `fixed` enforced by its constraints,
 * whatever it draws. The engine sizes it without a callback; its own layout
 * runs here once the placement is known. */
const fixedLeaves = new WeakMap<object, (node: Box) => Bounds>();
const unmodeledLeaves = new WeakSet<Box>();
export function registerTaffyFixedLeaf<T extends Box>(
  prototype: T,
  fixed: (node: T) => Bounds,
): void {
  fixedLeaves.set(prototype, fixed as (node: Box) => Bounds);
}
function fixedLeaf(box: Box): ((node: Box) => Bounds) | undefined {
  const leaf = fixedLeaves.get(Object.getPrototypeOf(box));
  return leaf &&
    (frameworkRules || pocRules === 'leaf') &&
    !unmodeledLeaves.has(box) &&
    !layoutHooks.some((key) => Object.hasOwn(box, key))
    ? leaf
    : undefined;
}
const textStats = { answered: 0, mismatches: 0 };
/** Totals for this realm: engine answers taken from paragraph rows, and rejected answers. */
export function taffyTextLeafStats(): Readonly<typeof textStats> {
  return { ...textStats };
}
const coordinate = (n: number) => (Object.is(n, -0) ? '-0' : String(n));
type Entry = {
  shape?: LinearShape | null | undefined;
  id: number;
  revision: number;
  children?: readonly RenderObject[];
  spec?: BoxNode;
  adapter?: Adapter | undefined;
  geometry?: BoxGeometry;
  alternate?: BoxGeometry | undefined;
  mixed?: boolean;
  needsPublication?: boolean;
  textVersion?: number | undefined;
};
type TreeMember = {
  box: Box;
  entry: Entry;
  spec: BoxNode;
  adapter: Adapter | undefined;
  revision: number;
  textVersion: number | undefined;
};
type Adapter = {
  describe(node: Box, dry: boolean): Policy;
  supports?(node: Box): boolean;
  overflow?(node: Box, value: boolean, extent: number): void;
  wetOnly?: boolean;
  beforeSize?(node: Box, size: Size): void;
  /** A class the framework owns that was a measurement boundary before. */
  framework?: boolean;
  /** The children the policy lays out, in its order. All children by default. */
  children?(node: Box): readonly RenderObject[];
  /** The box or one of its children received a placement. */
  placed?(node: Box): void;
};

const adapters = new WeakMap<object, Adapter>();
/** Register concrete built-ins only. A subclass can implement just one hook. */
export function registerTaffyBox<T extends Box>(
  prototype: T,
  describe: (node: T, dry: boolean) => Policy,
  overflow?: (node: T, value: boolean, extent: number) => void,
  supports?: (node: T) => boolean,
  wetOnly = false,
  beforeSize?: (node: T, size: Size) => void,
): void {
  adapters.set(prototype, {
    wetOnly,
    ...(beforeSize ? { beforeSize: beforeSize as NonNullable<Adapter['beforeSize']> } : {}),
    ...(supports ? { supports: supports as NonNullable<Adapter['supports']> } : {}),
    describe: describe as Adapter['describe'],
    ...(overflow ? { overflow: overflow as NonNullable<Adapter['overflow']> } : {}),
  });
}

/** A subclass keeps its base class's rule and changes which children it lays out,
 * or learns of a placement. Its own layout hooks no longer make it a boundary. */
export function extendTaffyBox<T extends Box>(
  prototype: T,
  base: object,
  hooks: {
    children?: (node: T) => readonly RenderObject[];
    placed?: (node: T) => void;
  },
): void {
  const adapter = adapters.get(base);
  if (!adapter) throw new Error('The base box has no Taffy policy');
  adapters.set(prototype, { ...adapter, ...(hooks as Partial<Adapter>), framework: true });
}
// POC: the stage 4 measurement turns the items of one build on one by one.
const pocRules = (globalThis as { __URIVF_TAFFY_RULES__?: string }).__URIVF_TAFFY_RULES__;
let frameworkRules = pocRules !== 'none' && pocRules !== 'leaf';
/** @internal Rule tests lay a framework-owned class out both by its engine
 * rule and as the measurement boundary it was, and compare the two. */
export function _setTaffyFrameworkRules(enabled: boolean): void {
  frameworkRules = enabled;
}
/** A box whose policy, children and support all follow its current state. */
export function registerTaffyLayout<T extends Box>(
  prototype: T,
  adapter: {
    describe(node: T, dry: boolean): Policy;
    supports?(node: T): boolean;
    children?(node: T): readonly RenderObject[];
    placed?(node: T): void;
  },
): void {
  adapters.set(prototype, { ...(adapter as unknown as Adapter), framework: true });
}

const layoutHooks = [
  'layout',
  'runLayout',
  'performLayout',
  'performLayoutInScope',
  'performResize',
  'alignChild',
  'stackLayoutChildren',
  'resolvedAlignment',
  'computeDryLayout',
  'computeDryBaseline',
  'computeDistanceToActualBaseline',
  'getDryLayout',
  'getDryBaseline',
  'size',
  'constraints',
  'sizedByParent',
  'children',
  'computeMinIntrinsicWidth',
  'computeMaxIntrinsicWidth',
  'computeMinIntrinsicHeight',
  'computeMaxIntrinsicHeight',
  'getMinIntrinsicWidth',
  'getMaxIntrinsicWidth',
  'getMinIntrinsicHeight',
  'getMaxIntrinsicHeight',
];
function boxAdapter(box: Box): Adapter | undefined {
  if (layoutHooks.some((key) => Object.hasOwn(box, key))) return;
  const concrete = Object.getPrototypeOf(box);
  for (
    let prototype = concrete;
    prototype && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    const adapter = adapters.get(prototype);
    if (adapter)
      return (adapter.framework && !frameworkRules) || (adapter.supports && !adapter.supports(box))
        ? undefined
        : adapter;
    if (
      layoutHooks.some((key) => Object.hasOwn(prototype, key)) ||
      Object.hasOwn(prototype, 'child')
    )
      return;
  }
  return;
}
const mirrors = new WeakMap<TaffySession, Mirror>();
const handles = new WeakMap<Box, Mirror>();
export function markTaffyChange(box: Box): void {
  handles.get(box)?.invalidate(box);
}
export function forgetTaffyBox(box: Box): void {
  handles.get(box)?.remove(box);
}

export function managedBoxLayout(
  root: Box,
  constraints: BoxConstraints,
  dry: boolean,
  session: TaffySession,
): LayoutResult<Size> | undefined {
  const result = treeFor(session).run(root, constraints, dry ? 'Dry' : 'Layout', 0, session);
  return result === undefined ? undefined : afterLayout(result, (value) => value.size);
}

/** Await all verified placements before the draft can become visible to input or paint. */
export function flushTaffyTrees(session: TaffySession | undefined): LayoutResult<void> {
  return session && mirrors.get(session)?.flush(session);
}

export function submitScrollFrame(
  session: TaffySession,
  send: (items: PreparedBoxTree[]) => LayoutResult<ScrollFrameResult>,
) {
  return treeFor(session).scrollFrame(send);
}

/** Fold the verified Box roots into a list finish only when both are pending. */
export function submitScrollList(
  session: TaffySession,
  request: PaddedListRequest,
): LayoutResult<PaddedListResult> {
  const mirror = mirrors.get(session);
  if (!mirror?.hasPrepared || !supportsPreparedScrollList(session))
    return session.paddedListFinish(request);
  return afterLayout(
    mirror.scrollFrame((prepared) =>
      prepared.length
        ? session.finishPreparedScrollList({ prepared, request })
        : afterLayout(session.paddedListFinish(request), (placement) => ({
            placement,
            forecasts: [],
          })),
    ),
    (reply) => reply.placement,
  );
}

function treeFor(session: TaffySession): Mirror {
  let mirror = mirrors.get(session);
  if (!mirror) mirrors.set(session, (mirror = new Mirror()));
  return mirror;
}

export function managedBoxQuery(
  root: Box,
  constraints: BoxConstraints,
  kind: 'Baseline' | 'DryBaseline',
  argument: number,
  session: TaffySession,
): LayoutResult<number | null> | undefined;
export function managedBoxQuery(
  root: Box,
  constraints: BoxConstraints,
  kind: 'MinWidth' | 'MaxWidth' | 'MinHeight' | 'MaxHeight',
  argument: number,
  session: TaffySession,
): LayoutResult<number> | undefined;
export function managedBoxQuery(
  root: Box,
  constraints: BoxConstraints,
  kind: TreeQuery,
  argument: number,
  session: TaffySession,
): LayoutResult<number | null> | undefined {
  const result = treeFor(session).run(root, constraints, kind, argument, session);
  return result === undefined ? undefined : afterLayout(result, (value) => value.scalar);
}

export { bounds as taffyBounds };

function equalPolicy(a: object | null, b: object | null): boolean {
  if (!a || !b) return a === b;
  if (a === b) return true;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => {
      const x = Reflect.get(a, key),
        y = Reflect.get(b, key);
      return (
        Object.is(x, y) || (typeof x === 'object' && typeof y === 'object' && equalPolicy(x, y))
      );
    })
  );
}
function sameLayoutPolicies(a: BoxNode, b: BoxNode, text = true): boolean {
  return (
    (!text || equalPolicy(a.text, b.text)) &&
    equalPolicy(a.fixed, b.fixed) &&
    equalPolicy(a.delegate, b.delegate) &&
    equalPolicy(a.minimum, b.minimum) &&
    equalPolicy(a.flex, b.flex) &&
    equalPolicy(a.stack, b.stack) &&
    equalPolicy(a.align, b.align) &&
    equalPolicy(a.wrap, b.wrap) &&
    equalPolicy(a.padding, b.padding) &&
    equalPolicy(a.constrained, b.constrained) &&
    equalPolicy(a.rule, b.rule)
  );
}
function equalSpec(a: BoxNode | undefined, b: BoxNode, allowExternalRevision = false): boolean {
  return (
    !!a &&
    (a.external_revision === b.external_revision ||
      (allowExternalRevision && a.external_revision !== null && b.external_revision !== null)) &&
    a.children.length === b.children.length &&
    a.children.every((value, index) => value === b.children[index]) &&
    // A prepared placement carries a leaf's revision and paragraph rows with it.
    sameLayoutPolicies(a, b, !allowExternalRevision)
  );
}

type BoundaryCounts = NonNullable<
  NonNullable<NonNullable<Box['owner']>['_frameDiagnostics']>['boundaries']
>;
function boundaryCounts(counts: BoundaryCounts, name: string) {
  let entry = counts.get(name);
  if (!entry) counts.set(name, (entry = { callbacks: 0, calls: 0, rounds: 0, ms: 0 }));
  return entry;
}
/** Diagnosed frames attribute each measurement callback and its host calls to a class. */
function externalMeasurement(
  child: Box,
  d: NodeDemand,
  session?: TaffySession,
): LayoutResult<NodeMeasurement> {
  const timings = child.owner?._frameDiagnostics;
  const counts = timings?.boundaries;
  if (!counts) return measureExternal(child, d);
  const entry = boundaryCounts(counts, taffyBoundaryLabel(child));
  const host = (
    session as (TaffySession & { measureHost?: () => { finish(): { calls: number } } }) | undefined
  )?.measureHost?.();
  const begin = timings.recorder.now();
  const finish = () => {
    entry.callbacks++;
    entry.calls += host?.finish().calls ?? 0;
    entry.ms += timings.recorder.now() - begin;
  };
  let result: LayoutResult<NodeMeasurement>;
  try {
    result = measureExternal(child, d);
  } catch (error) {
    finish();
    throw error;
  }
  if (!(result instanceof Promise)) {
    finish();
    return result;
  }
  return result.finally(finish);
}
function measureExternal(child: Box, d: NodeDemand): LayoutResult<NodeMeasurement> {
  const b = d.bounds,
    inner = boxConstraintsFromTaffy(b, d.kind === 'Layout');
  const baseline = d.argument === 1 ? 'ideographic' : 'alphabetic';
  switch (d.kind) {
    case 'Layout':
      return afterLayout(child.layout(inner, { parentUsesSize: true }), () => {
        if (textLeaves.has(Object.getPrototypeOf(child))) handles.get(child)?.measured(child);
        return { size: child.size, scalar: null };
      });
    case 'Dry':
      return afterLayout(child.getDryLayout(inner), (size) => ({ size, scalar: null }));
    case 'Baseline':
      // The engine sized a fixed leaf itself, so its content may not be laid out yet.
      return afterLayout(
        fixedLeaves.has(Object.getPrototypeOf(child))
          ? afterLayout(
              child.layout(boxConstraintsFromTaffy(b, true), { parentUsesSize: true }),
              () => child.getDistanceToActualBaseline(baseline),
            )
          : child.getDistanceToActualBaseline(baseline),
        (scalar) => ({ size: null, scalar }),
      );
    case 'DryBaseline':
      return afterLayout(child.getDryBaseline(inner, baseline), (scalar) => ({
        size: null,
        scalar,
      }));
    case 'MinWidth':
      return afterLayout(child.getMinIntrinsicWidth(d.argument), (scalar) => ({
        size: null,
        scalar,
      }));
    case 'MaxWidth':
      return afterLayout(child.getMaxIntrinsicWidth(d.argument), (scalar) => ({
        size: null,
        scalar,
      }));
    case 'MinHeight':
      return afterLayout(child.getMinIntrinsicHeight(d.argument), (scalar) => ({
        size: null,
        scalar,
      }));
    case 'MaxHeight':
      return afterLayout(child.getMaxIntrinsicHeight(d.argument), (scalar) => ({
        size: null,
        scalar,
      }));
  }
}

function mergeGeometry(change: GeometryChange, previous: BoxGeometry | undefined): BoxGeometry {
  if (change.whole) return change.whole;
  if (!previous) throw new Error('Missing previous Taffy geometry for a partial update');
  const result = {
    ...previous,
    bounds: { ...previous.bounds },
    size: { ...previous.size },
    offset: { ...previous.offset },
  };
  for (const { field, value } of change.fields) {
    switch (field) {
      case 'MinWidth':
        result.bounds.min_width = value;
        break;
      case 'MaxWidth':
        result.bounds.max_width = value;
        break;
      case 'MinHeight':
        result.bounds.min_height = value;
        break;
      case 'MaxHeight':
        result.bounds.max_height = value;
        break;
      case 'Width':
        result.size.width = value;
        break;
      case 'Height':
        result.size.height = value;
        break;
      case 'X':
        result.offset.x = value;
        break;
      case 'Y':
        result.offset.y = value;
        break;
      case 'Overflow':
        result.overflow = value !== 0;
        break;
      case 'OverflowExtent':
        result.overflow_extent = value;
        break;
    }
  }
  return result;
}

type BranchPlacement = {
  bounds: Bounds;
  nodes: { spec: BoxNode; geometry: BoxGeometry }[];
};
type ScopedForecast = { forecast: TreeForecast; boxes: Box[]; members: Set<number> };
class Mirror {
  // A sibling at either of the last two widths can use an observed sequence of
  // demands. The cache holds numeric policies and measurements, without boxes.
  private readonly siblingMeasurements = new WeakMap<RenderObject, SiblingMeasurements[]>();

  private siblingMembers(id: number, visited: TreeMember[], hasUnvisitedMember: boolean) {
    const limit = 64;
    let members: { box: Box; spec: BoxNode }[] = visited;
    if (hasUnvisitedMember) {
      const current = new Map(visited.map((member) => [member.spec.id, member]));
      const pending = [id];
      members = [];
      while (pending.length) {
        const child = pending.pop()!;
        const changed = current.get(child);
        const box = changed?.box ?? this.nodes.get(child)?.deref();
        const spec = changed?.spec ?? (box && this.entries.get(box)?.spec);
        if (!box || !spec || members.length + pending.length + spec.children.length >= limit)
          return;
        members.push({ box, spec });
        pending.push(...spec.children);
      }
      members.reverse();
    }
    if (members.length > limit) return;
    let leaves = 0;
    for (const { box, spec } of members) {
      if (spec.external_revision === null) continue;
      if (
        box.children.length ||
        !paragraphMeasurementPrototypes.has(Object.getPrototypeOf(box)) ||
        layoutHooks.some((key) => Object.hasOwn(box, key))
      )
        return;
      leaves++;
    }
    if (leaves) return { members, leaves };
  }
  private readonly forecasts = new Map<number, ScopedForecast>();
  private readonly scopes = new Map<number, { boxes: Box[]; members: Set<number> }>();
  private readonly lastUsedForecast = new Map<number, TreeForecast>();
  private readonly playing = new Set<{ root: number; members: Set<number>; valid: boolean }>();
  private storeForecast(root: number, forecast: TreeForecast): void {
    if (this.forecasts.size >= 32 && !this.forecasts.has(root))
      this.forecasts.delete(this.forecasts.keys().next().value!);
    let scope = this.scopes.get(root);
    if (!scope) {
      const boxes = this.registeredBoxes(root);
      if (!boxes) return;
      scope = { boxes, members: new Set(boxes.map((b) => this.entries.get(b)!.id)) };
      if (this.scopes.size >= 16) this.scopes.delete(this.scopes.keys().next().value!);
      this.scopes.set(root, scope);
    }
    this.forecasts.set(root, { forecast, ...scope });
  }
  private receiveForecasts(results: RootForecast[], current?: number): void {
    for (const { root, forecast } of results)
      if (
        this.nodes.get(root)?.deref() &&
        (current === undefined ||
          (!this.containsRoot(root, current) && !this.containsRoot(current, root)))
      ) {
        if (!forecast) throw Error('Missing acknowledged Taffy projection');
        this.storeForecast(root, forecast);
      }
  }
  private registeredBoxes(root: number): Box[] | undefined {
    const pending = [root],
      boxes: Box[] = [];
    while (pending.length) {
      const box = this.nodes.get(pending.pop()!)?.deref(),
        spec = box && this.entries.get(box)?.spec;
      if (!box || !spec || boxes.length >= 2048 || pending.length + spec.children.length > 2048)
        return;
      boxes.push(box);
      for (const child of spec.children) pending.push(child);
    }
    return boxes;
  }
  // Two recently issued sizes per root, bounded across the view. Only branches
  // whose children's constraints are independent of sibling sizes qualify.
  private readonly branches = new Map<number, BranchPlacement[]>();
  // Opaque leaves may own a separate nested tree. Follow registered edges only.
  private containsRoot(ancestor: number, node: number): boolean {
    if (ancestor === node) return true;
    let box = this.nodes.get(node)?.deref();
    while (box?.parent) {
      const parent = box.parent as Box;
      const entry = this.entries.get(parent);
      if (!entry?.spec?.children.includes(node)) return false;
      if (entry.id === ancestor) return true;
      node = entry.id;
      box = parent;
    }
    return false;
  }
  private rememberBranch(id: number, constraints: Bounds): void {
    const nodes: BranchPlacement['nodes'] = [];
    const pending = [id];
    while (pending.length) {
      const box = this.nodes.get(pending.pop()!)?.deref();
      const entry = box && this.entries.get(box);
      if (
        !entry?.spec ||
        !entry.geometry ||
        nodes.length >= 256 ||
        pending.length + entry.spec.children.length > 256
      )
        return;
      const { spec, geometry } = entry;
      if (
        (spec.flex &&
          (spec.flex.cross === 'Baseline' || spec.flex.items.some((i) => i.flex !== 0))) ||
        spec.stack?.slots.some((s) => s.positioned) ||
        spec.delegate ||
        (spec.external_revision !== null && !box?._usesDefaultBoxLayout)
      )
        return;
      nodes.push({ spec, geometry });
      for (let i = spec.children.length - 1; i >= 0; i--) pending.push(spec.children[i]!);
    }
    const prior = this.branches.get(id) ?? [];
    if (!prior.length && this.branches.size >= 16)
      this.branches.delete(this.branches.keys().next().value!);
    this.branches.set(id, [
      { bounds: constraints, nodes },
      ...prior.filter((v) => !equalPolicy(v.bounds, constraints)).slice(0, 1),
    ]);
  }

  private prepareGeometry(
    session: TaffySession,
    boxes: Box[],
    template: readonly BoxGeometry[],
    root: number,
    outer: Bounds,
    leaves: ReadyBox[],
    revisions: ExternalRevision[],
  ): LayoutResult<TreeResult> {
    return layoutSteps(this, function* () {
      if (this.prepared.length >= 64 || this.overlapsPrepared(root))
        yield* readLayout(this.flush(session));
      const changed: GeometryChange[] = [];
      for (let i = 0; i < template.length; i++) {
        const g = template[i]!,
          entry = this.entries.get(boxes[i]!)!,
          old = entry.geometry;
        const offset = i === 0 ? (old?.offset ?? g.offset) : g.offset;
        if (
          old &&
          Object.is(old.bounds.min_width, g.bounds.min_width) &&
          Object.is(old.bounds.max_width, g.bounds.max_width) &&
          Object.is(old.bounds.min_height, g.bounds.min_height) &&
          Object.is(old.bounds.max_height, g.bounds.max_height) &&
          Object.is(old.size.width, g.size.width) &&
          Object.is(old.size.height, g.size.height) &&
          Object.is(old.offset.x, offset.x) &&
          Object.is(old.offset.y, offset.y) &&
          old.overflow === g.overflow &&
          Object.is(old.overflow_extent, g.overflow_extent)
        ) {
          // publish_prepared resets the alternate for every independently verified member.
          entry.alternate = undefined;
          continue;
        }
        const whole = g.id === entry.id && g.offset === offset ? g : { ...g, id: entry.id, offset };
        changed.push({ id: entry.id, whole, fields: [] });
      }
      const size = template[0]!.size;
      this.prepared.push({
        input: {
          root,
          known_return: 0,
          bounds: outer,
          leaves,
          expected: size,
          fingerprint: null,
          revisions,
        },
        boxes,
      });

      return {
        size,
        changed,
        restored: [],
        forecast: null,
        prepared_forecasts: [],
        handle: 0,
        demands: [],
        visited: 0,
        modeled: 0,
        scalar: null,
      };
    });
  }

  private readonly linearPlacements = new Map<string, readonly BoxGeometry[]>();
  private prepared: {
    input: PreparedBoxTree;
    boxes: Box[];
    previous?: TreeForecast | undefined;
  }[] = [];
  private overlapsPrepared(root: number): boolean {
    return this.prepared.some(
      ({ input }) => this.containsRoot(input.root, root) || this.containsRoot(root, input.root),
    );
  }
  private publishing: Promise<unknown> | undefined;

  flush(session: TaffySession): LayoutResult<void> {
    return afterLayout(
      this.submit<PreparedReceipt>((items) =>
        items.length
          ? afterLayout(publishLayoutBatch(session, items), (receipt) => {
              if (receipt.count !== items.length) throw Error('Incomplete prepared Taffy batch');
              return receipt;
            })
          : { count: 0, forecasts: [] },
      ),
      (receipt) => this.receiveForecasts(receipt.forecasts),
    );
  }

  get hasPrepared() {
    return this.prepared.length > 0;
  }
  scrollFrame<T extends ScrollFrameResult | ScrollListReceipt>(
    send: (items: PreparedBoxTree[]) => LayoutResult<T>,
  ) {
    return afterLayout(this.submit(send), (reply) => {
      this.receiveForecasts(reply.forecasts);
      return reply;
    });
  }

  private submit<T extends TreeResult | PreparedReceipt | ScrollFrameResult | ScrollListReceipt>(
    send: (items: PreparedBoxTree[]) => LayoutResult<T>,
  ): LayoutResult<T> {
    if (this.publishing) return afterLayout(this.publishing, () => this.submit(send));
    if (!this.prepared.length) return send([]);
    const group = this.prepared;
    this.prepared = [];
    const fail = (error: unknown): never => {
      // A lost response could have committed on the host. Re-register the
      // affected nodes with fresh handles on the retry in either case.
      this.linearPlacements.clear();
      this.branches.clear();
      this.forecasts.clear();
      this.lastUsedForecast.clear();
      this.scopes.clear();
      for (const item of group) for (const box of item.boxes) this.remove(box);
      throw error;
    };
    try {
      const result = afterLayout(send(group.map((item) => item.input)), (reply) => {
        const forecasts =
          'prepared_forecasts' in reply ? reply.prepared_forecasts : reply.forecasts;
        for (const response of forecasts) {
          if (response.forecast) continue;
          const saved = group.find((item) => item.input.root === response.root)?.previous;
          if (!saved || !response.ticket || saved.ticket !== response.ticket)
            throw Error('Unrecognized Taffy projection ticket');
          response.forecast = saved;
        }
        return reply;
      });
      if (!(result instanceof Promise)) return result;
      const done = result.catch(fail).finally(() => {
        this.publishing = undefined;
      });
      this.publishing = done;
      return done;
    } catch (error) {
      return fail(error);
    }
  }

  private readonly measuredLeaves = new Set<Box>();
  /** A paragraph was laid out and may have a new width row to share. */
  measured(box: Box): void {
    this.measuredLeaves.add(box);
  }
  /** The engine sized this paragraph from its rows. Lay it out here at the same
   * constraints, as painting requires, and compare the two results. */
  private settleTextLeaf(box: Box, geometry: BoxGeometry): boolean {
    const leaf = textLeaf(box);
    if (!leaf) return false;
    let matches = false;
    try {
      const constraints = boxConstraintsFromTaffy(geometry.bounds, true);
      let size: { readonly width: number; readonly height: number } | undefined;
      if (box._canReuseSliverLayout(constraints, true)) size = box.size;
      else {
        const measured = measureExternal(box, {
          id: geometry.id,
          bounds: geometry.bounds,
          kind: 'Layout',
          argument: 0,
        });
        if (measured instanceof Promise) measured.catch(() => {});
        else size = measured.size!;
      }
      matches =
        !!size &&
        Object.is(size.width, geometry.size.width) &&
        Object.is(size.height, geometry.size.height);
    } finally {
      this.measuredLeaves.add(box);
      if (matches) textStats.answered++;
      else {
        // The engine has committed its size. Keep this frame consistent with it
        // and measure the paragraph through the ordinary callback from the next frame.
        textStats.mismatches++;
        leaf.disable(box);
        setTimeout(() => {
          try {
            if (box.attached) box.markNeedsLayout();
          } catch {
            /* A disposed or replaced box has nothing left to lay out. */
          }
        }, 0);
      }
    }
    return matches;
  }
  /** The engine sized this leaf from its fixed constraints. Lay its content out
   * here at the same constraints, as painting requires. */
  private settleFixedLeaf(box: Box, geometry: BoxGeometry): void {
    let size: { readonly width: number; readonly height: number } | undefined;
    try {
      if (box._canReuseSliverLayout(boxConstraintsFromTaffy(geometry.bounds, true), true))
        size = box.size;
      else {
        const measured = measureExternal(box, {
          id: geometry.id,
          bounds: geometry.bounds,
          kind: 'Layout',
          argument: 0,
        });
        if (measured instanceof Promise) measured.catch(() => {});
        else size = measured.size!;
      }
    } finally {
      if (
        !size ||
        !Object.is(size.width, geometry.size.width) ||
        !Object.is(size.height, geometry.size.height)
      ) {
        // Keep this frame consistent with the committed size and measure the
        // box through the ordinary callback from the next frame.
        unmodeledLeaves.add(box);
        setTimeout(() => {
          try {
            if (box.attached) box.markNeedsLayout();
          } catch {
            /* A disposed or replaced box has nothing left to lay out. */
          }
        }, 0);
      }
    }
  }
  private readonly linearConstraints = new Map<string, Bounds>();
  private next = 1;
  private readonly entries = new WeakMap<Box, Entry>();
  private readonly nodes = new Map<number, WeakRef<Box>>();
  private readonly removed = new Set<number>();
  private readonly retired = new FinalizationRegistry<number>((id) => {
    this.nodes.delete(id);
    this.removed.add(id);
  });

  invalidate(box: Box): void {
    for (let node: RenderObject | undefined = box; node; node = node.parent) {
      const entry = this.entries.get(node as Box);
      if (!entry) break;
      this.scopes.delete(entry.id);
      if (entry.revision < 0) break;
      entry.revision = -1;
      entry.shape = undefined;
    }
  }

  remove(box: Box): void {
    this.invalidate(box);
    const entry = this.entries.get(box);
    if (!entry) return;
    if (entry.spec) this.removed.add(entry.id);
    this.nodes.delete(entry.id);
    this.branches.delete(entry.id);
    this.lastUsedForecast.delete(entry.id);
    for (const [root, scope] of this.forecasts)
      if (scope.members.has(entry.id)) this.forecasts.delete(root);
    for (const scope of this.playing) if (scope.members.has(entry.id)) scope.valid = false;
    this.entries.delete(box);
    this.retired.unregister(box);
    handles.delete(box);
  }

  run(
    root: Box,
    constraints: BoxConstraints,
    query: TreeQuery,
    argument: number,
    session: TaffySession,
  ): LayoutResult<TreeResult> | undefined {
    const dry = query !== 'Layout';
    let hasUnvisitedMember = false;
    const changed: BoxNode[] = [];
    const visited: TreeMember[] = [];
    const visit = (box: Box): number | undefined => {
      const previous = handles.get(box);
      if (previous && previous !== this) previous.remove(box);
      let entry = this.entries.get(box);
      const clean =
        entry &&
        !(dry && entry.mixed) &&
        entry.geometry &&
        entry.spec &&
        entry.revision === box._taffyRevision &&
        !box.needsLayout &&
        !entry.needsPublication &&
        entry.children === box.children;
      if (clean && box !== root) {
        hasUnvisitedMember = true;
        return entry!.id;
      }
      const adapter = boxAdapter(box);
      const external = !adapter;
      if ((external && box === root) || (dry && adapter?.wetOnly)) return;
      if (!entry) {
        if (this.next > 0xffffffff) throw new Error('Taffy node handles exhausted');
        this.entries.set(box, (entry = { id: this.next++, revision: -1 }));
        handles.set(box, this);
        this.nodes.set(entry.id, new WeakRef(box));
        this.retired.register(box, entry.id, box);
      }

      if (clean) {
        hasUnvisitedMember = true;
        return entry.id;
      }
      const children: number[] = [];
      if (!external)
        for (const child of adapter!.children?.(box) ?? box.children) {
          const id = visit(child as Box);
          if (id === undefined) return;
          children.push(id);
        }
      entry.mixed =
        external ||
        !!adapter?.wetOnly ||
        children.some((id) => this.entries.get(this.nodes.get(id)!.deref()!)?.mixed);
      const policy: Policy = external ? {} : adapter!.describe(box, dry);
      const leaf = external ? textLeaf(box) : undefined;
      const textVersion = leaf?.version(box);
      const spec: BoxNode = {
        id: entry.id,
        text: leaf?.model(box) ?? null,
        // A deferred session cannot lay the content out while it applies a result.
        fixed: (external && !session.deferred && fixedLeaf(box)?.(box)) || null,
        delegate: policy.delegate ?? null,
        rule: policy.rule ?? null,
        minimum: policy.minimum ?? null,
        external_revision: external ? box._taffyRevision : null,
        children,
        align: policy.align ?? null,
        flex: policy.flex ?? null,
        stack: policy.stack ?? null,
        constrained: policy.constrained ?? null,
        padding: policy.padding ?? null,
        wrap: policy.wrap ?? null,
      };
      if (!equalSpec(entry.spec, spec)) changed.push(spec);
      visited.push({
        box,
        entry,
        spec,
        adapter,
        revision: box._taffyRevision,
        textVersion,
      });
      return entry.id;
    };
    const id = visit(root);
    if (id === undefined) return;
    // A Wrap of opaque children already has an ordered, single-packet measurement path.
    const rootSpec = visited.find((item) => item.box === root)?.spec;
    if (
      rootSpec?.wrap &&
      rootSpec.children.length &&
      rootSpec.children.every((handle) => {
        const child = this.nodes.get(handle)?.deref();
        return child && !boxAdapter(child);
      })
    )
      return;
    // Along a single-child chain, padding, additional constraints and loosening
    // determine the leaf constraints without inspecting its measured size.
    // Remember only constraints that this view actually received from Rust.
    // Branching policies still ask for children in the engine's demand order.
    const linear = () => {
      const rootEntry = this.entries.get(root)!;
      if (dry || !rootEntry.mixed) return;
      const key = (shape: LinearShape) => ({
        ...shape,
        key:
          coordinate(constraints.minWidth) +
          '/' +
          coordinate(constraints.maxWidth) +
          '/' +
          coordinate(constraints.minHeight) +
          '/' +
          coordinate(constraints.maxHeight) +
          '/' +
          shape.policy,
      });
      if (rootEntry.shape !== undefined && !changed.length && !this.removed.size)
        return rootEntry.shape ? key(rootEntry.shape) : undefined;
      const boxes: Box[] = [];
      let box = root;
      let cursor = visited.length - 1;
      const policies: unknown[] = [];
      for (;;) {
        boxes.push(box);
        const next = visited[cursor];
        const spec = next?.box === box ? visited[cursor--]!.spec : this.entries.get(box)?.spec;
        if (!spec || spec.flex || spec.stack || spec.wrap || spec.delegate) {
          rootEntry.shape = null;
          return;
        }
        if (spec.external_revision !== null) {
          if (!box._usesDefaultBoxLayout) return;
          const policy = JSON.stringify(policies, (_k, v) =>
            typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0))
              ? Object.is(v, -0)
                ? '-0'
                : String(v)
              : v,
          );
          rootEntry.shape = { policy, id: spec.id, box, boxes };
          return key(rootEntry.shape);
        }
        if (spec.children.length !== 1) return;
        policies.push([spec.padding, spec.constrained, spec.minimum, spec.align, spec.rule]);
        const child = this.nodes.get(spec.children[0]!)?.deref();
        if (!child) return;
        box = child;
      }
    };
    const chain = linear();
    const removed = Array.from(this.removed);
    const canPrepare = chain && execution.draft && chain.boxes.length <= 64;
    const placementKey = (size: Size) =>
      chain!.key +
      '/' +
      (Object.is(size.width, -0) ? '-0' : size.width) +
      '/' +
      (Object.is(size.height, -0) ? '-0' : size.height);
    const branchEligible =
      !dry && !chain && !!execution.draft && (session.remote || isEngineLayoutSession(session));
    const outer = bounds(constraints);
    const rowParent = branchEligible && root.parent;
    let row: ReturnType<Mirror['siblingMembers']>;
    let measuredWaves: RowMeasurement[][] | undefined;
    const lease =
      branchEligible && !changed.length && !removed.length ? this.forecasts.get(id) : undefined;
    const forecast = lease?.forecast;
    const overlaps = (root: number, members: Set<number>) =>
      (!dry && (members.has(id) || this.containsRoot(id, root))) ||
      removed.some((n) => members.has(n)) ||
      changed.some((n) => members.has(n.id) || n.children.some((child) => members.has(child)));
    for (const [root, scope] of this.forecasts)
      if (overlaps(root, scope.members)) this.forecasts.delete(root);
    for (const scope of this.playing) if (overlaps(scope.root, scope.members)) scope.valid = false;
    const revisionOnly = changed.every((n) => {
      const box = this.nodes.get(n.id)?.deref();
      return (
        !!box && n.external_revision !== null && equalSpec(this.entries.get(box)?.spec, n, true)
      );
    });
    const revisions = revisionOnly
      ? changed.map((n) => ({ id: n.id, revision: n.external_revision!, text: n.text }))
      : [];
    let reused = false;
    let usedForecast = false;
    return afterLayout(
      layoutSteps(this, function* () {
        const ready: ReadyBox[] = [];
        if (
          branchEligible &&
          revisionOnly &&
          !removed.length &&
          !(forecast?.placement && equalPolicy(forecast.bounds, outer))
        ) {
          const branch = this.branches.get(id)?.find((b) => equalPolicy(b.bounds, outer));
          if (branch) {
            const boxes = branch.nodes.map(({ spec }) => this.nodes.get(spec.id)?.deref());
            if (
              boxes.every((b): b is Box => !!b) &&
              branch.nodes.every(({ spec }, i) =>
                equalSpec(this.entries.get(boxes[i]!)?.spec, spec, true),
              )
            ) {
              let matches = true;
              for (let i = 0; i < branch.nodes.length; i++) {
                const { spec, geometry } = branch.nodes[i]!;
                if (spec.external_revision === null) continue;
                const measured = yield* readLayout(
                  externalMeasurement(
                    boxes[i]!,
                    {
                      id: spec.id,
                      bounds: geometry.bounds,
                      kind: 'Layout',
                      argument: 0,
                    },
                    session,
                  ),
                );
                const size = measured.size!;
                ready.push({ id: spec.id, bounds: geometry.bounds, size });
                if (
                  !Object.is(size.width, geometry.size.width) ||
                  !Object.is(size.height, geometry.size.height)
                )
                  matches = false;
              }
              if (matches && !this.removed.size) {
                reused = true;
                return yield* readLayout(
                  this.prepareGeometry(
                    session,
                    boxes,
                    branch.nodes.map((n) => n.geometry),
                    id,
                    outer,
                    ready,
                    revisions,
                  ),
                );
              }
            }
          }
        }
        const known = chain && this.linearConstraints.get(chain.key);
        if (chain && known) {
          const measurement = yield* readLayout(
            externalMeasurement(
              chain.box,
              {
                id: chain.id,
                bounds: known,
                kind: 'Layout',
                argument: 0,
              },
              session,
            ),
          );
          const leaf = { id: chain.id, bounds: known, size: measurement.size! };
          ready.push(leaf);
          if (canPrepare && revisionOnly && !removed.length && !this.removed.size) {
            const template = this.linearPlacements.get(placementKey(leaf.size));
            if (template && chain.boxes.every((box) => this.entries.get(box)?.spec)) {
              reused = true;
              return yield* readLayout(
                this.prepareGeometry(session, chain.boxes, template, id, outer, ready, revisions),
              );
            }
          }
        }
        if (!ready.length && forecast && equalPolicy(forecast.bounds, outer)) {
          const playing = { root: id, members: lease!.members, valid: true };
          this.playing.add(playing);
          try {
            let matches = true;
            for (const wave of forecast.waves) {
              const leaves = wave.leaves.map((ref) => {
                const box = this.nodes.get(ref.id)?.deref();
                const entry = box && this.entries.get(box);
                const geometry = ref.alternate ? entry?.alternate : entry?.geometry;
                return box && geometry && { box, geometry, id: ref.id };
              });
              if (leaves.some((leaf) => !leaf)) {
                matches = false;
                break;
              }
              for (const leaf of leaves) {
                const { box, geometry: d, id } = leaf!;
                const m = yield* readLayout(
                  externalMeasurement(
                    box,
                    {
                      id,
                      bounds: d.bounds,
                      kind: 'Layout',
                      argument: 0,
                    },
                    session,
                  ),
                );
                const size = m.size!;
                ready.push({ id, bounds: d.bounds, size });
                if (!Object.is(size.width, d.size.width) || !Object.is(size.height, d.size.height))
                  matches = false;
              }
              if (!matches || !playing.valid) break;
            }
            if (matches && playing.valid) {
              const projection = forecast.placement;
              if (projection) {
                const boxes = lease!.boxes;
                if (boxes && !this.overlapsPrepared(id) && !this.removed.size) {
                  if (this.prepared.length >= 64) yield* readLayout(this.flush(session));
                  const previous = this.lastUsedForecast.get(id);
                  if (this.lastUsedForecast.size >= 32 && !previous)
                    this.lastUsedForecast.delete(this.lastUsedForecast.keys().next().value!);
                  this.lastUsedForecast.set(id, forecast);
                  this.prepared.push({
                    boxes,
                    previous,
                    input: {
                      root: id,
                      known_return: previous?.ticket ?? 0,
                      bounds: outer,
                      leaves: [],
                      expected: projection.size,
                      fingerprint: projection.fingerprint,
                      revisions: [],
                    },
                  });

                  usedForecast = true;
                  return {
                    ...projection,
                    handle: 0,
                    demands: [],
                    visited: 0,
                    modeled: 0,
                    scalar: null,
                    forecast: null,
                    prepared_forecasts: [],
                  };
                }
              } else {
                const children = forecast.demands.map((d) => this.nodes.get(d.id)?.deref());
                if (children.every((child): child is Box => !!child))
                  for (let i = 0; i < children.length; i++) {
                    const d = forecast.demands[i]!;
                    const m = yield* readLayout(externalMeasurement(children[i]!, d, session));
                    ready.push({ id: d.id, bounds: d.bounds, size: m.size! });
                  }
              }
            }
          } finally {
            this.playing.delete(playing);
          }
        }
        if (rowParent && !ready.length && this.entries.get(root)?.mixed)
          row = this.siblingMembers(id, visited, hasUnvisitedMember);
        if (row && rowParent) {
          const { members } = row;
          measuredWaves = [];
          // Ordered postorder and child arity identify the edges. A previously
          // registered sibling can use this match at a new width as well.
          const matchingRow = this.siblingMeasurements.get(rowParent)?.find(
            (sample) =>
              equalPolicy(sample.outer, outer) &&
              sample.nodes.length === members.length &&
              members.every(({ spec }, i) => {
                const old = sample.nodes[i]!;
                return (
                  (spec.external_revision === null) === (old.external_revision === null) &&
                  spec.children.length === old.children.length &&
                  sameLayoutPolicies(spec, old, false)
                );
              }),
          );
          let sameSizes = true;
          for (const wave of matchingRow?.waves ?? []) {
            const actual: RowMeasurement[] = [];
            for (const leaf of wave) {
              execution.draft?.checkContinuation();
              const { box, spec } = members[leaf.index]!;
              const size = (yield* readLayout(
                externalMeasurement(
                  box,
                  {
                    id: spec.id,
                    bounds: leaf.bounds,
                    kind: 'Layout',
                    argument: 0,
                  },
                  session,
                ),
              )).size!;
              ready.push({ id: spec.id, bounds: leaf.bounds, size });
              actual.push({ index: leaf.index, bounds: leaf.bounds, size });
              sameSizes &&=
                Object.is(size.width, leaf.size.width) && Object.is(size.height, leaf.size.height);
            }
            measuredWaves.push(actual);
            // The next wave may depend on these sizes. Let Rust determine its
            // constraints if any paragraph measured differently.
            if (!sameSizes) break;
          }
          execution.draft?.checkContinuation();
          if (
            matchingRow?.geometry &&
            sameSizes &&
            ready.length === row.leaves &&
            revisionOnly &&
            !removed.length &&
            !this.removed.size &&
            members.every(({ box }) => this.entries.get(box)?.spec)
          ) {
            // All constraints, policies and measurements match a completed
            // Rust layout. The next scroll or tree request verifies the live
            // registered tree before publishing the current draft.
            reused = true;
            return yield* readLayout(
              this.prepareGeometry(
                session,
                members.map(({ box }) => box).reverse(),
                matchingRow.geometry,
                id,
                outer,
                ready,
                revisions,
              ),
            );
          }
        }
        const request = {
          request_forecast: branchEligible,
          ready,
          root: id,
          bounds: bounds(constraints),
          changed,
          removed,
          query,
          argument,
        };
        let result = yield* readLayout(
          this.submit((prepared) =>
            prepared.length
              ? session.layoutPreparedTree({ prepared, request })
              : session.layoutTree(request),
          ),
        );
        this.receiveForecasts(result.prepared_forecasts, id);
        while (result.handle) {
          if (chain && result.demands.length === 1) {
            const demand = result.demands[0]!;
            if (
              demand.kind === 'Layout' &&
              demand.id === chain.id &&
              !this.linearConstraints.has(chain.key)
            ) {
              if (this.linearConstraints.size >= 1024)
                this.linearConstraints.delete(this.linearConstraints.keys().next().value!);
              this.linearConstraints.set(chain.key, Object.freeze({ ...demand.bounds }));
            }
          }
          const measured: NodeMeasurement[] = [];
          try {
            for (const demand of result.demands) {
              execution.draft?.checkContinuation();
              const child = this.nodes.get(demand.id)?.deref();
              if (!child) throw new Error('Taffy measurement child has been detached');
              measured.push(yield* readLayout(externalMeasurement(child, demand, session)));
            }
            execution.draft?.checkContinuation();
          } catch (error) {
            try {
              yield* readLayout(
                session.resumeTree({ handle: result.handle, measured: [], cancel: true }),
              );
            } catch (cancelError) {
              if (!session.closed && execution.draft?.interrupted(error)) throw cancelError;
              /* Preserve the original child error; a closed session released its handles. */
            }
            throw error;
          }
          if (measuredWaves) {
            const wave: RowMeasurement[] = [];
            for (const [i, demand] of result.demands.entries()) {
              const size = measured[i]!.size;
              const index = row!.members.findIndex((member) => member.spec.id === demand.id);
              if (
                demand.kind !== 'Layout' ||
                !size ||
                index < 0 ||
                wave.some((m) => m.index === index) ||
                measuredWaves.some((w) => w.some((m) => m.index === index))
              ) {
                measuredWaves = undefined;
                break;
              }
              wave.push({ index, bounds: demand.bounds, size });
            }
            measuredWaves?.push(wave);
          }
          const boundaries = root.owner?._frameDiagnostics?.boundaries;
          if (boundaries) {
            const seen = new Set<string>();
            for (const demand of result.demands) {
              const child = this.nodes.get(demand.id)?.deref();
              if (child) seen.add(taffyBoundaryLabel(child));
            }
            for (const name of seen) boundaryCounts(boundaries, name).rounds++;
          }
          const reply = { handle: result.handle, measured, cancel: false };
          result = yield* readLayout(
            this.submit((prepared) =>
              prepared.length
                ? session.resumePreparedTree({ prepared, request: reply })
                : session.resumeTree(reply),
            ),
          );
          this.receiveForecasts(result.prepared_forecasts, id);
        }
        return result;
      }),
      (result) => {
        const timings = root.owner?._frameDiagnostics;
        const applying = timings?.recorder.now();
        for (const handle of removed) this.removed.delete(handle);
        for (const item of visited) {
          if (this.entries.get(item.box) !== item.entry) {
            this.removed.add(item.entry.id);
            continue;
          }
          item.entry.spec = item.spec;
          item.entry.textVersion = item.textVersion;
          item.entry.adapter = item.adapter;
          item.entry.children = item.box.children;
          item.entry.revision = item.revision;
        }
        if (dry) return result;
        const apply = new Set<Box>();
        let runIndex = 0;
        for (let i = 0; i <= result.changed.length; i++) {
          // Walk the engine's original publication order, including descending
          // post-order runs. Geometry reads during publication keep that order.
          while (runIndex < result.restored.length && result.restored[runIndex]!.after === i) {
            const { first, last } = result.restored[runIndex++]!;
            if (!first || !last || first >= this.next || last >= this.next)
              throw new Error('Invalid Taffy restore range');
            for (let id = first; ; id += first < last ? 1 : -1) {
              const box = this.nodes.get(id)?.deref();
              const entry = box && this.entries.get(box);
              if (box && entry) {
                if (!entry.alternate) throw new Error('Missing previously returned Taffy geometry');
                [entry.geometry, entry.alternate] = [entry.alternate, entry.geometry];
                apply.add(box);
              }
              if (id === last) break;
            }
          }
          const change = result.changed[i];
          if (!change) break;
          const box = this.nodes.get(change.id)?.deref();
          const entry = box && this.entries.get(box);
          if (box && entry) {
            entry.alternate = reused ? undefined : entry.geometry;
            entry.geometry = mergeGeometry(change, entry.geometry);
            apply.add(box);
          }
        }
        if (result.forecast && !this.removed.size) this.storeForecast(id, result.forecast);
        if (branchEligible && !reused && !usedForecast) this.rememberBranch(id, outer);
        if (canPrepare && chain && !reused) {
          const geometry = chain.boxes.map((box) => this.entries.get(box)?.geometry);
          if (geometry.every((g): g is BoxGeometry => !!g)) {
            const key = placementKey(geometry.at(-1)!.size);
            if (this.linearPlacements.size >= 512 && !this.linearPlacements.has(key))
              this.linearPlacements.delete(this.linearPlacements.keys().next().value!);
            this.linearPlacements.set(key, geometry);
          }
        }
        for (const item of visited)
          if (item.box.needsLayout || item.entry.needsPublication) apply.add(item.box);
        const draft = execution.draft;
        if (draft?.obsolete) {
          // Rust has already committed its diff. Keep the mirror in step, but
          // publish these members only when the next live frame lays them out.
          for (const box of apply) {
            const entry = this.entries.get(box);
            if (entry) entry.needsPublication = true;
            draft.visited.add(box);
          }
          draft.checkContinuation();
        }
        if (rowParent && row && measuredWaves) {
          // The engine sized these paragraphs from their width rows, so no demand
          // named them. A sibling measures them last, at the constraints found here.
          const modeled: RowMeasurement[] = [];
          for (const [index, { box, spec }] of row.members.entries()) {
            const geometry = (spec.text || spec.fixed) && this.entries.get(box)?.geometry;
            if (geometry && !measuredWaves.some((wave) => wave.some((m) => m.index === index)))
              modeled.push({
                index,
                bounds: geometry.bounds,
                size: geometry.size,
              });
          }
          if (modeled.length) measuredWaves.push(modeled);
        }
        if (
          rowParent &&
          row &&
          measuredWaves?.reduce((count, wave) => count + wave.length, 0) === row.leaves
        ) {
          // Rust can omit demands for clean members. Never reuse a partial
          // sequence as a template for a sibling with different cached bounds.
          const prior = this.siblingMeasurements.get(rowParent) ?? [];
          const geometry = row.members.map(({ box }) => this.entries.get(box)?.geometry).reverse();
          this.siblingMeasurements.set(rowParent, [
            {
              outer,
              nodes: row.members.map(({ spec }) => spec),
              waves: measuredWaves,
              geometry: geometry.every((item): item is BoxGeometry => item !== undefined)
                ? geometry
                : undefined,
            },
            ...prior.filter((sample) => !equalPolicy(sample.outer, outer)).slice(0, 1),
          ]);
        }
        // The Rust diff is against its own last result. If the frontend discards
        // this frame, Rust may omit an identical offset when the frame is retried.
        const staged: Entry[] = [];
        execution.draft?.onDiscard(() => {
          for (const entry of staged) entry.needsPublication = true;
        });
        let settled = 0,
          rejected = 0;
        let placed: Set<Box> | undefined;
        for (const box of apply) {
          const entry = this.entries.get(box);
          const geometry = entry?.geometry;
          if (!entry || !geometry) continue;
          entry.needsPublication = false;
          if (execution.draft) staged.push(entry);
          const adapter = entry.adapter;
          if (box !== root && entry.spec?.text) {
            if (this.settleTextLeaf(box, geometry)) settled++;
            else rejected++;
          } else if (box !== root && entry.spec?.fixed) this.settleFixedLeaf(box, geometry);
          if (box !== root) box._acceptTaffyGeometry(geometry, adapter?.beforeSize);
          adapter?.overflow?.(box, geometry.overflow, geometry.overflow_extent);
          if (adapter?.placed) (placed ??= new Set()).add(box);
          const parent = box !== root && (box.parent as Box | undefined);
          if (parent && this.entries.get(parent)?.adapter?.placed)
            (placed ??= new Set()).add(parent);
        }
        if (placed) for (const box of placed) this.entries.get(box)!.adapter!.placed!(box);
        // A layout made here or in a callback may have measured a new width row.
        // Describe those leaves again on the next request.
        for (const box of this.measuredLeaves) {
          const entry = this.entries.get(box);
          const leaf = entry && textLeaf(box);
          if (leaf && entry.revision >= 0 && leaf.version(box) !== entry.textVersion)
            this.invalidate(box);
        }
        this.measuredLeaves.clear();
        if ((settled || rejected) && timings)
          timings.recorder.record(timings.token, 'taffy-text-model', applying!, settled, rejected);
        timings?.recorder.record(timings.token, 'taffy-result-apply', applying!, apply.size);
        return result;
      },
    );
  }
}

// Subclasses that override measurement hooks still frequently request identical
// pure single-box operations. Keep the Rust result local to its originating view.
// Rust certifies the zero-padding case. Its child bounds and origin can be
// forwarded unchanged for ordinary nonnegative (non-negative-zero) intervals.
const proxyOrigins = new WeakMap<TaffySession, SinglePlacement['offset']>();
const singleResults = new WeakMap<TaffySession, Map<string, SinglePlacement>>();
export function singlePlacement(
  session: TaffySession,
  request: SingleBox,
): LayoutResult<SinglePlacement> {
  if (session.closed) throw new Error('Taffy session is closed');
  let cache = singleResults.get(session);
  if (!cache) singleResults.set(session, (cache = new Map()));
  const { bounds: b, padding: p, constrained: c, child } = request;
  const key = [
    b.min_width,
    b.max_width,
    b.min_height,
    b.max_height,
    p?.left,
    p?.top,
    p?.right,
    p?.bottom,
    c?.min_width,
    c?.max_width,
    c?.min_height,
    c?.max_height,
    child?.width,
    child?.height,
  ]
    .map((n) => (Object.is(n, -0) ? '-0' : n))
    .join('/');
  const hit = cache.get(key);
  if (hit) return hit;
  return afterLayout(session.layoutSingle(request), (result) => {
    Object.freeze(result.inner);
    Object.freeze(result.offset);
    if (
      result.forward_child_size &&
      !request.padding &&
      !request.constrained &&
      isEngineLayoutSession(session)
    )
      proxyOrigins.set(session, result.offset);
    Object.freeze(result.size);
    if (cache.size >= 512) cache.delete(cache.keys().next().value!);
    cache.set(key, Object.freeze(result));
    return result;
  });
}

/** Base implementations still honor a subclass's virtual child selection. */
export function singleBoxLayout(
  box: Box,
  child: Box | undefined,
  constraints: BoxConstraints,
  dry: boolean,
  session: TaffySession | undefined,
  policy: Pick<Policy, 'padding' | 'constrained'>,
): LayoutResult<Size> {
  if (!session || session.closed) throw new Error('Box layout requires an open Taffy session');
  if (child && boxAdapter(child) && boxAdapter(box)) {
    const result = managedBoxLayout(box, constraints, dry, session);
    if (result !== undefined) return result;
  }
  return layoutSteps(undefined, function* () {
    const request = {
      bounds: bounds(constraints),
      padding: policy.padding ?? null,
      constrained: policy.constrained ?? null,
    };
    const b0 = request.bounds;
    const origin = child && !request.padding && !request.constrained && proxyOrigins.get(session);
    const plan =
      origin && hasProjectionBounds(b0) && !Object.values(b0).some((n) => Object.is(n, -0))
        ? { inner: b0, offset: origin, forward_child_size: true, size: undefined }
        : yield* readLayout(singlePlacement(session, { ...request, child: null }));
    if (!child) return plan.size!;
    const b = plan.inner;
    const inner = boxConstraintsFromTaffy(b);
    let size: Size;
    if (dry) size = yield* readLayout(child.getDryLayout(inner));
    else {
      yield* readLayout(child.layout(inner, { parentUsesSize: true }));
      child.layoutOffset = plan.offset;
      size = child.size;
    }
    if (
      plan.forward_child_size &&
      Number.isFinite(size.width) &&
      Number.isFinite(size.height) &&
      !Object.is(size.width, -0) &&
      !Object.is(size.height, -0) &&
      size.width >= b.min_width &&
      size.width <= b.max_width &&
      size.height >= b.min_height &&
      size.height <= b.max_height
    )
      return size;
    return (yield* readLayout(singlePlacement(session, { ...request, child: size }))).size;
  });
}
