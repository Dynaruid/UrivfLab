// SPDX-License-Identifier: BSD-3-Clause
import type { FemtovgApi, FemtovgRuntimeManifest } from '@urivf/femtovg-web/loader';
import { createProviderRegistry } from '../../runtime/providers.ts';
import type { ProviderProfile } from '../../runtime/providers.ts';
import {
  defaultWebRenderProfile,
  isWebRenderProfile,
  webRenderProfiles,
} from '../../runtime/render-profiles.ts';
import type { CanvasKitManifest } from './ganesh/canvaskit-manifest.ts';
import type { WebRenderMode } from './render-common.ts';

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
  /** Directory of the CanvasKit runtime, when the build ships it. */
  readonly canvasKitRoot?: URL;
  /** The manifest in that directory. The SDK fetches it when a view needs CanvasKit. */
  readonly canvasKitManifest?: CanvasKitManifest;
  /** Directory of the femtovg runtime, when the build ships a femtovg profile. */
  readonly femtovgRoot?: URL;
  /** The manifest in that directory. The SDK fetches it when a femtovg profile is selected. */
  readonly femtovgManifest?: FemtovgRuntimeManifest;
}

/** Where a build serves CanvasKit, and the manifest that pins its files once it is known. */
export interface CanvasKitSupply {
  readonly root: URL;
  readonly manifest?: CanvasKitManifest;
}

/** Where a build serves the femtovg runtime and the manifest that pins its files. */
export interface FemtovgSupply {
  readonly root: URL;
  readonly manifest: FemtovgRuntimeManifest;
}

const manifests = new Map<string, Promise<unknown>>();

/** Fetch a manifest a build serves next to a runtime. Callers share one request. */
function readManifest<T>(url: string, label: string): Promise<T> {
  let manifest = manifests.get(url);
  if (!manifest) {
    manifest = fetch(url, { redirect: 'error' }).then((response) => {
      if (!response.ok) throw new Error(label + ' manifest: HTTP ' + response.status);
      return response.json() as Promise<unknown>;
    });
    manifests.set(url, manifest);
    // A later view may try again, for example after the network returns.
    void manifest.catch(() => manifests.delete(url));
  }
  return manifest as Promise<T>;
}

/** The manifest a build serves next to its femtovg runtime. */
export function readFemtovgManifest(root: URL): Promise<FemtovgRuntimeManifest> {
  return readManifest(new URL('manifest.json', root).href, 'femtovg runtime');
}

/** The manifest a build serves next to its CanvasKit runtime. */
export function readCanvasKitManifest(root: URL): Promise<CanvasKitManifest> {
  return readManifest(new URL('native-manifest.json', root).href, 'CanvasKit runtime');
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
  /**
   * The CanvasKit runtime of a Ganesh profile, with its manifest already read. A femtovg choice
   * has none, even where the build also ships CanvasKit for another profile.
   */
  readonly canvasKit?: CanvasKitSupply;
  readonly femtovg?: { readonly api: FemtovgApi; readonly supply: FemtovgSupply };
}

const modes: readonly WebRenderMode[] = ['direct', 'auto', 'worker-transfer', 'worker-shared'];

/** The profile a view would use, and whether it needs the femtovg runtime. */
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
    femtovg: isWebRenderProfile(id) && webRenderProfiles[id].renderer === 'femtovg-wgpu',
  };
}

/**
 * Resolve the profile and render mode of one view before any GPU surface opens. An explicit
 * profile wins over the app default, and only profiles the build supplies can be chosen: a
 * request for any other is refused before a manifest is read. Only the files of the selected
 * profile are checked, and only its manifest is read.
 */
export async function selectWebRender(
  supply: WebRenderSupply,
  requestedProfile: string | undefined,
  requestedMode: WebRenderMode | undefined,
): Promise<WebRenderChoice> {
  const { id, supplied, femtovg } = requestedWebRenderProfile(supply, requestedProfile);
  const alternatives = supplied.filter((profile) => profile !== id);
  const fail = (stage: string, detail: string, cause?: unknown) =>
    new WebRenderProfileError(
      id,
      stage,
      detail,
      alternatives,
      cause === undefined ? undefined : { cause },
    );
  const detail = (error: unknown) => (error instanceof Error ? error.message : String(error));
  if (!supplied.includes(id))
    throw fail(
      'selection',
      isWebRenderProfile(id)
        ? 'this build does not supply its runtime files'
        : 'the profile is unknown',
    );
  const mode = requestedMode ?? 'direct';
  if (!modes.includes(mode)) throw new Error('Unknown Web render mode');
  const canvasKitRoot = supply.canvasKitRoot;
  let femtovgSupply: FemtovgSupply | undefined;
  let canvasKit: CanvasKitSupply | undefined;
  // What the runtime of the selected profile ships.
  let artifacts: readonly unknown[] | undefined;
  if (femtovg) {
    if (!supply.femtovgRoot)
      throw fail('selection', 'this build does not say where its femtovg runtime is');
    if (mode === 'worker-transfer' || mode === 'worker-shared')
      throw fail(
        'selection',
        `render mode ${mode} runs the Ganesh render worker and femtovg draws on the main thread; ` +
          'use direct or auto',
      );
    try {
      femtovgSupply = {
        root: supply.femtovgRoot,
        manifest: supply.femtovgManifest ?? (await readFemtovgManifest(supply.femtovgRoot)),
      };
    } catch (error) {
      throw fail('missing-file', detail(error), error);
    }
    artifacts = femtovgSupply.manifest?.files;
  } else {
    if (!canvasKitRoot)
      throw fail('selection', 'this build does not say where its CanvasKit runtime is');
    try {
      canvasKit = {
        root: canvasKitRoot,
        manifest: supply.canvasKitManifest ?? (await readCanvasKitManifest(canvasKitRoot)),
      };
    } catch (error) {
      throw fail('missing-file', detail(error), error);
    }
    artifacts = canvasKit.manifest?.files;
  }
  // The provider checks the profile, with the ABI it declares, against the files the build
  // really ships for it. The loader of each runtime checks the ABI of the files themselves.
  let profile: ProviderProfile;
  try {
    profile = createProviderRegistry().select('web', id, {
      os: 'browser',
      architecture: 'wasm32',
      artifacts: Array.isArray(artifacts)
        ? artifacts.map((file: { id?: string } | undefined) => file?.id ?? '')
        : [],
    });
  } catch (error) {
    throw fail('selection', detail(error), error);
  }
  const choice = {
    profile,
    requestedProfile,
    suppliedProfiles: Object.freeze(supplied),
    alternatives: Object.freeze(alternatives),
    requestedMode: mode,
    ...(canvasKit ? { canvasKit } : {}),
  };
  return femtovgSupply
    ? {
        ...choice,
        // `auto` has one route here.
        renderMode: 'direct',
        femtovg: {
          api: profile.identity.gpuBackend === 'webgpu' ? 'webgpu' : 'webgl2',
          supply: femtovgSupply,
        },
      }
    : { ...choice, renderMode: mode };
}
