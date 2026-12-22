// SPDX-License-Identifier: BSD-3-Clause
import { FlutterErrorDetails } from '../foundation/assertions.ts';
import { FlutterError } from '../foundation/flutter-error.ts';
import { exceptionStack } from '../foundation/errors.ts';

/** Receives an error after its owner recovered from it. The view keeps running. */
export type RecoveredErrorListener = (details: FlutterErrorDetails) => void;

/**
 * The one reporter of a view for errors that do not end it. `FlutterError.onError` records
 * each error first, then the app's listener sees the same details. An error thrown by the
 * listener is recorded too: a report must not turn a recovered error into a fatal one.
 */
export function recoveredErrorReporter(
  listener?: RecoveredErrorListener,
  library = 'urivf hosting',
): (error: unknown) => void {
  const capture = (error: unknown) =>
    error instanceof FlutterErrorDetails
      ? error
      : new FlutterErrorDetails({ exception: error, stack: exceptionStack(error), library });
  return (error) => {
    const details = capture(error);
    FlutterError.reportError(details);
    if (!listener) return;
    try {
      listener(details);
    } catch (failure) {
      FlutterError.reportError(capture(failure));
    }
  };
}
