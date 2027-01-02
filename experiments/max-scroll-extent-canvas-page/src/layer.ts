import type { Layer } from './conditions.ts';
import { fitBacking } from './scene.ts';

// The canvas that is on the screen, and the 2D context that the scene is painted with. They belong
// together for `2d`. For `webgl` the painted scene is copied to a WebGL2 canvas, which has the same
// place in the page and the same pixels. What Safari shows of it then depends on the kind of canvas
// alone. The copy costs time that a renderer drawing with WebGL itself does not spend.

export interface PaintLayer {
  readonly canvas: HTMLCanvasElement;
  readonly context: CanvasRenderingContext2D;
  /** Fits the backing to the CSS size and DPR. Returns whether it had to be replaced. */
  fit(width: number, height: number): boolean;
  /** Brings what was painted to the screen. */
  present(): void;
  dispose(): void;
}

/** Layers of one size. They are painted one at a time, so for WebGL they share what is copied. */
export function createLayers(kind: Layer, count: number): PaintLayer[] {
  if (kind === '2d') return Array.from({ length: count }, createCanvasLayer);
  // Kept in main memory. Reading it back from the GPU takes more than 100 ms on a phone.
  const scratch = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  return Array.from({ length: count }, () => createWebGLLayer(scratch));
}

function createCanvasLayer(): PaintLayer {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  return {
    canvas,
    context,
    fit: (width, height) => fitBacking(context, width, height),
    present() {},
    dispose() {},
  };
}

function createWebGLLayer(context: CanvasRenderingContext2D): PaintLayer {
  const canvas = document.createElement('canvas');
  // As Urivf creates the context of its on-screen canvas.
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) throw new Error('WebGL2 is not available');
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, gl.createFramebuffer());
  return {
    canvas,
    context,
    fit(width, height) {
      fitBacking(context, width, height);
      const backing = context.canvas;
      if (canvas.width === backing.width && canvas.height === backing.height) return false;
      canvas.width = backing.width;
      canvas.height = backing.height;
      return true;
    },
    present() {
      const { width, height } = canvas;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, context.canvas);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      // WebKit does not show a frame that only a blit has changed.
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Rows run down in the texture and up on the screen.
      gl.blitFramebuffer(0, 0, width, height, 0, height, width, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      // A window is several screens high, so the copy is not kept.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    },
    dispose() {
      // A browser keeps only a few contexts, and a removed canvas holds on to its own.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
