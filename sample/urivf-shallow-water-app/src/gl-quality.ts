// SPDX-License-Identifier: BSD-3-Clause
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';
import { wakeCapacity } from './wave-packets.ts';

export const glQualities = ['Low', 'Medium', 'High'] as const;
type GLQuality = (typeof glQualities)[number];
export const shaderResolutions = [0.25, 0.5, 0.75, 1] as const;
type ShaderResolution = (typeof shaderResolutions)[number];
export const wakeLimits = [0, 4, 8, 12, wakeCapacity] as const;

export interface GLEffects {
  readonly detailedFoam: boolean;
  readonly detailedReflections: boolean;
  readonly refractedSandLight: boolean;
  readonly wakeLimit: (typeof wakeLimits)[number];
}
export interface GLSettings extends GLEffects {
  readonly surfaceResolution: ShaderResolution;
  readonly sandLightResolution: ShaderResolution;
  readonly touchRippleResolution: ShaderResolution;
}

export const qualityPresets: Readonly<Record<GLQuality, GLEffects>> = {
  Low: { detailedFoam: false, detailedReflections: false, refractedSandLight: false, wakeLimit: 4 },
  Medium: {
    detailedFoam: true,
    detailedReflections: true,
    refractedSandLight: false,
    wakeLimit: wakeCapacity,
  },
  High: {
    detailedFoam: true,
    detailedReflections: true,
    refractedSandLight: true,
    wakeLimit: wakeCapacity,
  },
};

const preferenceKey = 'urivf.shallow-water.gl-settings';
type SavedSettings = Partial<Record<keyof GLSettings | 'quality' | 'resolutionScale', unknown>>;

function shaderResolution(value: unknown, fallback: ShaderResolution): ShaderResolution {
  return shaderResolutions.find((scale) => scale === value) ?? fallback;
}

export function initialGLSettings(): GLSettings {
  const { os } = getFrontendHost();
  const mobile = os === 'android' || os === 'iOS';
  let saved: SavedSettings | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null');
  } catch {
    // Use the platform defaults when preferences cannot be read.
  }
  const preset = glQualities.find((level) => level === saved?.quality) ?? (mobile ? 'Low' : 'High');
  const effects = qualityPresets[preset];
  const resolution = shaderResolution(saved?.resolutionScale, mobile ? 0.5 : 1);
  return {
    detailedFoam:
      typeof saved?.detailedFoam === 'boolean' ? saved.detailedFoam : effects.detailedFoam,
    detailedReflections:
      typeof saved?.detailedReflections === 'boolean'
        ? saved.detailedReflections
        : effects.detailedReflections,
    refractedSandLight:
      typeof saved?.refractedSandLight === 'boolean'
        ? saved.refractedSandLight
        : effects.refractedSandLight,
    wakeLimit: wakeLimits.find((limit) => limit === saved?.wakeLimit) ?? effects.wakeLimit,
    surfaceResolution: shaderResolution(saved?.surfaceResolution, resolution),
    sandLightResolution: shaderResolution(saved?.sandLightResolution, resolution),
    touchRippleResolution: shaderResolution(saved?.touchRippleResolution, resolution),
  };
}

export function saveGLSettings(settings: GLSettings): void {
  try {
    localStorage.setItem(preferenceKey, JSON.stringify(settings));
  } catch {
    // The live scene still uses the selected quality.
  }
}
