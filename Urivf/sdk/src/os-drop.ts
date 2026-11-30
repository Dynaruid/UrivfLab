// SPDX-License-Identifier: BSD-3-Clause
import { HitTestResult } from '@urivf/core/framework/gestures/hit-test';
import type { GestureBinding } from '@urivf/core/framework/gestures/binding';
import { RenderMetaData } from '@urivf/core/framework/rendering/meta-data';
import { HitTestBehavior } from '@urivf/core/framework/rendering/pointer-listener';
import { MetaData } from '@urivf/core/framework/widgets/basic';
import { StatefulWidget, State, Element } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import type { Key } from '@urivf/core/foundation/key';
import { Offset } from '@urivf/core/ui/offset';
import { deviceServicesFor } from './devices.ts';
import type { DroppedDeviceFile } from './devices.ts';

export type OsDropFormat = 'files' | 'text' | 'uri';
export interface OsDropData {
  readonly files: readonly DroppedDeviceFile[];
  readonly text?: string;
  readonly uris: readonly string[];
}
export type OsDropEvent =
  | {
      readonly kind: 'enter' | 'over';
      readonly position: Offset;
      readonly formats: readonly OsDropFormat[];
    }
  | { readonly kind: 'leave' }
  | { readonly kind: 'drop'; readonly position: Offset; readonly data: OsDropData };

export interface OsDropTargetOptions {
  readonly key?: Key;
  readonly child: Widget;
  readonly formats: readonly OsDropFormat[];
  readonly onEvent: (event: OsDropEvent) => void;
  readonly enabled?: boolean;
}

export interface OsDragData {
  readonly text?: string;
  readonly uris?: readonly (string | URL)[];
}

export interface OsDragSourceOptions {
  readonly key?: Key;
  readonly child: Widget;
  readonly data: OsDragData;
  readonly enabled?: boolean;
}

/** Offers text and HTTP(S) links to the OS when a mouse drag starts in this widget. */
export class OsDragSource extends StatefulWidget {
  constructor(readonly options: OsDragSourceOptions) {
    super(options.key);
  }
  override createState(): State<OsDragSource> {
    return new OsDragSourceState();
  }
}

class OsDragSourceState extends State<OsDragSource> {
  private sender: OsDragSender | undefined;
  override didChangeDependencies(): void {
    super.didChangeDependencies();
    const context = this.context;
    if (!(context instanceof Element)) return;
    const sender = deviceServicesFor(context.services)?.osDrag;
    if (sender === this.sender) return;
    this.sender?.detach(this);
    this.sender = sender;
    sender?.attach(this, context.owner.gestureBinding);
  }
  override build(): Widget {
    const { child, enabled } = this.widget.options;
    return enabled !== false && this.sender
      ? new MetaData(child, { metaData: this, behavior: HitTestBehavior.translucent })
      : child;
  }
  override dispose(): void {
    this.sender?.detach(this);
    super.dispose();
  }
}

/** @internal Selects an outbound drag region through the same hit test as input and OS drops. */
export class OsDragSender {
  private readonly targets = new Map<OsDragSourceState, GestureBinding>();
  private closed = false;

  attach(target: OsDragSourceState, gestures: GestureBinding): void {
    if (!this.closed) this.targets.set(target, gestures);
  }
  detach(target: OsDragSourceState): void {
    this.targets.delete(target);
  }
  close(): void {
    this.closed = true;
    this.targets.clear();
  }

  prepare(position: Offset): (() => OsDragData | undefined) | undefined {
    const hit = () => {
      for (const target of dragHitPath(this.targets, position))
        if (target.mounted && target.widget.options.enabled !== false) return target;
      return undefined;
    };
    const target = hit();
    if (target) return () => (hit() === target ? target.widget.options.data : undefined);
  }
}

function* dragHitPath<T>(targets: ReadonlyMap<T, GestureBinding>, position: Offset): Iterable<T> {
  const gestures = targets.values().next().value;
  if (!gestures) return;
  const result = new HitTestResult();
  gestures.hitTest(result, position);
  for (const entry of result.path) {
    if (entry.target instanceof RenderMetaData) {
      const target = entry.target.metaData as T;
      if (targets.has(target)) yield target;
    }
  }
}

/** Receives OS input through the owning View's normal hit path, including modal barriers. */
export class OsDropTarget extends StatefulWidget {
  constructor(readonly options: OsDropTargetOptions) {
    super(options.key);
  }
  override createState(): State<OsDropTarget> {
    return new OsDropTargetState();
  }
}

class OsDropTargetState extends State<OsDropTarget> {
  private receiver: OsDropReceiver | undefined;
  override didChangeDependencies(): void {
    super.didChangeDependencies();
    const context = this.context;
    if (!(context instanceof Element)) return;
    const receiver = deviceServicesFor(context.services)?.fileDrops;
    if (receiver === this.receiver) return;
    this.receiver?.detach(this);
    this.receiver = receiver;
    if (receiver) receiver.attach(this, context.owner.gestureBinding);
  }
  override build(): Widget {
    const { child, enabled } = this.widget.options;
    return enabled !== false && this.receiver
      ? new MetaData(child, { metaData: this, behavior: HitTestBehavior.translucent })
      : child;
  }
  override dispose(): void {
    this.receiver?.detach(this);
    super.dispose();
  }
}

/** @internal Shared routing for browser and native OS drop sources. */
export class OsDropReceiver {
  private readonly targets = new Map<OsDropTargetState, GestureBinding>();
  private active: OsDropTargetState | undefined;
  private closed = false;
  constructor(readonly formats: readonly OsDropFormat[]) {}

  attach(target: OsDropTargetState, gestures: GestureBinding): void {
    if (!this.closed) this.targets.set(target, gestures);
  }
  detach(target: OsDropTargetState): void {
    this.targets.delete(target);
    if (this.active === target) this.active = undefined;
  }
  leave(): void {
    const active = this.active;
    this.active = undefined;
    if (active?.mounted) active.widget.options.onEvent({ kind: 'leave' });
  }
  close(): void {
    this.closed = true;
    this.active = undefined;
    this.targets.clear();
  }
  dispatch(position: Offset, formats: readonly OsDropFormat[], data?: OsDropData): boolean {
    if (this.closed) return false;
    let target: OsDropTargetState | undefined;
    let accepted: readonly OsDropFormat[] = [];
    for (const candidate of dragHitPath(this.targets, position)) {
      const options = candidate.widget.options;
      if (options.enabled === false) continue;
      accepted = formats.filter((format) => options.formats.includes(format));
      if (!accepted.length) continue;
      target = candidate;
      break;
    }
    const same = this.active === target;
    if (!same) this.leave();
    if (!target?.mounted || this.closed) return false;
    if (data) {
      this.active = undefined;
      target.widget.options.onEvent({
        kind: 'drop',
        position,
        data: {
          files: accepted.includes('files') ? data.files : [],
          ...(accepted.includes('text') && data.text !== undefined ? { text: data.text } : {}),
          uris: accepted.includes('uri') ? data.uris : [],
        },
      });
      return accepted.includes('files');
    }
    this.active = target;
    target.widget.options.onEvent({ kind: same ? 'over' : 'enter', position, formats: accepted });
    return true;
  }
}
