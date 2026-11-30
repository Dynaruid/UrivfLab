// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
// Index and animation lifetime follow Flutter widgets/animated_scroll_view.dart.
import { invariant } from '../../foundation/errors.ts';
import type { Key } from '../../foundation/key.ts';
import { AnimationController } from '../animation/animation-controller.ts';
import type { Animation } from '../animation/animation.ts';
import { kAlwaysCompleteAnimation } from '../animation/animations.ts';
import type { SliverGridDelegate } from '../rendering/sliver-grid.ts';
import { StatefulWidget } from './framework.ts';
import type { BuildContext, Widget } from './framework.ts';
import { ListView, GridView } from './scroll-view.ts';
import type { BoxScrollViewOptions } from './scroll-view.ts';
import { SliverGrid, SliverList } from './sliver.ts';
import { TickerProviderStateMixin } from './ticker-provider.ts';

export type AnimatedItemBuilder = (
  context: BuildContext,
  index: number,
  animation: Animation<number>,
) => Widget;
export type AnimatedRemovedItemBuilder = (
  context: BuildContext,
  animation: Animation<number>,
) => Widget;
interface AnimationOptions {
  readonly duration?: number;
}
const defaultDuration = 300;
const controllers = new WeakMap<AnimatedItemsController, AnimatedItemsState>();

/** The app changes its data immediately. The rendering slot is retained until its exit finishes. */
export class AnimatedItemsController {
  private get state(): AnimatedItemsState {
    const state = controllers.get(this);
    invariant(state, 'unattached-animated-items', 'Animated items need a mounted view');
    return state;
  }
  insertItem(index: number, { duration = defaultDuration }: AnimationOptions = {}): void {
    this.state.insert(index, duration);
  }
  insertAllItems(index: number, count: number, options?: AnimationOptions): void {
    invariant(
      Number.isSafeInteger(count) && count >= 0,
      'invalid-animated-count',
      'Invalid insertion count',
    );
    for (let offset = 0; offset < count; offset++) this.insertItem(index + offset, options);
  }
  removeItem(
    index: number,
    builder: AnimatedRemovedItemBuilder,
    { duration = defaultDuration }: AnimationOptions = {},
  ): void {
    this.state.remove(index, builder, duration);
  }
}

export interface AnimatedItemsOptions {
  readonly key?: Key | null;
  readonly itemBuilder: AnimatedItemBuilder;
  readonly initialItemCount?: number;
  readonly controller: AnimatedItemsController;
  readonly findChildIndexCallback?: (key: Key) => number | null;
}
export interface AnimatedGridOptions extends AnimatedItemsOptions {
  readonly gridDelegate: SliverGridDelegate;
}
type ScrollOptions = Omit<BoxScrollViewOptions, 'controller'> & {
  readonly scrollController?: BoxScrollViewOptions['controller'];
};

abstract class AnimatedItems extends StatefulWidget {
  constructor(
    readonly options: AnimatedItemsOptions,
    readonly kind: 'list' | 'grid' | 'sliverList' | 'sliverGrid',
    readonly scroll: ScrollOptions = {},
    readonly grid?: SliverGridDelegate,
  ) {
    super(options.key);
  }
  override createState(): AnimatedItemsState {
    return new AnimatedItemsState();
  }
}
export class AnimatedList extends AnimatedItems {
  constructor(options: AnimatedItemsOptions & ScrollOptions) {
    const {
      controller: _controller,
      itemBuilder: _itemBuilder,
      initialItemCount: _count,
      findChildIndexCallback: _lookup,
      ...view
    } = options;
    super(options, 'list', view);
  }
}
export class AnimatedGrid extends AnimatedItems {
  constructor(options: AnimatedGridOptions & ScrollOptions) {
    const {
      controller: _controller,
      itemBuilder: _itemBuilder,
      initialItemCount: _count,
      findChildIndexCallback: _lookup,
      gridDelegate,
      ...view
    } = options;
    super(options, 'grid', view, gridDelegate);
  }
}
export class SliverAnimatedList extends AnimatedItems {
  constructor(options: AnimatedItemsOptions) {
    super(options, 'sliverList');
  }
}
export class SliverAnimatedGrid extends AnimatedItems {
  constructor(options: AnimatedGridOptions) {
    super(options, 'sliverGrid', {}, options.gridDelegate);
  }
}

interface ActiveItem {
  index: number;
  readonly animation: AnimationController;
  readonly removed?: AnimatedRemovedItemBuilder;
}
class AnimatedItemsState extends TickerProviderStateMixin<AnimatedItems> {
  private count = 0;
  private readonly incoming = new Map<number, ActiveItem>();
  private readonly outgoing = new Map<number, ActiveItem>();
  override initState(): void {
    super.initState();
    const count = this.widget.options.initialItemCount ?? 0;
    invariant(
      Number.isSafeInteger(count) && count >= 0,
      'invalid-animated-count',
      'Invalid initial item count',
    );
    this.count = count;
    this.attachController(this.widget.options.controller);
  }
  private attachController(controller: AnimatedItemsController): void {
    invariant(
      !controllers.has(controller),
      'attached-animated-items',
      'Animated items controller already mounted',
    );
    controllers.set(controller, this);
  }
  override didUpdateWidget(old: AnimatedItems): void {
    super.didUpdateWidget(old);
    if (old.options.controller !== this.widget.options.controller) {
      this.attachController(this.widget.options.controller);
      controllers.delete(old.options.controller);
    }
  }
  private slot(index: number): number {
    let slot = index;
    for (const removed of [...this.outgoing.keys()].sort((a, b) => a - b)) {
      if (removed > slot) break;
      slot++;
    }
    return slot;
  }
  private index(slot: number): number {
    let index = slot;
    for (const removed of this.outgoing.keys()) if (removed < slot) index--;
    return index;
  }
  private shift(start: number, step: 1 | -1): void {
    for (const items of [this.incoming, this.outgoing]) {
      const affected = [...items.values()].filter((item) => item.index >= start);
      for (const item of affected) items.delete(item.index);
      for (const item of affected) {
        item.index += step;
        items.set(item.index, item);
      }
    }
  }
  private validate(index: number, limit: number, duration: number): void {
    invariant(
      Number.isSafeInteger(index) && index >= 0 && index < limit,
      'invalid-animated-index',
      'Animated item index is outside the current data',
    );
    invariant(
      Number.isFinite(duration) && duration >= 0,
      'invalid-animated-duration',
      'Invalid item duration',
    );
  }
  insert(index: number, duration: number): void {
    this.validate(index, this.count - this.outgoing.size + 1, duration);
    const slot = this.slot(index);
    const animation = new AnimationController({ vsync: this, duration });
    const item = { index: slot, animation };
    this.setState(() => {
      this.shift(slot, 1);
      this.incoming.set(slot, item);
      this.count++;
    });
    void animation.forward().then(() => {
      if (this.incoming.get(item.index) !== item) return;
      this.incoming.delete(item.index);
      animation.dispose();
    });
  }
  remove(index: number, builder: AnimatedRemovedItemBuilder, duration: number): void {
    this.validate(index, this.count - this.outgoing.size, duration);
    const slot = this.slot(index);
    const animation =
      this.incoming.get(slot)?.animation ??
      new AnimationController({ vsync: this, duration, value: 1 });
    this.incoming.delete(slot);
    const item = { index: slot, animation, removed: builder };
    this.setState(() => {
      this.outgoing.set(slot, item);
    });
    void animation.reverse().then(() => {
      if (!this.mounted || this.outgoing.get(item.index) !== item) return;
      animation.dispose();
      this.setState(() => {
        this.outgoing.delete(item.index);
        this.shift(item.index + 1, -1);
        this.count--;
      });
    });
  }
  override build(): Widget {
    const widget = this.widget;
    const { scrollController, ...scroll } = widget.scroll;
    const options = {
      itemCount: this.count,
      itemBuilder: (context: BuildContext, slot: number) => {
        const outgoing = this.outgoing.get(slot);
        return outgoing
          ? outgoing.removed!(context, outgoing.animation.view)
          : widget.options.itemBuilder(
              context,
              this.index(slot),
              this.incoming.get(slot)?.animation.view ?? kAlwaysCompleteAnimation,
            );
      },
      findChildIndexCallback: widget.options.findChildIndexCallback
        ? (key: Key) => {
            const index = widget.options.findChildIndexCallback!(key);
            return index === null ? null : this.slot(index);
          }
        : null,
    };
    switch (widget.kind) {
      case 'list':
        return ListView.builder({ ...scroll, controller: scrollController ?? null, ...options });
      case 'grid':
        return GridView.builder({
          ...scroll,
          controller: scrollController ?? null,
          gridDelegate: widget.grid!,
          ...options,
        });
      case 'sliverList':
        return SliverList.builder(options);
      case 'sliverGrid':
        return SliverGrid.builder({ ...options, gridDelegate: widget.grid! });
    }
  }
  override dispose(): void {
    controllers.delete(this.widget.options.controller);
    for (const item of [...this.incoming.values(), ...this.outgoing.values()])
      item.animation.dispose();
    this.incoming.clear();
    this.outgoing.clear();
    super.dispose();
  }
}
