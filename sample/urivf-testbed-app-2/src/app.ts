// SPDX-License-Identifier: BSD-3-Clause
import type { ApplicationDefinition } from '@urivf/core/hosting/runtime';
import { defineApp } from '@urivf/sdk/app';
import { ComponentsGallery } from './gallery.ts';
export interface ApplicationState {
  readonly initialText: string;
}
export interface ApplicationOptions {
  readonly accessibilityEnabled?: boolean;
}
export function createApplicationState(): ApplicationState {
  return { initialText: '안녕하세요, Urivf!' };
}
export function defineApplication(
  state: ApplicationState,
  options: ApplicationOptions = {},
): ApplicationDefinition {
  return defineApp({
    id: 'urivf.components-gallery',
    defaultFont: 'sample-font',
    accessibilityEnabled: options.accessibilityEnabled ?? true,
    semanticsUpdateInterval: 300,
    createRoot: () => new ComponentsGallery(state.initialText),
  });
}

export function main(
  state: ApplicationState = createApplicationState(),
  options: ApplicationOptions = {},
): { state: ApplicationState; definition: ApplicationDefinition } {
  return { state, definition: defineApplication(state, options) };
}
