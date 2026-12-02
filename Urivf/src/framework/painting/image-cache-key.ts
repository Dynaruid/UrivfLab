// SPDX-License-Identifier: BSD-3-Clause

// Provider-generated asset keys share a bucket by asset name. Equality still
// distinguishes bundles, scales and resize options within that bucket.
const assetNames = new WeakMap<object, string>();

export function indexAssetImageKey<T extends object>(key: T, name: string): T {
  assetNames.set(Object.freeze(key), name);
  return key;
}

export function indexedAssetName(key: unknown): string | undefined {
  return key !== null && typeof key === 'object' ? assetNames.get(key) : undefined;
}
