// SPDX-License-Identifier: BSD-3-Clause
import type { BackendIdentity } from '@urivf/core/hosting/platform';

/** Renderer, GPU API and browser implementation behind each Web render profile. */
export const webRenderProfiles = Object.freeze({
  'ganesh-webgl2': {
    renderer: 'skia-ganesh',
    gpuBackend: 'webgl2',
    gpuImplementation: 'browser-webgl2',
  },
  'palettev-webgpu': {
    renderer: 'palettev-wgpu',
    gpuBackend: 'webgpu',
    gpuImplementation: 'browser-webgpu',
  },
  'palettev-webgl2': {
    renderer: 'palettev-wgpu',
    gpuBackend: 'webgl2',
    gpuImplementation: 'browser-webgl2',
  },
  'graphite-webgpu': {
    renderer: 'skia-graphite',
    gpuBackend: 'webgpu',
    gpuImplementation: 'browser-webgpu',
  },
} as const satisfies Record<
  string,
  Pick<BackendIdentity, 'renderer' | 'gpuBackend' | 'gpuImplementation'>
>);
export type WebRenderProfileId = keyof typeof webRenderProfiles;
export const webRenderProfileIds = Object.freeze(
  Object.keys(webRenderProfiles) as WebRenderProfileId[],
);
/** The profile an app gets when it declares none. */
export const defaultWebRenderProfile: WebRenderProfileId = 'ganesh-webgl2';

export function isWebRenderProfile(value: unknown): value is WebRenderProfileId {
  return typeof value === 'string' && Object.hasOwn(webRenderProfiles, value);
}

/**
 * Check a declared profile list. The first entry is the app default and the build supplies the
 * runtime files of every entry.
 */
export function defineRenderProfiles(value: unknown): readonly WebRenderProfileId[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !value.every(isWebRenderProfile) ||
    new Set(value).size !== value.length
  )
    throw new Error(
      'urivf.renderProfiles must list distinct profiles from ' + webRenderProfileIds.join(', '),
    );
  return Object.freeze([...value]);
}
