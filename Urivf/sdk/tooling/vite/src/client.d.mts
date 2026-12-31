import type { ComponentType } from 'react';
import type { WebApplicationOptions } from '@urivf/sdk/frontend/dom/application';

export interface FrontendProps {
  readonly options: Omit<
    WebApplicationOptions,
    'canvas' | 'input' | 'button' | 'replaceCanvas' | 'signal' | 'localeBoundary'
  >;
}
export function startFrontend(component: ComponentType<FrontendProps>): void;
/**
 * Load the app module and prepare CanvasKit concurrently at startup, with the palettev runtime
 * when the selected render profile uses it.
 */
export function startLazyFrontend(loadComponent: () => Promise<ComponentType<FrontendProps>>): void;
