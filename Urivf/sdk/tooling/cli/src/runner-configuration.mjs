// SPDX-License-Identifier: BSD-3-Clause
import { platforms } from './tauri-platforms.mjs';
import { prepareFrontend } from './web-runner.mjs';

export async function configureRunner({ app, target = 'web' }) {
  if (!['web', ...platforms].includes(target))
    throw new Error('Choose web or a supported native OS');
  return prepareFrontend(app, target === 'web' ? 'web' : 'native');
}
