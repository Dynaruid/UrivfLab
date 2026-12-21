import { platformFiles, selectPlatforms } from './platform-projects.mjs';
// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { generateBindings } from '@urivf/sdk/bindings/generator';
import { verifyAppAssets } from '@urivf/tooling-contracts/app-assets';
import { applyAppSupplyVersions } from '@urivf/tooling-contracts/supply-versions';
import { rendererPackages, suppliedRenderers } from '@urivf/tooling-contracts/web-runtime';
import { defineConfig } from '@urivf/sdk/runtime/config';
import { supplyRunner } from './supply-runner.mjs';
import { createFromTemplate, isTemplateInput } from './template-inputs.mjs';

const template = path.resolve(import.meta.dirname, '../templates/urivf-app');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

export function createApp(
  destination,
  {
    name = 'UrivfApp',
    designs = ['material', 'cupertino'],
    packages,
    target,
    platforms,
    staticWeb = false,
    noBackend = false,
    renderProfiles,
  } = {},
) {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name))
    throw new Error('App name must start with an uppercase letter and contain letters/digits');
  if (
    !Array.isArray(designs) ||
    new Set(designs).size !== designs.length ||
    designs.some((name) => !['material', 'cupertino'].includes(name))
  )
    throw new Error('Designs must select material, cupertino, both, or none');
  const selected = selectPlatforms(platforms, target);
  if (
    (staticWeb && !selected.includes('web')) ||
    (noBackend && (selected.length !== 1 || selected[0] !== 'web'))
  )
    throw new Error('--no-backend requires Web alone and --static requires a Web target');
  return createFromTemplate(destination, (stage) =>
    populateApp(stage, name, designs, packages, {
      selected,
      staticWeb,
      noBackend,
      renderProfiles,
    }),
  );
}

function populateApp(
  destination,
  name,
  designs,
  packages,
  { selected, staticWeb, noBackend, renderProfiles },
) {
  fs.cpSync(template, destination, {
    recursive: true,
    filter(source) {
      const relative = path.relative(template, source);
      const top = relative.split(path.sep)[0];
      if (
        top &&
        ![
          'assets',
          'src',
          'backend',
          'test',
          'README.md',
          'README.ko.md',
          'tsconfig.json',
          'vite.config.ts',
          'gitignore.template',
        ].includes(top)
      )
        return false;
      if (
        !isTemplateInput(relative) ||
        ['package.json.template', 'assets/manifest.json'].includes(relative.replaceAll('\\', '/'))
      )
        return false;
      if (relative.replaceAll('\\', '/').startsWith('assets/pwa')) return false;
      if (noBackend && top === 'backend') return false;
      if (designs.length < 2 && relative.startsWith('src' + path.sep))
        return ['index.tsx', 'style.css'].includes(path.basename(relative));
      return true;
    },
  });
  const manifest = read(path.join(template, 'package.json.template'));
  if (designs.length < 2) delete manifest.dependencies['@urivf/example-counter'];
  for (const design of ['material', 'cupertino']) {
    if (!designs.includes(design)) delete manifest.dependencies['@urivf/' + design];
  }
  manifest.urivf.packages = manifest.urivf.packages.filter((name) => manifest.dependencies[name]);
  const { pwa } = manifest.urivf.targets.web;
  const { native: tauri } = manifest.urivf.targets;
  manifest.name = name.toLowerCase();
  const web = selected.includes('web');
  const native = selected.some((os) => os !== 'web');
  applyAppSupplyVersions(manifest, native);
  if (noBackend) delete manifest.urivf.backend;
  manifest.urivf = defineConfig({
    ...manifest.urivf,
    ...(renderProfiles ? { renderProfiles } : {}),
    name,
    displayName: name,
    schema: 'urivf.app/v5',
    platforms: selected,
    targets: {
      ...(web
        ? {
            web: staticWeb
              ? {}
              : {
                  pwa: {
                    ...pwa,
                    icons: pwa.icons.map((icon) => ({
                      ...icon,
                      src: icon.src.replace('assets/pwa/', 'web/icons/'),
                    })),
                    id: '/apps/' + manifest.name,
                    shortName: name,
                  },
                },
          }
        : {}),
      ...(native
        ? { native: { ...tauri, identifier: 'dev.urivf.' + manifest.name + '.tauri' } }
        : {}),
    },
  });
  for (const platform of selected) {
    for (const [relative, bytes] of platformFiles(platform, manifest)) {
      const file = path.join(destination, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes, { mode: relative.endsWith('/gradlew') ? 0o755 : 0o644 });
    }
  }
  // The app installs the renderer packages of its profiles and no other.
  const { packages: renderers } = suppliedRenderers(manifest.urivf);
  for (const renderer of Object.values(rendererPackages))
    if (!renderers.includes(renderer)) delete manifest.dependencies[renderer];
  if (!web) delete manifest.dependencies['@urivf/platform-web'];
  if (!native) {
    delete manifest.dependencies['@urivf/platform-tauri'];
    delete manifest.dependencies['@tauri-apps/api'];
    delete manifest.devDependencies['@tauri-apps/cli'];
  }
  for (const script of Object.keys(manifest.scripts)) {
    if ((!web && script.endsWith(':web')) || (!native && script === 'pack'))
      delete manifest.scripts[script];
  }
  verifyAppAssets(destination, manifest.urivf.assets);
  write(path.join(destination, 'package.json'), manifest);
  fs.renameSync(path.join(destination, 'gitignore.template'), path.join(destination, '.gitignore'));
  if (!noBackend) {
    const file = path.join(destination, 'backend/Cargo.toml');
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').replace('urivf-starter-backend', manifest.name + '-backend'),
    );
    const locks = path.join(destination, 'backend/locks');
    // prepare writes each enabled target's final host lock here.
    fs.mkdirSync(locks);
    generateBindings(path.join(destination, 'backend'));
  }
  const sourceRoot = path.join(destination, 'src');
  if (designs.length < 2) {
    if (path.dirname(sourceRoot) !== destination || fs.lstatSync(sourceRoot).isSymbolicLink())
      throw new Error('Generated source owner differs');
    const design = designs[0];
    const importDesign =
      design === 'material'
        ? "import {MaterialApp,Scaffold} from '@urivf/material/widgets';\n"
        : design === 'cupertino'
          ? "import {CupertinoTheme,CupertinoPageScaffold} from '@urivf/cupertino/widgets';\n"
          : '';
    const body =
      design === 'material'
        ? 'new MaterialApp({home:new Scaffold({body:new Text(state.initialText)})})'
        : design === 'cupertino'
          ? "new CupertinoTheme(new CupertinoPageScaffold('Urivf',new Text(state.initialText)))"
          : 'new DecoratedBox(new Padding(allInsets(24),new Text(state.initialText,{color:0xffe5e7eb})),0xff101827)';
    fs.writeFileSync(
      path.join(sourceRoot, 'app.ts'),
      `// SPDX-License-Identifier: BSD-3-Clause
import type { ApplicationDefinition } from '@urivf/core/hosting/runtime';
import { defineApp } from '@urivf/sdk/app';
import { Text, DecoratedBox, Padding } from '@urivf/core/framework/widgets/basic';
import { Directionality } from '@urivf/core/framework/widgets/app-data';
import { allInsets } from '@urivf/core/ui/geometry';
${importDesign}
export interface ApplicationState { readonly initialText: string }

export function createApplicationState(): ApplicationState {
  return { initialText: 'Hello Urivf' };
}

export function defineApplication(state: ApplicationState): ApplicationDefinition {
  return defineApp({
    id: 'urivf.generated',
    defaultFont: 'sample-font',
    createRoot: () => new Directionality('ltr', ${body}),
  });
}

export function main(state = createApplicationState()) {
  return { state, definition: defineApplication(state) };
}
`,
    );
  }
  if (packages) supplyRunner({ app: destination, packages });
}
