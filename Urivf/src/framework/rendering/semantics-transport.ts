// SPDX-License-Identifier: BSD-3-Clause
// Boundary between the source semantics owner and Urivf's existing host overlay API.
import {
  SemanticsConfiguration,
  SemanticsNode,
  SemanticsTag,
  DebugSemanticsDumpOrder,
  flattenSemantics,
  freezeSemantics,
} from '../semantics/semantics.ts';
import type { SemanticsOwner } from '../semantics/semantics.ts';
import { AttributedString } from '../semantics/attributed-string.ts';
import { SemanticsAction } from '../../ui/semantics-action.ts';
import { Tristate, CheckedState, SemanticsRole } from '../../ui/semantics.ts';
import type {
  SemanticsNode as HostNode,
  SemanticsAction as HostAction,
  SemanticsTextAction,
  Rect,
  ViewOwner,
  ViewMetrics,
  TextInputGeometry,
  SemanticsTextNavigation,
  SemanticsTextParagraph,
} from '../../ui/types.ts';
import type { TransformMatrix } from '../../ui/geometry.ts';
import {
  bounds,
  multiply,
  translate,
  identity,
  intersect,
  fullTransform,
  captureTransform,
} from '../../ui/geometry.ts';
import { captureMatrix4 } from '../../ui/matrix4.ts';
import { invariant } from '../../foundation/errors.ts';
import type { RenderObject, PipelineOwner } from './object.ts';
import { existingSemanticsFor, existingPipelineSemantics } from './semantics-pipeline.ts';
import { TextSelection } from '../../services/text-editing.ts';

// Keep ordinary 2D source transforms affine through projection and clipping.
// A genuine 3D/perspective transform retains the full matrix path. Capture the
// mutable source storage on every snapshot; neither path caches across frames.
function capturePaintTransform(matrix: readonly number[] | Float64Array): TransformMatrix {
  if (
    matrix.length === 16 &&
    matrix[2] === 0 &&
    matrix[3] === 0 &&
    matrix[6] === 0 &&
    matrix[7] === 0 &&
    matrix[8] === 0 &&
    matrix[9] === 0 &&
    matrix[10] === 1 &&
    matrix[11] === 0 &&
    matrix[14] === 0 &&
    matrix[15] === 1
  )
    return captureTransform([
      matrix[0]!,
      matrix[1]!,
      matrix[4]!,
      matrix[5]!,
      matrix[12]!,
      matrix[13]!,
    ]);
  return captureMatrix4(matrix);
}

export type SemanticsTransportProperties = Omit<HostNode, 'bounds' | 'children' | 'editorGeometry'>;
type Mutable<Value> = { -readonly [Key in keyof Value]: Value[Key] };
const nodeProperties = new WeakMap<SemanticsNode, SemanticsTransportProperties>();
const renderRanges = new WeakMap<RenderObject, NonNullable<HostNode['numericRange']>>();
const renderRangeActions = new WeakMap<RenderObject, NonNullable<HostNode['rangeActions']>>();
/** @internal Configuration-only observation for a native semantics owner. */
export function nativeSemanticsRange(render: RenderObject): {
  readonly range: HostNode['numericRange'];
  readonly actions: HostNode['rangeActions'];
} {
  return { range: renderRanges.get(render), actions: renderRangeActions.get(render) };
}
export function setSemanticsTransportRange(
  render: RenderObject,
  value: HostNode['numericRange'] | null,
  actions: HostNode['rangeActions'] | null = null,
): boolean {
  const previousActions = renderRangeActions.get(render),
    changedActions = previousActions?.setValue !== actions?.setValue;
  if (actions && value) renderRangeActions.set(render, Object.freeze({ ...actions }));
  else renderRangeActions.delete(render);
  if (value == null) return renderRanges.delete(render) || changedActions;
  const next = Object.freeze({ ...value }),
    previous = renderRanges.get(render),
    keys = Object.keys(next) as (keyof typeof next)[];
  if (
    previous &&
    keys.length === Object.keys(previous).length &&
    keys.every((key) => Object.hasOwn(previous, key) && Object.is(previous[key], next[key]))
  )
    return changedActions;
  renderRanges.set(render, next);
  return true;
}
/** Stable identities for manually assembled nodes (paragraph spans and painters). */
export function setSemanticsTransportProperties(
  node: SemanticsNode,
  properties: SemanticsTransportProperties,
): void {
  nodeProperties.set(node, properties);
  node.owner?._invalidateTransport();
}
export function describeTransportSemantics(
  config: SemanticsConfiguration,
  value: SemanticsTransportProperties,
  showOnScreen: () => void,
): void {
  config.isSemanticBoundary = value.role !== 'text';
  config.platformViewId = value.platformViewId ?? null;
  config.attributedLabel = new AttributedString(value.name, {
    attributes: value.nameAttributes ?? [],
  });
  if (value.textDirection || value.name || value.value)
    config.textDirection = value.textDirection ?? 'ltr';
  config.identifier = value.semanticsIdentifier ?? '';
  config.isButton = value.role === 'button';
  config.isTextField = value.role === 'text-field';
  config.isImage = value.role === 'image';
  config.isLink = value.isLink ?? false;
  config.tooltip = value.tooltip ?? '';
  if (value.role === 'text-field') {
    config.isReadOnly = value.readOnly ?? false;
    config.isObscured = value.obscured ?? false;
    config.isMultiline = value.multiline ?? false;
    if (value.textSelection)
      config.textSelection = new TextSelection({
        baseOffset: value.textSelection.anchor,
        extentOffset: value.textSelection.focus,
      });
  }
  if (value.role === 'list') {
    config.role = SemanticsRole.list;
    config.explicitChildNodes = true;
  }
  config.isEnabled = value.enabled;
  if (value.selected !== undefined) config.isSelected = value.selected;
  config.isChecked = value.checked ?? null;
  config.isFocused =
    value.focusable === false ? null : (value.focused ?? (value.focusable ? false : null));
  if (value.value !== undefined) config.value = value.value;
  if (value.scrollPosition !== undefined) config.scrollPosition = value.scrollPosition;
  if (value.indexInParent !== undefined) config.indexInParent = value.indexInParent;
  describeTransportActions(config, value, showOnScreen);
  for (const tag of value.tags ?? [])
    if (tag instanceof SemanticsTag) config.addTagForChildren(tag);
}
export function describeTransportActions(
  config: SemanticsConfiguration,
  value: SemanticsTransportProperties,
  showOnScreen: () => void,
): void {
  const actions = value.actions;
  if (value.textActions?.setText) config.onSetText = value.textActions.setText;
  if (value.textActions?.setSelection)
    config.onSetSelection = (selection) =>
      value.textActions!.setSelection!({
        anchor: selection.baseOffset,
        focus: selection.extentOffset,
      });
  if (value.textActions?.scrollRange)
    config.onShowOnScreen = (range) => {
      if (range) value.textActions!.scrollRange!(range.start, range.end, range.alignToTop);
      else showOnScreen();
    };
  if (value.activate ?? actions?.activate) config.onTap = value.activate ?? actions!.activate!;
  if (actions?.focus) config.onFocus = actions.focus;
  if (actions?.['long-press']) config.onLongPress = actions['long-press'];
  if (actions?.increase) config.onIncrease = actions.increase;
  if (actions?.decrease) config.onDecrease = actions.decrease;
  if (actions?.['scroll-left']) config.onScrollLeft = actions['scroll-left'];
  if (actions?.['scroll-right']) config.onScrollRight = actions['scroll-right'];
  if (actions?.['scroll-up'] ?? actions?.['scroll-backward'])
    config.onScrollUp = actions?.['scroll-up'] ?? actions!['scroll-backward']!;
  if (actions?.['scroll-down'] ?? actions?.['scroll-forward'])
    config.onScrollDown = actions?.['scroll-down'] ?? actions!['scroll-forward']!;
}
const actionTypes: readonly [HostAction, SemanticsAction][] = [
  ['activate', SemanticsAction.tap],
  ['focus', SemanticsAction.focus],
  ['long-press', SemanticsAction.longPress],
  ['increase', SemanticsAction.increase],
  ['decrease', SemanticsAction.decrease],
  ['scroll-left', SemanticsAction.scrollLeft],
  ['scroll-right', SemanticsAction.scrollRight],
  ['scroll-up', SemanticsAction.scrollUp],
  ['scroll-down', SemanticsAction.scrollDown],
];

interface ProjectedGeometry {
  readonly matrix: TransformMatrix;
  readonly clip: Rect;
  readonly rect: Rect;
}

function finiteRect(rect: Rect): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite);
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameMatrix(a: TransformMatrix, b: TransformMatrix): boolean {
  return a === b || (a.length === b.length && a.every((value, index) => value === b[index]));
}

function projectGeometry(
  node: SemanticsNode,
  parentTransform: TransformMatrix,
  clip: Rect,
  hidden: boolean,
): ProjectedGeometry | undefined {
  if (node.isInvisible || hidden) return;
  const matrix = node.transform
      ? multiply(parentTransform, capturePaintTransform(node.transform.storage))
      : parentTransform,
    projected = bounds(multiply(matrix, translate(node.rect.left, node.rect.top)), node.rect.size);
  if (!finiteRect(projected)) return;
  if (node.parentPaintClipRect) {
    const p = node.parentPaintClipRect,
      projectedClip = bounds(multiply(matrix, translate(p.left, p.top)), p.size);
    if (!finiteRect(projectedClip)) return;
    clip = intersect(clip, projectedClip);
  }
  const rect = intersect(projected, clip);
  if (rect.width > 0 && rect.height > 0) return { matrix, clip, rect };
}

function editorGeometry(
  render: RenderObject,
  root: RenderObject,
  transform: TransformMatrix,
): HostNode['editorGeometry'] {
  const matrix = fullTransform(
      multiply(transform, capturePaintTransform(render.getTransformTo(root))),
    ),
    scaleX = matrix[0],
    scaleY = matrix[5],
    local = render.semanticBounds;
  // A rotated or sheared editor has no equivalent scaled native control.
  if (
    scaleX > 0 &&
    scaleY > 0 &&
    matrix[1] === 0 &&
    matrix[4] === 0 &&
    matrix[3] === 0 &&
    matrix[7] === 0 &&
    matrix[15] === 1
  ) {
    const rect = bounds(multiply(matrix, translate(local.x, local.y)), local);
    if (finiteRect(rect) && Number.isFinite(scaleX) && Number.isFinite(scaleY))
      return Object.freeze({ bounds: Object.freeze(rect), scaleX, scaleY });
  }
}

function sameEditor(a: HostNode['editorGeometry'], b: HostNode['editorGeometry']): boolean {
  return (
    a === b ||
    (!!a && !!b && a.scaleX === b.scaleX && a.scaleY === b.scaleY && sameRect(a.bounds, b.bounds))
  );
}

interface ProjectionEntry {
  readonly parent: SemanticsNode | undefined;
  readonly children: readonly SemanticsNode[];
  readonly hidden: boolean;
  readonly geometry: ProjectedGeometry | undefined;
  readonly host: HostNode | undefined;
}

interface Projection {
  readonly owner: SemanticsOwner;
  readonly root: SemanticsNode;
  readonly transform: TransformMatrix;
  readonly clip: Rect;
  readonly entries: Map<SemanticsNode, ProjectionEntry>;
  readonly editors: Map<SemanticsNode, RenderObject>;
  readonly snapshot: readonly HostNode[];
  readonly generation: object;
}

interface CapturedSemantics {
  readonly nodes: readonly HostNode[];
  readonly visited: number;
  readonly changes?: readonly HostNode[];
  commit(): boolean;
}

/** A published host action belongs to one accepted snapshot and its live source owner. */
export class SemanticsTransportSnapshot {
  private generation: object | null = null;
  private nextId = 0;
  private readonly ids = new WeakMap<SemanticsNode, string>();
  private deferredGeneration: object | null = null;
  private pendingGeneration: object | null = null;
  private projection: Projection | undefined;
  constructor(
    private readonly pipeline: PipelineOwner,
    private readonly isLive: () => boolean,
    private readonly deferAction?: (source: SemanticsNode, action: HostAction) => void,
    private readonly deferRangeAction?: (
      source: SemanticsNode,
      value: number,
      range: NonNullable<HostNode['numericRange']>,
    ) => void,
    private readonly deferTextAction?: (
      source: SemanticsNode,
      perform: (current: HostNode) => void,
    ) => void,
  ) {}
  invalidate(): void {
    this.generation = null;
    this.deferredGeneration = null;
    this.pendingGeneration = null;
    this.projection = undefined;
  }
  get hasUnpublishedCapture(): boolean {
    return this.pendingGeneration !== null;
  }
  /** Only the last published generation may request a fresh action after motion. */
  defer(): void {
    if (this.hasUnpublishedCapture) this.projection = undefined;
    this.pendingGeneration = null;
    if (this.generation !== null) {
      this.deferredGeneration = this.generation;
      this.generation = null;
    }
  }
  private captureGeometry(
    previous: Projection,
    dirty: ReadonlySet<SemanticsNode>,
    render: RenderObject,
    transform: TransformMatrix,
    clip: Rect,
  ): CapturedSemantics | undefined {
    const { entries, root, owner } = previous;
    const affected = new Set<SemanticsNode>();
    const orderChanges = new Set<SemanticsNode>();
    const projectedDirty = new Set<SemanticsNode>();
    for (const source of dirty) {
      if (source.owner !== owner) return;
      // The host exposes a merged subtree as a single control.
      let node = source;
      while (!entries.has(node) && node.isMergedIntoParent && node.parent) node = node.parent;
      if (node !== source && !node.mergeAllDescendantsIntoThisNode) return;
      if (projectedDirty.has(node)) continue;
      const entry = entries.get(node);
      if (!entry) return;
      projectedDirty.add(node);
      if (entry.parent) orderChanges.add(entry.parent);
      for (
        let current: SemanticsNode | undefined = node;
        current && !affected.has(current);
        current = entries.get(current)?.parent
      )
        affected.add(current);
    }
    for (const parent of orderChanges) {
      const before = entries.get(parent)!.children;
      const after = parent.debugListChildrenInOrder(DebugSemanticsDumpOrder.traversalOrder);
      if (before.length !== after.length || before.some((node, index) => node !== after[index]))
        return;
    }

    const updates = new Map<SemanticsNode, ProjectionEntry>();
    const changed = new Map<SemanticsNode, HostNode>();
    let visited = 0;
    let valid = true;
    const refresh = (
      source: SemanticsNode,
      matrix: TransformMatrix,
      clip: Rect,
      inputsChanged: boolean,
      parentMoved: boolean,
    ): HostNode | undefined => {
      const entry = entries.get(source)!;
      if (!inputsChanged && !parentMoved && !affected.has(source)) return entry.host;
      visited++;
      const before = entry.geometry;
      const geometry =
        projectedDirty.has(source) || inputsChanged
          ? projectGeometry(source, matrix, clip, entry.hidden)
          : before;
      if (!!before !== !!geometry) valid = false;
      if (!before || !geometry) return;
      const { rect } = geometry;
      const old = entry.host;
      const moved = !!old && (rect.x !== old.bounds.x || rect.y !== old.bounds.y);
      const children: HostNode[] = [];
      const childInputsChanged =
        !sameRect(before.clip, geometry.clip) || !sameMatrix(before.matrix, geometry.matrix);
      for (const child of entry.children) {
        const updated = refresh(child, geometry.matrix, geometry.clip, childInputsChanged, moved);
        if (updated) children.push(updated);
      }
      let host = old;
      if (old) {
        const editor = previous.editors.get(source);
        const editorBounds = editor
          ? editorGeometry(editor, render, transform)
          : old.editorGeometry;
        let scrollPosition = old.scrollPosition;
        if (projectedDirty.has(source)) {
          const data = source.mergeAllDescendantsIntoThisNode ? source.getSemanticsData() : source;
          scrollPosition = data.scrollPosition ?? undefined;
        }
        const geometryChanged =
          !sameRect(old.bounds, rect) ||
          !sameEditor(old.editorGeometry, editorBounds) ||
          old.scrollPosition !== scrollPosition;
        const oldChildren = old.children;
        if (geometryChanged || children.some((node, index) => node !== oldChildren?.[index])) {
          const next = { ...old, bounds: Object.freeze(rect) } as Mutable<HostNode>;
          if (scrollPosition === undefined) delete next.scrollPosition;
          else next.scrollPosition = scrollPosition;
          if (editorBounds === undefined) delete next.editorGeometry;
          else next.editorGeometry = editorBounds;
          if (children.length) next.children = Object.freeze(children);
          host = Object.freeze(next);
        }
        if (geometryChanged || parentMoved) changed.set(source, host!);
      }
      if (geometry !== before || host !== old) updates.set(source, { ...entry, geometry, host });
      return host;
    };
    const inputsChanged =
      !sameMatrix(transform, previous.transform) || !sameRect(clip, previous.clip);
    const host = refresh(root, transform, clip, inputsChanged, false);
    if (!valid) return;
    const rootChildren = entries.get(root)!.children;
    const roots = host
      ? [host]
      : rootChildren.flatMap((child) => {
          const value = updates.get(child)?.host ?? entries.get(child)!.host;
          return value ? [value] : [];
        });
    const snapshot = roots.every((node, index) => node === previous.snapshot[index])
      ? previous.snapshot
      : Object.freeze(roots);
    const changes: HostNode[] = [];
    // Publish parent geometry before positions that are relative to it.
    const collect = (source: SemanticsNode) => {
      const entry = entries.get(source)!;
      const node = changed.get(source);
      if (node) changes.push(node);
      if (node || updates.has(source) || affected.has(source) || source === root)
        for (const child of entry.children) collect(child);
    };
    collect(root);
    const pending = {};
    this.pendingGeneration = pending;
    return {
      nodes: snapshot,
      visited,
      changes: Object.freeze(changes),
      commit: () => {
        if (this.pendingGeneration !== pending) return false;
        this.pendingGeneration = null;
        if (
          !this.isLive() ||
          this.pipeline.semanticsOwner !== owner ||
          owner.rootSemanticsNode !== root
        )
          return false;
        for (const [node, entry] of updates) entries.set(node, entry);
        this.generation = previous.generation;
        this.deferredGeneration = null;
        this.projection = { ...previous, transform: captureTransform(transform), clip, snapshot };
        return true;
      },
    };
  }
  capture(
    root: RenderObject,
    transform: TransformMatrix = identity,
    frame?: {
      readonly owner: ViewOwner;
      readonly metrics: ViewMetrics;
      readonly inputGeometryToken?: object;
    },
    retainProjection = false,
    record?: (stage: 'semantics-snapshot' | 'semantics-freeze', nodes: number) => void,
  ): CapturedSemantics {
    const owner = this.pipeline.semanticsOwner;
    invariant(
      owner !== null,
      'missing-semantics-owner',
      'A transport snapshot requires a source owner',
    );
    const rootNode = owner.rootSemanticsNode;
    const rootClip = bounds(transform, root.semanticBounds);
    // A discarded frame consumed its dirty journal without updating the published tree.
    const previous = this.hasUnpublishedCapture ? undefined : this.projection;
    const dirty = retainProjection ? owner._takeTransportGeometry() : null;
    if (dirty && previous && previous.owner === owner && previous.root === rootNode) {
      const update = this.captureGeometry(previous, dirty, root, transform, rootClip);
      if (update) {
        record?.('semantics-snapshot', update.visited);
        return update;
      }
    }
    this.invalidate();
    const generation = {};
    this.pendingGeneration = generation;
    const commit = () => {
      if (this.pendingGeneration !== generation) return false;
      this.pendingGeneration = null;
      if (
        !this.isLive() ||
        this.pipeline.semanticsOwner !== owner ||
        owner.rootSemanticsNode !== rootNode
      )
        return false;
      this.generation = rootNode === null ? null : generation;
      this.deferredGeneration = null;
      return true;
    };
    if (rootNode === null) {
      record?.('semantics-snapshot', 0);
      return { nodes: freezeSemantics([]), visited: 0, commit };
    }
    const ranges = new Map<SemanticsNode, NonNullable<HostNode['numericRange']>>(),
      rangeActions = new Map<SemanticsNode, NonNullable<HostNode['rangeActions']>>(),
      properties = new Map<SemanticsNode, SemanticsTransportProperties>(),
      editors = new Map<SemanticsNode, NonNullable<HostNode['editorGeometry']>>();
    const inputGeometry = new Map<SemanticsNode, TextInputGeometry>(),
      textNavigation = new Map<SemanticsNode, SemanticsTextNavigation>(),
      textParagraphs = new Map<SemanticsNode, SemanticsTextParagraph>();
    const entries = new Map<SemanticsNode, ProjectionEntry>();
    const editorSources = new Map<SemanticsNode, RenderObject>();
    let canRetain = retainProjection;
    const identify = (render: RenderObject) => {
      const state = existingSemanticsFor(render),
        value = render.semanticsTransport;
      const range = renderRanges.get(render);
      if (range && state?.cachedSemanticsNode?.owner === owner) {
        ranges.set(state.cachedSemanticsNode, range);
        const action = renderRangeActions.get(render);
        if (action) rangeActions.set(state.cachedSemanticsNode, action);
      }
      if (
        state?.cachedSemanticsNode?.owner === owner &&
        !state.parentDataDirty &&
        state.shouldFormSemanticsNode &&
        value !== null
      ) {
        properties.set(state.cachedSemanticsNode, value);
        if (value.role === 'text-field') {
          if (retainProjection) editorSources.set(state.cachedSemanticsNode, render);
          const editor = editorGeometry(render, root, transform);
          if (editor) editors.set(state.cachedSemanticsNode, editor);
          const geometry = frame
            ? render.readTextInputGeometry(frame.owner, frame.metrics, frame.inputGeometryToken)
            : null;
          if (geometry) {
            inputGeometry.set(state.cachedSemanticsNode, geometry);
            const navigation = render.coreTextNavigation;
            if (navigation) textNavigation.set(state.cachedSemanticsNode, navigation);
            const paragraph = render.coreTextParagraph;
            if (paragraph) textParagraphs.set(state.cachedSemanticsNode, paragraph);
          }
        }
      }
    };
    for (const render of existingPipelineSemantics(this.pipeline)!.transportSources)
      if (render.owner === this.pipeline) identify(render);
    let count = 0;
    let projectedCount = 0;
    const visit = (
      node: SemanticsNode,
      parentTransform: TransformMatrix,
      clip: Rect,
      depth: number,
      parentDirection?: HostNode['textDirection'],
      parentLocale?: string,
      parent?: SemanticsNode,
    ): HostNode[] => {
      invariant(
        ++count <= 2048 && depth <= 64,
        'semantics-budget',
        'Source semantics exceeds the host snapshot budget',
      );
      const data = node.getSemanticsData();
      const direction = data.textDirection ?? parentDirection;
      const metadata = properties.get(node) ?? nodeProperties.get(node);
      const locale = metadata?.locale ?? data.locale?.toLanguageTag() ?? parentLocale;
      const hidden = data.flagsCollection.isHidden;
      const projected = projectGeometry(node, parentTransform, clip, hidden);
      const sourceChildren =
        projected && !node.mergeAllDescendantsIntoThisNode
          ? node.debugListChildrenInOrder(DebugSemanticsDumpOrder.traversalOrder)
          : [];
      if (retainProjection) {
        if (node.traversalChildIdentifier !== null || node.traversalParentIdentifier !== null)
          canRetain = false;
        entries.set(node, {
          parent,
          children: sourceChildren,
          hidden,
          geometry: projected,
          host: undefined,
        });
      }
      if (!projected) return [];
      const { matrix, clip: visibleClip, rect } = projected;
      const children = sourceChildren.flatMap((child) =>
        visit(child, matrix, visibleClip, depth + 1, direction, locale, node),
      );
      const numericRange = ranges.get(node) ?? metadata?.numericRange,
        flags = data.flagsCollection;
      const actions: Partial<Record<HostAction, () => void>> = {};
      let hasActions = false;
      for (const [name, action] of actionTypes)
        if (data.hasAction(action)) {
          hasActions = true;
          actions[name] = () => {
            if (
              metadata?.enabled === false ||
              !this.isLive() ||
              this.pipeline.semanticsOwner !== owner ||
              owner.getSemanticsNode(node.id) !== node
            )
              return;
            if (this.deferredGeneration === generation) {
              this.deferAction?.(node, name);
              return;
            }
            if (this.generation !== generation || node.isInvisible) return;
            const current = node.getSemanticsData();
            if (
              current.flagsCollection.isHidden ||
              current.flagsCollection.isEnabled === Tristate.isFalse ||
              !current.hasAction(action)
            )
              return;
            owner.performAction(node.id, action);
          };
        }
      const forward = actions['scroll-down'] ?? actions['scroll-right'],
        backward = actions['scroll-up'] ?? actions['scroll-left'];
      if (forward) actions['scroll-forward'] = forward;
      if (backward) actions['scroll-backward'] = backward;
      // An unannotated synthetic root is a transport container, not a user-facing control.
      if (
        node === rootNode &&
        !metadata &&
        !data.label &&
        !data.value &&
        !data.tooltip &&
        data.platformViewId === null &&
        !hasActions
      )
        return children;
      let id = metadata?.id ?? this.ids.get(node);
      if (id === undefined) {
        id = 'source-semantics-' + ++this.nextId;
        this.ids.set(node, id);
      }
      const role: HostNode['role'] = flags.isTextField
        ? 'text-field'
        : flags.isButton
          ? 'button'
          : flags.isImage
            ? 'image'
            : data.role === SemanticsRole.list
              ? 'list'
              : (metadata?.role ??
                (actions.activate ? 'button' : children.length ? 'group' : 'text'));
      const geometry = role === 'text-field' ? inputGeometry.get(node) : undefined,
        navigation =
          role === 'text-field' && !flags.isObscured ? textNavigation.get(node) : undefined;
      const paragraph =
        role === 'text-field' && !flags.isObscured ? textParagraphs.get(node) : undefined;
      const result: Mutable<HostNode> = {
        id,
        sourceNodeId: node.id,
        role,
        name: data.label,
        nameAttributes: data.attributedLabel.attributes,
        enabled: flags.isEnabled !== Tristate.isFalse && (metadata?.enabled ?? true),
        bounds: rect,
      };
      if (data.platformViewId !== null) result.platformViewId = data.platformViewId;
      if (navigation) result.textNavigation = navigation;
      if (paragraph) result.textParagraph = paragraph;
      if (role === 'text-field') {
        const performText = (action: SemanticsTextAction) => {
          if (
            metadata?.enabled === false ||
            !this.isLive() ||
            this.pipeline.semanticsOwner !== owner ||
            owner.getSemanticsNode(node.id) !== node ||
            node.isInvisible
          )
            return;
          if (this.deferredGeneration === generation) {
            this.deferTextAction?.(node, (current) => {
              // Motion may postpone coordinates, never admit a queued edit
              // against changed content, selection, privacy or editing owner.
              if (
                current.role !== 'text-field' ||
                current.textInputRevision !== result.textInputRevision ||
                current.textRevision !== result.textRevision ||
                current.textInputGeneration !== result.textInputGeneration ||
                current.value !== result.value ||
                current.readOnly !== result.readOnly ||
                current.obscured !== result.obscured
              )
                return;
              if (action.kind === 'set-text') current.textActions?.setText?.(action.text);
              else if (action.kind === 'set-selection')
                current.textActions?.setSelection?.({ anchor: action.anchor, focus: action.focus });
              else current.textActions?.scrollRange?.(action.start, action.end, action.alignToTop);
            });
            return;
          }
          if (this.generation !== generation) return;
          const type =
              action.kind === 'set-text'
                ? SemanticsAction.setText
                : action.kind === 'set-selection'
                  ? SemanticsAction.setSelection
                  : SemanticsAction.showOnScreen,
            current = node.getSemanticsData();
          if (
            current.flagsCollection.isHidden ||
            current.flagsCollection.isEnabled === Tristate.isFalse ||
            !current.hasAction(type)
          )
            return;
          owner.performAction(
            node.id,
            type,
            action.kind === 'set-text'
              ? action.text
              : action.kind === 'set-selection'
                ? new Map([
                    ['base', action.anchor],
                    ['extent', action.focus],
                  ])
                : Object.freeze({
                    start: action.start,
                    end: action.end,
                    alignToTop: action.alignToTop,
                  }),
          );
        };
        const textActions: Mutable<NonNullable<HostNode['textActions']>> = {};
        if (data.hasAction(SemanticsAction.setText))
          textActions.setText = (text) => performText({ kind: 'set-text', text });
        if (data.hasAction(SemanticsAction.setSelection))
          textActions.setSelection = (selection) =>
            performText({ kind: 'set-selection', ...selection });
        if (metadata?.textActions?.scrollRange && data.hasAction(SemanticsAction.showOnScreen))
          textActions.scrollRange = (start, end, alignToTop) =>
            performText({ kind: 'scroll-range', start, end, alignToTop });
        if (textActions.setText || textActions.setSelection || textActions.scrollRange)
          result.textActions = textActions;
        if (metadata?.textInputRevision !== undefined)
          result.textInputRevision = metadata.textInputRevision;
        if (metadata?.textRevision !== undefined) result.textRevision = metadata.textRevision;
        if (metadata?.textInputGeneration !== undefined)
          result.textInputGeneration = metadata.textInputGeneration;
        result.readOnly = flags.isReadOnly;
        result.obscured = flags.isObscured;
        result.multiline = flags.isMultiline;
        if (data.textSelection?.isValid)
          result.textSelection = {
            anchor: data.textSelection.baseOffset,
            focus: data.textSelection.extentOffset,
          };
        if (editors.has(node)) result.editorGeometry = editors.get(node)!;
        if (metadata?.editorStyle) result.editorStyle = metadata.editorStyle;
      }
      if (geometry) result.textInputGeometry = geometry;
      if (flags.isSlider) result.isSlider = true;
      if (locale) result.locale = locale;
      if (direction) result.textDirection = direction;
      if (numericRange) result.numericRange = numericRange;
      const rangeAction = rangeActions.get(node) ?? metadata?.rangeActions;
      if (
        numericRange &&
        rangeAction &&
        (data.hasAction(SemanticsAction.increase) || data.hasAction(SemanticsAction.decrease))
      )
        result.rangeActions = {
          setValue: (value) => {
            if (
              !Number.isFinite(value) ||
              value < numericRange.min ||
              value > numericRange.max ||
              metadata?.enabled === false ||
              !this.isLive() ||
              this.pipeline.semanticsOwner !== owner ||
              owner.getSemanticsNode(node.id) !== node ||
              node.isInvisible
            )
              return;
            if (this.deferredGeneration === generation) {
              this.deferRangeAction?.(node, value, numericRange);
              return;
            }
            if (this.generation !== generation) return;
            const current = node.getSemanticsData();
            if (
              current.flagsCollection.isHidden ||
              current.flagsCollection.isEnabled === Tristate.isFalse ||
              (!current.hasAction(SemanticsAction.increase) &&
                !current.hasAction(SemanticsAction.decrease))
            )
              return;
            rangeAction.setValue(value);
          },
        };
      if (data.role !== SemanticsRole.none) result.sourceRole = data.role;
      if (data.minValue) result.minValue = data.minValue;
      if (data.maxValue) result.maxValue = data.maxValue;
      if (data.tooltip) result.tooltip = data.tooltip;
      if (data.identifier) result.semanticsIdentifier = data.identifier;
      if (flags.isLink) result.isLink = true;
      if (data.value || metadata?.value !== undefined) result.value = data.value;
      if (flags.isSelected !== Tristate.none)
        result.selected = flags.isSelected === Tristate.isTrue;
      if (flags.isChecked !== CheckedState.none) {
        result.checkable =
          flags.isInMutuallyExclusiveGroup && flags.isChecked !== CheckedState.mixed
            ? 'radio'
            : 'checkbox';
        if (flags.isChecked === CheckedState.mixed) result.checkedMixed = true;
        else result.checked = flags.isChecked === CheckedState.isTrue;
      }
      if (flags.isFocused !== Tristate.none) {
        result.focused = flags.isFocused === Tristate.isTrue;
        result.focusable = true;
      } else if (metadata?.focusable !== undefined) result.focusable = metadata.focusable;
      if (data.scrollPosition !== null) result.scrollPosition = data.scrollPosition;
      if (node.indexInParent !== null) result.indexInParent = node.indexInParent;
      if (data.tags !== null) result.tags = [...data.tags];
      else if (metadata?.tags) result.tags = metadata.tags;
      if (actions.activate) result.activate = actions.activate;
      if (hasActions) result.actions = actions;
      if (children.length) result.children = children;
      projectedCount++;
      return [result];
    };
    const raw = visit(rootNode, transform, rootClip, 0);
    record?.('semantics-snapshot', count);
    const nodes = freezeSemantics(raw);
    if (canRetain) {
      const byId = new Map(flattenSemantics(nodes).map((node) => [node.sourceNodeId, node]));
      for (const [source, entry] of entries) {
        const host = byId.get(source.id);
        if (host) entries.set(source, { ...entry, host });
      }
    }
    record?.('semantics-freeze', projectedCount);
    return {
      nodes,
      visited: count,
      commit: () => {
        if (!commit()) return false;
        if (canRetain)
          this.projection = {
            owner,
            root: rootNode,
            transform: captureTransform(transform),
            clip: rootClip,
            entries,
            editors: editorSources,
            snapshot: nodes,
            generation,
          };
        return true;
      },
    };
  }
}
