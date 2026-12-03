import type { BinaryMessenger } from '@urivf/core/services/binary-messenger';
import type { PluginMethod, PluginClient } from '@urivf/sdk/platform-plugin';
import { commands as counter } from './urivf/bindings/index.js';
export { counter };
type IncrementResult = Awaited<ReturnType<typeof counter.increment>>;
export declare const identity: { readonly id: 'example.counter'; readonly version: '1.0.0' };
export declare const examplePlugin: {
  connect(context: {
    readonly binaryMessenger?: BinaryMessenger;
  }): PluginClient<
    { increment: PluginMethod<Parameters<typeof counter.increment>[0], IncrementResult> },
    IncrementResult
  >;
};
