// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { generateBindings } from '@urivf/sdk/bindings/generator';
import { createFromTemplate } from './template-inputs.mjs';

const templates = path.resolve(import.meta.dirname, '../templates/urivf-package');

export function createPackage(
  destination,
  { name = path.basename(path.resolve(destination)) } = {},
) {
  if (
    name.length > 214 ||
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
    ['node_modules', 'favicon.ico'].includes(name)
  )
    throw new Error('Choose a lowercase npm package name, optionally with a scope');
  const namespace = 'pkg.' + name.replace(/^@/, '').replace('/', '.');
  const crate = 'urivf-' + name.replace(/^@/, '').replace(/[/.]/g, '-');
  return createFromTemplate(destination, (stage) => {
    for (const output of [
      'package.json',
      'tsconfig.build.json',
      'src/index.ts',
      'urivf/Cargo.toml',
      'urivf/src/lib.rs',
      'urivf/src/urivf_commands.rs',
      'README.md',
    ]) {
      const contents = fs
        .readFileSync(path.join(templates, output + '.template'), 'utf8')
        .replaceAll('__PACKAGE__', name)
        .replaceAll('__CRATE__', crate)
        .replaceAll('__NAMESPACE__', namespace)
        .replaceAll('__COMMAND__', namespace + '.greet');
      const target = path.join(stage, output);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, contents);
    }
    generateBindings(path.join(stage, 'urivf'));
    const license = fs.readFileSync(path.resolve(templates, '../../LICENSE.md'), 'utf8');
    fs.writeFileSync(path.join(stage, 'NOTICE.txt'), 'Urivf CLI starter code\n\n' + license);
    fs.writeFileSync(path.join(stage, '.gitignore'), 'node_modules/\ndist/\n*.tgz\ntarget/\n');
  });
}
