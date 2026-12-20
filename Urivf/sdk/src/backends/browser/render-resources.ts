// SPDX-License-Identifier: BSD-3-Clause
import type { NativeFrameResource } from '@urivf/core/ui/frame-wire';
import { resourceKey } from '@urivf/core/ui/frame';
import type { PaintFrame, ResourceId, TextLayoutInput } from '@urivf/core/ui/types';
import { renderResourceCount } from './render-common.ts';

/**
 * What a renderer needs to register a resource a frame names: an image's bytes, a font, a
 * paragraph's input and fonts, or the recorded frame of a picture.
 */
export type RenderResourceSource =
  | {
      readonly kind: 'image';
      readonly width: number;
      readonly height: number;
      readonly encoding: 'encoded' | 'rgba8888-premul-srgb';
      readonly byteLength: number;
      read(): Uint8Array<ArrayBuffer>;
    }
  | { readonly kind: 'font'; readonly family: string; readonly bytes: Uint8Array }
  | {
      readonly kind: 'paragraph';
      readonly input: TextLayoutInput;
      readonly fonts: readonly ResourceId[];
    }
  | { readonly kind: 'picture'; readonly frame: PaintFrame };

/** Resources a renderer already holds, and the identities they use. */
export interface RegisteredResources<E extends NativeFrameResource> {
  readonly entries: ReadonlyMap<string, E>;
  /** Identities held, including those waiting for their release. */
  readonly count: number;
  /** The last identity assigned. Identities only grow, so a stale one never names a new resource. */
  readonly sequence: number;
}

/** Builds the entry of one resource. Stage dependencies before taking the identity. */
export type StageResource<E extends NativeFrameResource, S = RenderResourceSource> = (
  resource: ResourceId,
  source: S,
  stage: (dependency: ResourceId) => E,
  identity: () => NativeFrameResource,
) => E;

/**
 * Gives each resource a frame needs, and each resource those depend on, a numeric wire
 * identity. Dependencies come first, so a receiver can check that identities only grow.
 * Returns the new entries in that order; the caller commits them. `stage` returns the entry
 * of a resource staged or registered before, so a picture can encode its dependencies.
 * `source` says what the renderer registers a resource from, in the form that renderer reads.
 */
export function stageResources<E extends NativeFrameResource, S = RenderResourceSource>(
  resources: readonly ResourceId[],
  source: (resource: ResourceId) => S,
  registered: RegisteredResources<E>,
  build: StageResource<E, S>,
): Map<string, E> {
  const entries = new Map<string, E>(),
    visiting = new Set<string>();
  const stage = (resource: ResourceId): E => {
    const key = resourceKey(resource),
      previous = entries.get(key) ?? registered.entries.get(key);
    if (previous) return previous;
    if (visiting.has(key) || visiting.size >= 64)
      throw new Error('Web rendering resource dependency cycle or depth budget');
    visiting.add(key);
    // Assign the ID after dependencies, so reception can validate monotonic IDs.
    const identity = () => {
      const id = registered.sequence + entries.size + 1;
      if (registered.count + entries.size >= renderResourceCount || id > 0xffffffff)
        throw new Error('Web rendering resource count or identity budget');
      return { id, generation: resource.generation };
    };
    const entry = build(resource, source(resource), stage, identity);
    visiting.delete(key);
    entries.set(key, entry);
    return entry;
  };
  resources.forEach(stage);
  return entries;
}
