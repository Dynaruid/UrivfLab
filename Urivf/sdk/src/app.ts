// SPDX-License-Identifier: BSD-3-Clause
import { widgetApplication } from '@urivf/core/framework/widgets/root';
import type { WidgetApplicationOptions } from '@urivf/core/framework/widgets/root';
import type { ApplicationDefinition } from '@urivf/core/hosting/runtime';
import { bindAppPlugins } from './platform-plugin.ts';
import type { AppPlugin } from './platform-plugin.ts';

/** One Source Widget/Element/RenderObject pipeline per View. The selected backend consumes drawing. */
export type AppDefinition = WidgetApplicationOptions & {
  readonly startup?: ApplicationDefinition['startup'];
  readonly restoration?: ApplicationDefinition['restoration'];
  readonly plugins?: readonly AppPlugin[];
};
export type App = ApplicationDefinition;
export function defineApp(options: AppDefinition): App {
  const allowed = new Set([
    'id',
    'background',
    'assets',
    'defaultFont',
    'accessibilityEnabled',
    'semanticsUpdateInterval',
    'createRoot',
    'startup',
    'restoration',
    'plugins',
  ]);
  if (Object.keys(options).some((key) => !allowed.has(key)))
    throw Error('Unknown Source application option');
  if (typeof options.createRoot !== 'function')
    throw Error('Source applications require a synchronous createRoot callback');
  const restoration = options.restoration;
  if (
    restoration &&
    (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(restoration.id) ||
      (restoration.scope !== undefined &&
        restoration.scope !== 'application' &&
        restoration.scope !== 'window'))
  )
    throw new Error('Invalid app restoration scope');
  const definition = {
    ...widgetApplication(options),
    ...(options.startup ? { startup: options.startup } : {}),
    ...(restoration ? { restoration: Object.freeze({ ...restoration }) } : {}),
  };
  if (options.plugins) bindAppPlugins(definition, options.plugins);
  return definition;
}
