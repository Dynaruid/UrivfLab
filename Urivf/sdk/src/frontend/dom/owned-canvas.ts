// SPDX-License-Identifier: BSD-3-Clause
export function replaceOwnedCanvas(previous: HTMLCanvasElement): HTMLCanvasElement {
  if (!previous.isConnected) throw new Error('Web display canvas owner has closed');
  const canvas = previous.cloneNode(false) as HTMLCanvasElement;
  delete canvas.dataset.urivfRenderPath;
  delete canvas.dataset.urivfRenderProfile;
  delete canvas.dataset.urivfFrameReady;
  previous.replaceWith(canvas);
  return canvas;
}
