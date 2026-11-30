// SPDX-License-Identifier: BSD-3-Clause
import type { Disposable } from '../../foundation/disposable.ts';
import type { AppLifecycleState, ServicesBinding } from '../../services/binding.ts';

export interface AppLifecycleListenerOptions {
  readonly onStateChange?: (state: AppLifecycleState) => void;
  readonly onResume?: () => void;
  readonly onInactive?: () => void;
  readonly onHide?: () => void;
  readonly onPause?: () => void;
  readonly onDetach?: () => void;
}

/** Observes the lifecycle owned by one application messenger. */
export class AppLifecycleListener implements Disposable {
  private readonly subscription: Disposable;
  constructor(binding: ServicesBinding, options: AppLifecycleListenerOptions) {
    this.subscription = binding.addObserver({
      didChangeAppLifecycleState(state) {
        const listener = {
          resumed: options.onResume,
          inactive: options.onInactive,
          hidden: options.onHide,
          paused: options.onPause,
          detached: options.onDetach,
        }[state];
        listener?.();
        options.onStateChange?.(state);
      },
    });
  }
  dispose(): void {
    this.subscription.dispose();
  }
}
