// SPDX-License-Identifier: BSD-3-Clause
import type { AssetRef } from '@urivf/core/foundation/assets';
import type { ResolvedAsset } from '@urivf/core/hosting/services';
import type { ResourceId } from '@urivf/core/ui/types';
import type { WebBackendRequest, WebRenderBackend } from '../render-backend.ts';
import type { CanvasKitSupply } from '../render-selection.ts';
import { libraryServices, loadLibraryRuntime } from '../ganesh/library-services.ts';
import type { LibraryRuntime } from '../ganesh/library-services.ts';
import type { VelloResourceSuppliers } from './display.ts';

/**
 * Text and fonts of one Vello view, and what its display reads of them. Vello has its own
 * images, captures and path queries; a view takes these from CanvasKit until Vello lays out
 * text itself, or fails each call by name where the build supplies no CanvasKit.
 */
export interface VelloText extends Pick<
  WebRenderBackend,
  'bind' | 'updateMetrics' | 'setVisible' | 'dispose' | 'text' | 'fonts' | 'wasmMemory'
> {
  readonly diagnostics: WebRenderBackend['diagnostics'];
  /** Decode a declared font asset into the resource its descriptor names. */
  decodeFont(asset: AssetRef & { fontFamily?: string }, bytes: Uint8Array): ResolvedAsset;
  /** The kind of a font or paragraph this holds. Throws for any other resource. */
  kindOf(resource: ResourceId): 'font' | 'paragraph';
  readonly paragraphs: VelloResourceSuppliers['paragraphs'];
  /** Called with the key of each font or paragraph let go of. */
  setRetirementListener(listener: ((key: string) => void) | undefined): void;
}

/** Opens the borrowed text of one view. */
export type BorrowedFactory = (request: WebBackendRequest) => VelloText;

/** Starts CanvasKit, or returns the runtime already started, for the borrowed text. */
export async function loadBorrowedServices(supply: CanvasKitSupply): Promise<BorrowedFactory> {
  return borrowedServices(await loadLibraryRuntime(supply));
}

/**
 * Text and fonts on a started CanvasKit runtime: the one service a Vello view still borrows,
 * and the only module of the Vello backend that reaches Skia. The backend imports it only
 * when the build supplies CanvasKit. No CanvasKit surface opens: paragraphs are laid out and
 * drawn into CPU pixels, which Vello shows as textures. The module goes when Vello has its
 * own text.
 */
export function borrowedServices(runtime: LibraryRuntime): BorrowedFactory {
  return (request) => {
    const { library } = runtime.open(request);
    const { bind, updateMetrics, setVisible, dispose, text, fonts, wasmMemory, diagnostics } =
      libraryServices(library);
    return {
      bind,
      updateMetrics,
      setVisible,
      dispose,
      text,
      fonts,
      wasmMemory,
      diagnostics,
      decodeFont: (asset, bytes) => library.decode(asset, bytes),
      kindOf(resource) {
        const { kind } = library.resourceSource(resource);
        if (kind !== 'font' && kind !== 'paragraph')
          throw new Error(`CanvasKit holds a ${kind} of a Vello view`);
        return kind;
      },
      paragraphs: {
        raster: (resource, scale, maxTile, phase, region) =>
          library.paragraphRaster(resource, scale, maxTile, phase, region),
      },
      setRetirementListener: (listener) => library.setResourceRetirementListener(listener),
    };
  };
}
