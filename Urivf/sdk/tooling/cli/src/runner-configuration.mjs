// SPDX-License-Identifier: BSD-3-Clause
import { withPublicationLock } from './publication.mjs';
import { platforms } from './tauri-platforms.mjs';
import { prepareFrontend } from './web-runner.mjs';

export async function configureRunner({ app, target = 'web' }) {
  if (!['web', ...platforms].includes(target))
    throw new Error('Choose web or a supported native OS');
  const { signal } = new AbortController();
  return withPublicationLock(app, () =>
    prepareFrontend(app, target === 'web' ? 'web' : 'native', signal),
  );
}
