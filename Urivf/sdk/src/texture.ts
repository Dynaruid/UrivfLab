// SPDX-License-Identifier: BSD-3-Clause
import type { TextureSource } from '@urivf/core/framework/widgets/texture';

/** Draws a browser frame into reusable CPU staging and hands RGBA to the View's image owner. */
export class BrowserTextureFrames {
  private readonly canvas: HTMLCanvasElement;
  constructor(document: Document) {
    this.canvas = document.createElement('canvas');
  }
  submit(
    target: TextureSource,
    source: CanvasImageSource,
    width: number,
    height: number,
    release?: () => void,
  ): boolean {
    return target.submit({
      width,
      height,
      read: () => {
        const canvas = this.canvas;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Browser RGBA staging is unavailable');
        context.clearRect(0, 0, width, height);
        context.drawImage(source, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
      },
      ...(release ? { release } : {}),
    });
  }
}
