// SPDX-License-Identifier: BSD-3-Clause
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';

// The array indices are also the quality values in the water shader.
export const glQualities = ['Low', 'Medium', 'High'] as const;
export type GLQuality = (typeof glQualities)[number];
export const shaderResolutions = [0.25, 0.5, 0.75, 1] as const;
export interface GLSettings {
  quality: GLQuality;
  resolutionScale: number;
}
const preferenceKey = 'urivf.shallow-water.gl-settings';

export function initialGLSettings(): GLSettings {
  const { os } = getFrontendHost();
  const mobile = os === 'android' || os === 'iOS';
  const defaults: GLSettings = {
    quality: mobile ? 'Low' : 'High',
    resolutionScale: mobile ? 0.5 : 1,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null');
    return {
      quality: glQualities.find((level) => level === saved?.quality) ?? defaults.quality,
      resolutionScale:
        shaderResolutions.find((scale) => scale === saved?.resolutionScale) ??
        defaults.resolutionScale,
    };
  } catch {
    return defaults;
  }
}

export function saveGLSettings(settings: GLSettings): void {
  try {
    localStorage.setItem(preferenceKey, JSON.stringify(settings));
  } catch {
    // The live scene still uses the selected quality.
  }
}
