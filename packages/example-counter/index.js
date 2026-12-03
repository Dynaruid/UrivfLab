// SPDX-License-Identifier: BSD-3-Clause
import { createPlatformPluginClient } from '@urivf/sdk/platform-plugin';
export { commands as counter } from './urivf/bindings/index.js';
export const identity = { id: 'example.counter', version: '1.0.0' };
export const examplePlugin = createPlatformPluginClient(identity);
