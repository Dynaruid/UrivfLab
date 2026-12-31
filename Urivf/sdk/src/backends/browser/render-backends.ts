// SPDX-License-Identifier: BSD-3-Clause
import type { WebBackendModule } from './render-backend.ts';
import type { WebRenderChoice } from './render-selection.ts';

/**
 * Imports the backend module of a selected profile, and no other. This is the one place the
 * SDK names its renderers, and it names them only by dynamic import: a view fetches neither
 * the code nor the runtime of a renderer its profile does not use.
 */
export function importWebBackend(choice: WebRenderChoice): Promise<WebBackendModule> {
  switch (choice.profile.identity.renderer) {
    case 'palettev-wgpu':
      return import('./palettev/backend.ts');
    case 'skia-graphite':
      return import('./graphite/backend.ts');
    default:
      return import('./ganesh/backend.ts');
  }
}
