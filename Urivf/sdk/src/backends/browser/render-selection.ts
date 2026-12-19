// SPDX-License-Identifier: BSD-3-Clause
import type { VelloApi, VelloRuntimeManifest } from '@urivf/vello-web/loader';
import { createProviderRegistry } from '../../runtime/providers.ts';
import type { ProviderProfile } from '../../runtime/providers.ts';
import {
  defaultWebRenderProfile,
  isWebRenderProfile,
  webRenderProfiles,
} from '../../runtime/render-profiles.ts';
import type { CanvasKitManifest } from './canvaskit-manifest.ts';
import type { WebRenderMode } from './render-protocol.ts';
import { readVelloManifest } from './vello-display.ts';
import type { VelloSupply } from './vello-display.ts';

/**
 * A render profile could not be selected or could not open its GPU surface. The SDK reports the
 * failure and leaves the choice of another profile to the app or the person using it.
 */
export class WebRenderProfileError extends Error {
  constructor(
    /** Profile the view tried to use. */
    readonly profile: string,
    /** `selection`, or the stage the renderer reported. */
    readonly stage: string,
    detail: string,
    /** Other profiles this build supplies. */
    readonly alternatives: readonly string[],
    options?: ErrorOptions,
  ) {
    super(
      `Urivf render profile ${profile} failed at ${stage}: ${detail}. ` +
        (alternatives.length
          ? `This build also supplies ${alternatives.join(', ')}.`
          : 'This build supplies no other profile.'),
      options,
    );
    this.name = 'WebRenderProfileError';
  }
}

/** What a build ships for rendering. A frontend build fills this from its own output. */
export interface WebRenderSupply {
  /**
   * Profiles whose runtime files the build ships, the app default first. Omit for
   * `ganesh-webgl2` alone.
   */
  readonly renderProfiles?: readonly string[];
  readonly canvasKitManifest: CanvasKitManifest;
  /** Directory of the Vello runtime, when the build ships a Vello profile. */
  readonly velloRoot?: URL;
  /** The manifest in that directory. The SDK fetches it when a Vello profile is selected. */
  readonly velloManifest?: VelloRuntimeManifest;
}

export interface WebRenderChoice {
  readonly profile: ProviderProfile;
  /** Profile an SDK option or the URL named. Absent when the app default applied. */
  readonly requestedProfile: string | undefined;
  readonly suppliedProfiles: readonly string[];
  readonly alternatives: readonly string[];
  readonly requestedMode: WebRenderMode;
  /** The requested mode, with `auto` resolved where the profile has one route. */
  readonly renderMode: WebRenderMode;
  readonly vello?: { readonly api: VelloApi; readonly supply: VelloSupply };
}

const modes: readonly WebRenderMode[] = ['direct', 'auto', 'worker-transfer', 'worker-shared'];

/** The profile a view would use, and whether it needs the Vello runtime. */
function requestedWebRenderProfile(
  supply: Pick<WebRenderSupply, 'renderProfiles'>,
  requestedProfile: string | undefined,
) {
  const supplied = supply.renderProfiles?.length
    ? [...supply.renderProfiles]
    : [defaultWebRenderProfile];
  const id = requestedProfile ?? supplied[0]!;
  return {
    id,
    supplied,
    vello: isWebRenderProfile(id) && webRenderProfiles[id].renderer === 'vello-gpu',
  };
}

/**
 * Resolve the profile and render mode of one view before any GPU surface opens. An explicit
 * profile wins over the app default, and only profiles the build supplies can be chosen.
 */
export async function selectWebRender(
  supply: WebRenderSupply,
  requestedProfile: string | undefined,
  requestedMode: WebRenderMode | undefined,
): Promise<WebRenderChoice> {
  const { id, supplied, vello } = requestedWebRenderProfile(supply, requestedProfile);
  const alternatives = supplied.filter((profile) => profile !== id);
  const fail = (stage: string, detail: string, cause?: unknown) =>
    new WebRenderProfileError(
      id,
      stage,
      detail,
      alternatives,
      cause === undefined ? undefined : { cause },
    );
  if (!supplied.includes(id))
    throw fail(
      'selection',
      isWebRenderProfile(id)
        ? 'this build does not supply its runtime files'
        : 'the profile is unknown',
    );
  const mode = requestedMode ?? 'direct';
  if (!modes.includes(mode)) throw new Error('Unknown Web render mode');
  let velloSupply: VelloSupply | undefined;
  if (vello) {
    if (!supply.velloRoot)
      throw fail('selection', 'this build does not say where its Vello runtime is');
    if (mode === 'worker-transfer' || mode === 'worker-shared')
      throw fail(
        'selection',
        `render mode ${mode} runs the Ganesh render worker and Vello draws on the main thread; ` +
          'use direct or auto',
      );
    try {
      velloSupply = {
        root: supply.velloRoot,
        manifest: supply.velloManifest ?? (await readVelloManifest(supply.velloRoot)),
      };
    } catch (error) {
      throw fail('missing-file', error instanceof Error ? error.message : String(error), error);
    }
  }
  // The provider checks the profile against the files the build really ships.
  const artifacts = [
    ...supply.canvasKitManifest.files.map((file) => file.id),
    ...(Array.isArray(velloSupply?.manifest?.files)
      ? velloSupply.manifest.files.map((file) => file?.id)
      : []),
  ];
  let profile: ProviderProfile;
  try {
    profile = createProviderRegistry().select('web', id, {
      os: 'browser',
      architecture: 'wasm32',
      artifacts,
    });
  } catch (error) {
    throw fail('selection', error instanceof Error ? error.message : String(error), error);
  }
  const choice = {
    profile,
    requestedProfile,
    suppliedProfiles: Object.freeze(supplied),
    alternatives: Object.freeze(alternatives),
    requestedMode: mode,
  };
  return velloSupply
    ? {
        ...choice,
        // `auto` has one route here.
        renderMode: 'direct',
        vello: {
          api: profile.identity.gpuBackend === 'webgpu' ? 'webgpu' : 'webgl2',
          supply: velloSupply,
        },
      }
    : { ...choice, renderMode: mode };
}
