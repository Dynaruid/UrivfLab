// SPDX-License-Identifier: BSD-3-Clause
// The built modules of the renderers that ship as Wasm, started in Node. No GPU is here, so tests
// reach what a view holds apart from its surfaces: text, image codecs, the image store and path
// queries. A case declared with `engineTest` runs on each renderer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { bindFemtovgModule } from '@urivf/femtovg-web/loader';
import { startGraphite } from '@urivf/graphite-web/loader';
import { femtovg, femtovgBackend } from '../sdk/dist/backends/browser/femtovg/backend.js';
import { graphite, graphiteBackend } from '../sdk/dist/backends/browser/graphite/backend.js';

/** Starts the module of `folder` once per process. */
function starter(folder, name, bind) {
  const runtime = new URL('../engine/' + folder, import.meta.url);
  let started;
  return () =>
    (started ??= (async () => {
      const module = await import(new URL(name + '.mjs', runtime).href);
      await module.default({
        module_or_path: fs.readFileSync(new URL(name + '.wasm', runtime)),
      });
      const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', runtime), 'utf8'));
      return bind(module, manifest, 'node');
    })());
}
export const femtovgRuntime = starter(
  'femtovg-web/dist/runtime/',
  'femtovg-web',
  bindFemtovgModule,
);

/** Starts the Graphite runtime of the files the package build assembled, once per process. */
export const graphiteRuntime = (() => {
  const runtime = new URL('../engine/graphite-web/runtime/', import.meta.url);
  let started;
  return () =>
    (started ??= startGraphite(
      {
        root: runtime,
        manifest: JSON.parse(fs.readFileSync(new URL('manifest.json', runtime), 'utf8')),
        identity: 'node',
        bytes: (id) => new Uint8Array(fs.readFileSync(new URL(id, runtime))),
      },
      // Node imports no script from memory.
      (id) => import(new URL(id, runtime).href),
    ));
})();

/** Why the Graphite cases cannot run: its runtime is assembled only when it is asked for. */
export const graphiteMissing =
  !fs.existsSync(new URL('../engine/graphite-web/runtime/manifest.json', import.meta.url)) &&
  'the Graphite runtime is not built; run npm run build --workspace @urivf/graphite-web';

const noDisplay = async () => assert.fail('no display opens here');
export const engines = Object.freeze([
  {
    engine: femtovg,
    errorName: 'FemtovgError',
    runtime: femtovgRuntime,
    skip: false,
    /** The APIs it draws with, and the profile that names each. */
    profiles: { webgpu: 'femtovg-webgpu', webgl2: 'femtovg-webgl2' },
    backend: (options, api = 'webgpu') => femtovgBackend(api, noDisplay, options),
  },
  {
    engine: graphite,
    errorName: 'GraphiteError',
    runtime: graphiteRuntime,
    skip: graphiteMissing,
    profiles: { webgpu: 'graphite-webgpu' },
    backend: (options) => graphiteBackend(noDisplay, options),
  },
]);

/**
 * Declares `body(t, renderer)` once for each of `engines`. A case that says it starts no module
 * runs on every machine.
 */
export function engineTest(name, body, { startsModule = true } = {}) {
  for (const renderer of engines)
    test(`${renderer.engine.name}: ${name}`, { skip: startsModule && renderer.skip }, (t) =>
      body(t, renderer),
    );
}

/** A test image of `Urivf/tests/images`. */
export const testImage = (name) =>
  new Uint8Array(fs.readFileSync(new URL('images/' + name, import.meta.url)));
