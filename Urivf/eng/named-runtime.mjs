// SPDX-License-Identifier: BSD-3-Clause
// node Urivf/eng/named-runtime.mjs <directory> [--renderer femtovg|graphite] [--apps <app>,<app>]
//
// Copies the built Web samples into `<directory>/urivf-<app>` with a renderer module that
// keeps the names of its functions, so that a CPU profile names them instead of
// `wasm-function[857]`. `node Urivf/tests/femtovg-apps.browser.mjs frames <scene> --against
// <directory> --top 60` then measures that copy as its `before` rows.
//
// The module is bound from what Cargo last compiled for the renderer, which must be the build
// the samples hold: the script wasm-bindgen writes beside it is compared with theirs. Nothing
// of the packages or of the samples themselves changes.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '@urivf/tooling-contracts/node-files';
import { femtovgRuntime, graphiteRuntime } from '@urivf/tooling-contracts/web-runtime';
import { bindModule } from './rust-wasm.mjs';
import { workspaceRoot } from './sdk-lock.mjs';

const option = (name) => process.argv[process.argv.indexOf(name) + 1 || -1];
const directory = process.argv[2];
if (!directory || directory.startsWith('--'))
  throw Error('Pass the directory the named samples go to');
const renderers = {
  femtovg: { runtime: femtovgRuntime, crate: 'urivf_femtovg_web', name: 'femtovg-web' },
  graphite: { runtime: graphiteRuntime, crate: 'urivf_graphite_web', name: 'graphite-web' },
};
const renderer = option('--renderer') ?? 'femtovg';
if (!Object.hasOwn(renderers, renderer)) throw Error('Choose ' + Object.keys(renderers));
const { runtime, crate, name } = renderers[renderer];
const [script, wasm] = runtime.files;
const engine = path.join(workspaceRoot, 'Urivf/engine', name);
const root = path.resolve(directory);
fs.mkdirSync(root, { recursive: true });
const bound = path.join(root, 'named-' + renderer);
fs.rmSync(bound, { recursive: true, force: true });
bindModule({ engine, crate, name, files: runtime.files, output: bound, names: true });
try {
  for (const app of (option('--apps') ?? 'cupertino-app-2,testbed-app-3').split(',')) {
    const built = path.join(workspaceRoot, 'sample/urivf-' + app, '.urivf/web');
    if (!fs.existsSync(path.join(built, 'index.html')))
      throw Error('No built Web sample in ' + built);
    const copy = path.join(root, 'urivf-' + app);
    fs.rmSync(copy, { recursive: true, force: true });
    fs.cpSync(built, copy, { recursive: true });
    const served = path.join(copy, 'runtime', renderer);
    if (sha256(path.join(served, script)) !== sha256(path.join(bound, script)))
      throw Error(
        'The sample holds another build of ' + name + ': build the SDK and the sample again',
      );
    fs.copyFileSync(path.join(bound, wasm), path.join(served, wasm));
    // The compressed copy is of the module without names.
    fs.rmSync(path.join(served, wasm + '.gz'), { force: true });
    const manifestPath = path.join(served, runtime.manifest);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.files.find((file) => file.id === wasm).sha256 = sha256(path.join(served, wasm));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    console.log(copy);
  }
} finally {
  fs.rmSync(bound, { recursive: true, force: true });
}
