// SPDX-License-Identifier: BSD-3-Clause
export const supplyVersions = Object.freeze({
  node: '>=24.3.0 <25',
  react: '19.3.1',
  vite: '8.4.2',
  tauri: Object.freeze({
    api: '2.13.0',
    cli: '2.13.0',
    runtime: '2.13.0',
    build: '2.8.0',
    plugin: '2.8.0',
    fs: '2.8.0',
    dialog: '2.9.0',
  }),
  wasm: Object.freeze({ bindgen: '0.2.130', sys: '0.3.107' }),
  specta: Object.freeze({ core: '2.0.0-rc.29', tauri: '2.0.0-rc.30', typescript: '0.0.16' }),
});

export function applyAppSupplyVersions(manifest, native) {
  Object.assign((manifest.dependencies ??= {}), {
    react: supplyVersions.react,
    'react-dom': supplyVersions.react,
    ...(native ? { '@tauri-apps/api': supplyVersions.tauri.api } : {}),
  });
  Object.assign((manifest.devDependencies ??= {}), {
    vite: supplyVersions.vite,
    ...(native ? { '@tauri-apps/cli': supplyVersions.tauri.cli } : {}),
  });
}
