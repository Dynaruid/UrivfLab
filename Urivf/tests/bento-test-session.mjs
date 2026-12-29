// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import { after } from 'node:test';
import { webBentoSession } from '@urivf/core/hosting/bento-web';

const module = new WebAssembly.Module(
  fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/bento.wasm'))),
);
export function testLayoutSession() {
  const view = webBentoSession(module);
  after(() => view.close());
  return view;
}
