// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { generateBindings } from '../sdk/bindings/generate.mjs';
import { workspaceRoot } from './sdk-lock.mjs';

const read = (directory) =>
  JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
export const workspacePackages = new Map(
  read(workspaceRoot).workspaces.map((relative) => {
    const directory = path.join(workspaceRoot, relative);
    const manifest = read(directory);
    return [manifest.name, { directory, manifest }];
  }),
);

export function workspaceBindings({ directory, manifest }, check = false) {
  const feature = manifest.urivf;
  if (feature?.schema !== 'urivf.package/v1') return;
  const manifests = new Set(
    [feature.shared, ...Object.values(feature.targets ?? {})]
      .map((implementation) => implementation?.crate)
      .filter((crate) => crate?.kind === 'registry')
      .map((crate) => crate.manifest),
  );
  for (const file of manifests)
    generateBindings(path.dirname(path.resolve(directory, file)), { optional: true, check });
}

// Visit local dependencies before consumers for both SDK compilation and sample supply.
export function workspaceDependencies(names) {
  const ordered = new Set();
  const visited = new Set();
  function visit(name) {
    const pkg = workspacePackages.get(name);
    if (!pkg || visited.has(name)) return;
    visited.add(name);
    for (const dependency of Object.keys({
      ...pkg.manifest.dependencies,
      ...pkg.manifest.peerDependencies,
    }))
      visit(dependency);
    ordered.add(name);
  }
  for (const name of names) visit(name);
  return ordered;
}
