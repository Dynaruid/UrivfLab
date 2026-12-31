// SPDX-License-Identifier: BSD-3-Clause
import type { EngineApi, EngineRuntimeManifest } from '@urivf/core/hosting/engine-module';
import type { PalettevRuntimeManifest } from '@urivf/palettev-web/loader';
import type { GraphiteRuntimeManifest } from '@urivf/graphite-web/loader';
import { createProviderRegistry } from '../../runtime/providers.ts';
import type { ProviderProfile } from '../../runtime/providers.ts';
import {
  defaultWebRenderProfile,
  isWebRenderProfile,
  webRenderProfiles,
} from '../../runtime/render-profiles.ts';
import type { CanvasKitManifest } from './ganesh/canvaskit-manifest.ts';
import type { WebRenderMode, WebRenderPath } from './render-common.ts';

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
  /** Directory of the palettev runtime, when the build ships a palettev profile. */
  readonly palettevRoot?: URL;
  /** The manifest in that directory. The SDK fetches it when a palettev profile is selected. */
  readonly palettevManifest?: PalettevRuntimeManifest;
  /** Directory of the Graphite runtime, when the build ships its profile. */
  readonly graphiteRoot?: URL;
  /** The manifest in that directory. The SDK fetches it when the profile is selected. */
  readonly graphiteManifest?: GraphiteRuntimeManifest;
}

/** Where a build serves CanvasKit, and the manifest that pins its files once it is known. */
export interface CanvasKitSupply {
  readonly root: URL;
  readonly manifest?: CanvasKitManifest;
}

/** Where a build serves the runtime of another renderer and the manifest that pins its files. */
export interface EngineSupply {
  readonly root: URL;
  readonly manifest: EngineRuntimeManifest;
}

/** What a build says of the runtime of each renderer that draws without CanvasKit. */
const engines = Object.freeze({
  'palettev-wgpu': { name: 'palettev', root: 'palettevRoot', manifest: 'palettevManifest' },
  'skia-graphite': { name: 'Graphite', root: 'graphiteRoot', manifest: 'graphiteManifest' },
} as const);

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
  /** Where the view draws: the requested mode, with `auto` resolved to the main thread. */
  readonly renderMode: WebRenderPath;
  /**
   * The CanvasKit runtime of a Ganesh profile, with its manifest already read. Another choice
   * has none, even where the build also ships CanvasKit for another profile.
   */
  readonly canvasKit?: CanvasKitSupply;
  /** The GPU API and the runtime of a profile that draws without CanvasKit. */
  readonly engine?: { readonly api: EngineApi; readonly supply: EngineSupply };
}

const modes: readonly WebRenderMode[] = ['auto', 'direct', 'worker-shared'];

/** The profile a view would use, and the runtime it needs in place of CanvasKit. */
function requestedWebRenderProfile(
  supply: Pick<WebRenderSupply, 'renderProfiles'>,
  requestedProfile: string | undefined,
) {
  const supplied = supply.renderProfiles?.length
    ? [...supply.renderProfiles]
    : [defaultWebRenderProfile];
  const id = requestedProfile ?? supplied[0]!;
  const renderer = isWebRenderProfile(id) ? webRenderProfiles[id].renderer : undefined;
  return {
    id,
    supplied,
    engine: renderer && renderer !== 'skia-ganesh' ? engines[renderer] : undefined,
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
  const { id, supplied, engine } = requestedWebRenderProfile(supply, requestedProfile);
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
  const mode = requestedMode ?? 'auto';
  if (!modes.includes(mode)) throw new Error('Unknown Web render mode');
  const canvasKitRoot = supply.canvasKitRoot;
  let engineSupply: EngineSupply | undefined;
  let canvasKit: CanvasKitSupply | undefined;
  // What the runtime of the selected profile ships.
  let artifacts: readonly unknown[] | undefined;
  if (engine) {
    const root = supply[engine.root];
    if (!root)
      throw fail('selection', `this build does not say where its ${engine.name} runtime is`);
    if (mode === 'worker-shared')
      throw fail(
        'selection',
        `render mode ${mode} runs the Ganesh render worker and ${engine.name} draws on the main ` +
          'thread; use direct or auto',
      );
    try {
      engineSupply = {
        root,
        manifest:
          supply[engine.manifest] ??
          (await readManifest<EngineRuntimeManifest>(
            new URL('manifest.json', root).href,
            engine.name + ' runtime',
          )),
      };
    } catch (error) {
      throw fail('missing-file', detail(error), error);
    }
    artifacts = engineSupply.manifest?.files;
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
  // The Ganesh render worker is for a view that asks for it: a view that names no mode, or
  // `auto`, draws on the main thread with every renderer. `worker-shared` was refused above for
  // a renderer without the worker.
  const renderMode = mode === 'auto' ? 'direct' : mode;
  return engineSupply
    ? {
        ...choice,
        renderMode,
        engine: {
          api: profile.identity.gpuBackend === 'webgpu' ? 'webgpu' : 'webgl2',
          supply: engineSupply,
        },
      }
    : { ...choice, renderMode };
}
