// SPDX-License-Identifier: BSD-3-Clause
// Compiles the effects of this folder where a test needs them, so none is kept as a file.
import path from 'node:path';
import type { ServerResponse } from 'node:http';
import { compileEffect } from '../../../tools/Urivf.Wgsl/compiler.ts';

const names = ['probe', 'quadrants', 'white'] as const;

export async function testEffect(name: (typeof names)[number]) {
  const base = path.join(import.meta.dirname, name);
  const signal = AbortSignal.timeout(1_200_000);
  return (await compileEffect(base + '.wgsl', base + '.effect.json', signal)).effect;
}

/** What a browser test's server asks first: answers `/effects/<name>.json`. */
export async function effectRequests() {
  const effects = await Promise.all(names.map(testEffect));
  const files = new Map(
    effects.map((effect, index) => ['/effects/' + names[index] + '.json', JSON.stringify(effect)]),
  );
  return (pathname: string, response: ServerResponse) => {
    const text = files.get(pathname);
    if (text === undefined) return false;
    response.writeHead(200, { 'content-type': 'application/json' }).end(text);
    return true;
  };
}
