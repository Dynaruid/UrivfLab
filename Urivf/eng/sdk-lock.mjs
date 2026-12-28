// SPDX-License-Identifier: BSD-3-Clause
import path from 'node:path';
import { withPublicationLock } from '../sdk/tooling/cli/src/publication.mjs';
import { canonicalPath } from '../sdk/tooling/contracts/src/node-files.mjs';

/**
 * Every path of a build starts here. npm starts a script under the spelling of the shell, `c:\`
 * or `C:\`, and a path that kept it would give Cargo and the cache keys another place to build.
 */
export const workspaceRoot = canonicalPath(path.resolve(import.meta.dirname, '../..'));
export const withSdkLock = (action) =>
  withPublicationLock(path.join(workspaceRoot, 'Urivf', '.cache', 'sdk-publication'), action);
