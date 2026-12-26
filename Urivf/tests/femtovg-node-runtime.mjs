// SPDX-License-Identifier: BSD-3-Clause
// The built femtovg module, started in Node. No GPU is here, so tests reach what a view holds
// apart from its surfaces: image codecs, the image store and path queries.
import fs from 'node:fs';
import { bindFemtovgModule } from '@urivf/femtovg-web/loader';

const runtime = new URL('../engine/femtovg-web/dist/runtime/', import.meta.url);
let started;

/** The runtime of the module, started once per process. */
export function femtovgRuntime() {
  return (started ??= (async () => {
    const module = await import(new URL('femtovg-web.mjs', runtime).href);
    await module.default({ module_or_path: fs.readFileSync(new URL('femtovg-web.wasm', runtime)) });
    const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', runtime), 'utf8'));
    return bindFemtovgModule(module, manifest, 'node');
  })());
}

/** A test image of `Urivf/tests/images`. */
export const testImage = (name) =>
  new Uint8Array(fs.readFileSync(new URL('images/' + name, import.meta.url)));
