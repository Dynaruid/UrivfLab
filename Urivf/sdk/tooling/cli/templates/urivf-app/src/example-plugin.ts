// SPDX-License-Identifier: BSD-3-Clause
import { definePlatformPlugin } from '@urivf/sdk/platform-plugin';
import type { PluginAdapter, PluginMethod } from '@urivf/sdk/platform-plugin';

type Methods = { increment: PluginMethod<number, number> };
function adapter(
  increment: (input: number) => number | Promise<number>,
): PluginAdapter<Methods, number> {
  let listener: ((value: number) => void) | undefined;
  return {
    methods: {
      async increment(input, signal) {
        if (!Number.isSafeInteger(input) || !Number.isSafeInteger(input * 2 + 1))
          throw new RangeError('Expected a bounded integer');
        const result = await increment(input);
        signal.throwIfAborted();
        listener?.(result);
        return result;
      },
    },
    watch(emit) {
      listener = emit;
      return {
        dispose() {
          if (listener === emit) listener = undefined;
        },
      };
    },
  };
}
export const examplePlugin = definePlatformPlugin<Methods, number>(
  { id: 'example.counter', version: '1.0.0', targets: ['web', 'tauri'] },
  {
    web: () => adapter((input) => input * 2 + 1),
    tauri: (host) =>
      adapter(async (input) => {
        const result = await host.invokeNative('app.example', input);
        if (typeof result !== 'number' || !Number.isSafeInteger(result))
          throw new TypeError('Invalid native plugin result');
        return result;
      }),
  },
);
