// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import { after } from 'node:test';
import { webTaffySession } from '@urivf/core/hosting/taffy-web';

const module = new WebAssembly.Module(
  fs.readFileSync(new URL(import.meta.resolve('@urivf/core/hosting/taffy.wasm'))),
);
export function testLayoutSession() {
  const view = webTaffySession(module);
  after(() => view.close());
  return view;
}
