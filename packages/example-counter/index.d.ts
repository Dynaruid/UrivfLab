import type { BinaryMessenger } from '@urivf/core/services/binary-messenger';
import type { PluginMethod, PluginClient } from '@urivf/sdk/platform-plugin';
export declare const identity: { readonly id: 'example.counter'; readonly version: '1.0.0' };
export declare const examplePlugin: {
  connect(context: {
    readonly binaryMessenger?: BinaryMessenger;
  }): PluginClient<{ increment: PluginMethod<number, number> }, number>;
};
