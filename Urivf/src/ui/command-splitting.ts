// SPDX-License-Identifier: BSD-3-Clause
// One wire frame or picture holds a bounded number of records. A longer recording is the same
// drawing as several pictures drawn in order.
import { invariant } from '../foundation/errors.ts';
import { freezePaintCommand, paintCommandRecordCount } from './frame.ts';
import { multiply } from './geometry.ts';
import type { TransformMatrix } from './geometry.ts';
import type { PaintCommand } from './types.ts';

export const saveCommand = freezePaintCommand({ op: 'save' });
export const restoreCommand = freezePaintCommand({ op: 'restore' });
/** Records that a picture needs to close over its own state. */
export const pictureScopeRecords = 2;

export function opensScope(command: PaintCommand): boolean {
  return command.op === 'save' || command.op === 'saveLayer' || command.op === 'saveBackdropFilter';
}
/** Changes the transform or clip for the commands that follow in the same scope. */
export function changesState(command: PaintCommand): boolean {
  switch (command.op) {
    case 'transform':
    case 'clip':
    case 'clipRect':
    case 'clipRRect':
    case 'clipPath':
      return true;
    default:
      return false;
  }
}

/** A picture restores the state it changed. This is the state that commands recorded after it
 * in the same scope still expect. */
export class PictureState {
  private readonly commands: PaintCommand[] = [];
  get changed(): boolean {
    return this.commands.length > 0;
  }
  add(command: PaintCommand): void {
    if (command.op !== 'transform') {
      this.commands.push(command);
      return;
    }
    // Retained layers replace a moved transform by its identity. The one inside the picture
    // cannot be replaced, so this one is always a separate command.
    const last = this.commands.at(-1),
      previous = last?.op === 'transform' ? last : undefined;
    if (previous) this.commands.pop();
    this.commands.push(
      freezePaintCommand({
        op: 'transform',
        matrix: previous
          ? multiply(previous.matrix as TransformMatrix, command.matrix as TransformMatrix)
          : command.matrix,
      }),
    );
  }
  take(): PaintCommand[] {
    return this.commands.splice(0);
  }
}

/**
 * Shorten a balanced recording to at most `limit` records. `picture` records a balanced range,
 * itself within the limit, and returns the command that draws it.
 */
export function splitPaintCommands(
  commands: readonly PaintCommand[],
  limit: number,
  picture: (commands: readonly PaintCommand[]) => PaintCommand,
): readonly PaintCommand[] {
  const ends = new Map<number, number>(),
    opened: number[] = [],
    records = [0];
  commands.forEach((command, index) => {
    records.push(records[index]! + paintCommandRecordCount(command));
    if (opensScope(command)) opened.push(index);
    else if (command.op === 'restore') {
      const start = opened.pop();
      invariant(start !== undefined, 'unbalanced-save', 'restore without save');
      ends.set(start, index);
    }
  });
  invariant(opened.length === 0, 'unbalanced-save', 'unclosed save');

  type Item = { readonly commands: readonly PaintCommand[]; readonly records: number };
  /** Items of one scope, in order. A scope that is too long is shortened first. */
  const scope = (from: number, to: number, allowed: number): readonly PaintCommand[] => {
    if (records[to]! - records[from]! <= allowed) return commands.slice(from, to);
    const items: Item[] = [];
    for (let index = from; index < to; index++) {
      const start = index,
        end = ends.get(index) ?? index,
        size = records[end + 1]! - records[start]!,
        longest = limit - pictureScopeRecords;
      index = end;
      if (end === start || size <= longest)
        items.push({ commands: commands.slice(start, end + 1), records: size });
      else {
        const edges = records[start + 1]! - records[start]! + 1,
          inside = scope(start + 1, end, longest - edges);
        items.push({
          commands: [commands[start]!, ...inside, commands[end]!],
          records: edges + total(inside),
        });
      }
    }
    return shorten(items, allowed);
  };
  const total = (values: readonly PaintCommand[]): number =>
    values.reduce((sum, command) => sum + paintCommandRecordCount(command), 0);
  const shorten = (items: readonly Item[], allowed: number): readonly PaintCommand[] => {
    const result: PaintCommand[] = [],
      state = new PictureState();
    let pending: PaintCommand[] = [],
      size = 0,
      draws = false;
    const flush = () => {
      if (draws)
        result.push(picture(state.changed ? [saveCommand, ...pending, restoreCommand] : pending));
      pending = [];
      size = 0;
      draws = false;
    };
    for (const item of items) {
      if (size > 0 && size + item.records + pictureScopeRecords > limit) {
        flush();
        result.push(...state.take());
      }
      pending.push(...item.commands);
      size += item.records;
      const [only] = item.commands;
      if (item.commands.length === 1 && changesState(only!)) state.add(only!);
      else draws = true;
    }
    // Nothing follows in this scope, so the state after the last picture is not needed.
    flush();
    const length = total(result);
    if (length <= allowed) return result;
    invariant(
      length < items.reduce((sum, item) => sum + item.records, 0),
      'oversize',
      'Paint recording has too much state to divide',
    );
    return shorten(
      result.map((command) => ({
        commands: [command],
        records: paintCommandRecordCount(command),
      })),
      allowed,
    );
  };
  return scope(0, commands.length, limit);
}
