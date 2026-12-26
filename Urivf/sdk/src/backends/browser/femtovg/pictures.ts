// SPDX-License-Identifier: BSD-3-Clause
import type { FramePictureBackend } from '@urivf/core/hosting/pictures';
import { resourceKey } from '@urivf/core/ui/frame';
import type { PaintFrame, ResourceId } from '@urivf/core/ui/types';

/**
 * The frames recorded for pictures, kept without a native picture. femtovg draws a picture from
 * its frame, so a view that borrows nothing from CanvasKit still records and draws pictures.
 */
export class FemtovgPictureFrames {
  private readonly frames = new Map<string, PaintFrame>();
  private retired: ((key: string) => void) | undefined;

  readonly backend: FramePictureBackend = {
    compile: (capture, descriptor) => {
      const key = resourceKey(descriptor);
      if (this.frames.has(key)) throw new Error('Duplicate Web frame picture');
      this.frames.set(key, capture.frame);
      let retired = false;
      return {
        // Nothing native is held; the surface counts the bytes it keeps for the picture.
        bytes: 0,
        retire: () => {
          if (retired) return;
          this.frames.delete(key);
          this.retired?.(key);
          retired = true;
        },
      };
    },
  };

  has(resource: ResourceId): boolean {
    return this.frames.has(resourceKey(resource));
  }

  frame(resource: ResourceId): PaintFrame {
    const frame = this.frames.get(resourceKey(resource));
    if (!frame) throw new Error('femtovg picture retired');
    return frame;
  }

  setRetirementListener(listener: ((key: string) => void) | undefined): void {
    this.retired = listener;
  }

  clear(): void {
    this.frames.clear();
  }
}
