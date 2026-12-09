import type { AssetRef, AssetLoader } from '@urivf/core/foundation/assets';
import type { AssetService, ResolvedAsset } from '@urivf/core/hosting/services';
import type { ResolvedAppAsset as AppAsset } from './config.ts';

export interface AssetDecoder {
  decode(asset: AppAsset, bytes: Uint8Array): Promise<ResolvedAsset>;
}

/** Explicit startup declarations retain their order and have full control of startup IO. */
export function initialAppAssets(
  manifest: readonly AppAsset[],
  declarations?: readonly AssetRef[],
): readonly AssetRef[] {
  return declarations ?? manifest.filter(({ kind }) => kind === 'font');
}

export function selectManifestAssets(
  manifest: readonly AppAsset[],
  declarations: readonly AssetRef[],
): readonly AppAsset[] {
  const ids = new Set<string>();
  const byId = new Map<string, AppAsset | undefined>();
  for (const asset of manifest) byId.set(asset.id, byId.has(asset.id) ? undefined : asset);
  return declarations.map((ref) => {
    const match = byId.get(ref.id);
    if (ids.has(ref.id) || match?.kind !== ref.kind || match.sha256 !== ref.sha256)
      throw new Error(`Invalid asset declaration: ${ref.id}`);
    ids.add(ref.id);
    return match;
  });
}
/** Paths/URI/native decoded handles stay in the injected target loader and decoder. */
export class ManifestAssetService implements AssetService {
  private used = false;
  private closed = false;
  constructor(
    private readonly manifest: readonly AppAsset[],
    private readonly loader: AssetLoader,
    private readonly decoder: AssetDecoder,
    private readonly sha256: (bytes: Uint8Array) => Promise<string>,
  ) {}
  async resolve(declarations: readonly AssetRef[]): Promise<readonly ResolvedAsset[]> {
    if (this.closed || this.used)
      throw new Error('Asset service is closed or already bound to a session');
    this.used = true;
    const selected = selectManifestAssets(this.manifest, declarations);
    const results = await Promise.allSettled(
      selected.map(async (asset) => {
        const bytes = await this.loader.load(asset);
        if (this.closed) throw new Error('Asset service closed during load');
        if ((await this.sha256(bytes)) !== asset.sha256)
          throw new Error(`Asset content hash mismatch: ${asset.id}`);
        const resolved = await this.decoder.decode(asset, bytes);
        if (
          resolved.descriptor.id !== asset.id ||
          resolved.descriptor.kind !== asset.kind ||
          resolved.descriptor.asset?.sha256 !== asset.sha256 ||
          this.closed
        ) {
          resolved.retire();
          throw new Error(`Invalid decoded asset: ${asset.id}`);
        }
        return resolved;
      }),
    );
    const errors = results
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => result.reason);
    if (errors.length) {
      for (const result of results)
        if (result.status === 'fulfilled')
          try {
            result.value.retire();
          } catch (error) {
            errors.push(error);
          }
      throw new AggregateError(errors, 'asset resolution failed');
    }
    return Object.freeze(
      results.map((result) => (result as PromiseFulfilledResult<ResolvedAsset>).value),
    );
  }
  dispose(): void {
    this.closed = true;
  }
}
