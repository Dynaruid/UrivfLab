// SPDX-License-Identifier: BSD-3-Clause
// Tells the lists of a page from everything else that takes a vertical drag. A mobile browser may
// move its toolbar only with the former.
import type { GestureArenaMember } from '../gestures/arena.ts';
import { VerticalDragGestureRecognizer } from '../gestures/monodrag.ts';
import { InheritedWidget } from './framework.ts';
import { isInsertedEntry } from './overlay.ts';
import { ScrollableState } from './scrollable.ts';

/** A route. Something below shows around one that is not opaque. */
export abstract class PageLayer extends InheritedWidget {
  abstract readonly opaque: boolean;
}

/** Whether the winner of a contact is a list that can move and belongs to a page as a whole. */
export function isPageScroll(member: GestureArenaMember | null): boolean {
  if (!(member instanceof VerticalDragGestureRecognizer)) return false;
  const list = member.debugOwner;
  if (!(list instanceof ScrollableState) || !list.mounted || !list.scrollsPage) return false;
  let covers = true;
  list.context.visitAncestorElements(({ widget }) => {
    // The entry of a route is an inserted one too, but the route is met first.
    covers = widget instanceof PageLayer ? widget.opaque : !isInsertedEntry(widget);
    return covers && !(widget instanceof PageLayer);
  });
  return covers;
}
