// SPDX-License-Identifier: BSD-3-Clause
import { ChangeNotifier } from '../../foundation/notifier.ts';
import type { Key } from '../../foundation/key.ts';
import { KeyDownEvent } from '../../services/hardware-keyboard.ts';
import { Focus } from './focus-scope.ts';
import { StatefulWidget, State } from './framework.ts';
import type { Widget } from './framework.ts';

/** Bounded value history. The caller provides snapshots for mutable values. */
export class UndoHistoryController<T> extends ChangeNotifier {
  private readonly snapshots: T[];
  private cursor = 0;
  constructor(
    initial: T,
    private readonly equals: (a: T, b: T) => boolean = Object.is,
    private readonly capacity = 100,
  ) {
    super();
    if (!Number.isSafeInteger(capacity) || capacity < 2 || capacity > 4096)
      throw new RangeError('Undo history requires between 2 and 4096 snapshots');
    this.snapshots = [initial];
  }
  get value(): T {
    return this.snapshots[this.cursor]!;
  }
  get canUndo(): boolean {
    return this.cursor > 0;
  }
  get canRedo(): boolean {
    return this.cursor + 1 < this.snapshots.length;
  }
  record(value: T): void {
    this.ensureAlive();
    if (this.equals(this.value, value)) return;
    this.snapshots.splice(this.cursor + 1, this.snapshots.length, value);
    if (this.snapshots.length > this.capacity) this.snapshots.shift();
    this.cursor = this.snapshots.length - 1;
    this.notifyListeners();
  }
  undo(): boolean {
    this.ensureAlive();
    if (!this.canUndo) return false;
    this.cursor--;
    this.notifyListeners();
    return true;
  }
  redo(): boolean {
    this.ensureAlive();
    if (!this.canRedo) return false;
    this.cursor++;
    this.notifyListeners();
    return true;
  }
}

export interface UndoHistoryOptions<T> {
  readonly key?: Key | null;
  readonly controller: UndoHistoryController<T>;
  readonly child: Widget;
  readonly autofocus?: boolean;
}
/** System undo shortcuts bubble after the focused editor or other child handles its own shortcuts. */
export class UndoHistory<T> extends StatefulWidget {
  constructor(readonly options: UndoHistoryOptions<T>) {
    super(options.key);
  }
  override createState(): State<UndoHistory<T>> {
    return new UndoHistoryState();
  }
}
class UndoHistoryState<T> extends State<UndoHistory<T>> {
  override build(): Widget {
    const { controller, child, autofocus } = this.widget.options;
    return new Focus(child, {
      ...(autofocus === undefined ? {} : { autofocus }),
      onKeyEvent: (_node, event) => {
        if (!(event instanceof KeyDownEvent)) return 'ignored';
        const keyboard = this.context.services.platformServices?.keyboard;
        if (
          !keyboard ||
          !(keyboard.isControlPressed || keyboard.isMetaPressed) ||
          keyboard.isAltPressed
        )
          return 'ignored';
        const key = event.key.toLowerCase();
        const handled =
          key === 'z'
            ? keyboard.isShiftPressed
              ? controller.redo()
              : controller.undo()
            : key === 'y' && !keyboard.isShiftPressed && controller.redo();
        return handled ? 'handled' : 'ignored';
      },
    });
  }
}
