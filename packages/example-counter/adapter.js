// SPDX-License-Identifier: BSD-3-Clause
import { definePlatformPlugin } from '@urivf/sdk/platform-plugin';
import { identity } from './index.js';

function counterAdapter(host) {
  let listener;
  return {
    methods: {
      async increment(input, signal) {
        if (!Number.isSafeInteger(input)) throw new RangeError('Expected a bounded integer');
        const result = await host.invokeBackend('example.counter.increment', input);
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

export default definePlatformPlugin(
  { ...identity, targets: ['web', 'native'] },
  { web: counterAdapter, native: counterAdapter },
);
