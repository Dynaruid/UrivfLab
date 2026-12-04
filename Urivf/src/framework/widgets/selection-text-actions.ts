// SPDX-License-Identifier: BSD-3-Clause
import type { BuildContext } from './framework.ts';
import { ContextMenuButtonItem, ContextMenuButtonType } from './context-menu-button-item.ts';
import type { Offset } from '../../ui/geometry.ts';

/** Dictionary availability is scoped to the owner's current toolbar and selected text. */
export class SelectionTextActions {
  private query: { text: string; available: boolean } | undefined;
  clear(): void {
    this.query = undefined;
  }
  items(
    context: BuildContext,
    text: string,
    isCurrent: () => boolean,
    anchor: () => Offset,
    hide: () => void,
    refresh: () => void,
  ): ContextMenuButtonItem[] {
    const host = context.services.nativeSelectionContextMenu?.textSelectionUi?.textActions;
    if (!host || !text.trim()) {
      this.clear();
      return [];
    }
    if (this.query?.text !== text) {
      const query = { text, available: false };
      this.query = query;
      void host
        .hasDefinition(text)
        .then((available) => {
          if (available && this.query === query) {
            query.available = true;
            refresh();
          }
        })
        .catch((error) => context.services.reportError?.(error));
    }
    const item = (action: 'lookUp' | 'share') =>
      new ContextMenuButtonItem({
        type: ContextMenuButtonType[action],
        onPressed: () => {
          if (!isCurrent()) return;
          const point = anchor();
          hide();
          void host
            .perform(action, text, point)
            .catch((error) => context.services.reportError?.(error));
        },
      });
    return [
      ...(this.query.available ? [item('lookUp')] : []),
      ...(host.share ? [item('share')] : []),
    ];
  }
}
