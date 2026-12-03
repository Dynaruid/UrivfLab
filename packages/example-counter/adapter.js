// SPDX-License-Identifier: BSD-3-Clause
import { definePlatformPlugin } from '@urivf/sdk/platform-plugin';
import { counter, identity } from './index.js';

function counterAdapter(host) {
  let listener;
  return {
    methods: {
      async increment(input, signal) {
        const result = await counter.increment(input, host.invokeBackend);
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
