// SPDX-License-Identifier: BSD-3-Clause
import type { BuildContext } from './framework.ts';
import { ContextMenuButtonItem, ContextMenuButtonType } from './context-menu-button-item.ts';
import type { Offset } from '../../ui/geometry.ts';
import type { ProcessTextAction, ProcessTextService } from '../../services/process-text.ts';

/** Asynchronous actions belong to the current toolbar and its selection. */
export class SelectionTextActions {
  private query: { text: string; available: boolean } | undefined;
  private processors: { service: ProcessTextService; actions: ProcessTextAction[] } | undefined;
  clear(): void {
    this.query = undefined;
    this.processors = undefined;
  }
  items(
    context: BuildContext,
    text: string,
    isCurrent: () => boolean,
    anchor: () => Offset,
    hide: () => void,
    refresh: () => void,
    replace?: (text: string) => void,
    service = context.services.nativeSelectionContextMenu?.textSelectionUi?.processText,
  ): ContextMenuButtonItem[] {
    const host = context.services.nativeSelectionContextMenu?.textSelectionUi?.textActions;
    if (!text.trim() || (!host && !service)) {
      this.clear();
      return [];
    }
    if (host && this.query?.text !== text) {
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
            ?.perform(action, text, point)
            .catch((error) => context.services.reportError?.(error));
        },
      });
    if (service && this.processors?.service !== service) {
      const processors = { service, actions: [] as ProcessTextAction[] };
      this.processors = processors;
      void service
        .queryTextActions()
        .then((actions) => {
          if (this.processors === processors && actions.length) {
            processors.actions = actions;
            refresh();
          }
        })
        .catch((error) => context.services.reportError?.(error));
    }
    const items = [
      ...(host && this.query?.available ? [item('lookUp')] : []),
      ...(host?.share ? [item('share')] : []),
    ];
    if (service && this.processors?.service === service) {
      for (const action of this.processors.actions) {
        items.push(
          new ContextMenuButtonItem({
            label: action.label,
            onPressed: () => {
              if (!isCurrent()) return;
              hide();
              void service
                .processTextAction(action.id, text, !replace)
                .then((result) => {
                  if (result !== null && replace && isCurrent()) replace(result);
                })
                .catch((error) => context.services.reportError?.(error));
            },
          }),
        );
      }
    }
    return items;
  }
}
