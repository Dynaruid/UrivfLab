// SPDX-License-Identifier: BSD-3-Clause
import type { Disposable } from '@urivf/core/foundation/disposable';
import type { ResourceLease } from '@urivf/core/hosting/resources';
import type { FrameDiagnostics } from '@urivf/core/ui/frame';
import type { PaintFrame, RendererNotification, SubmitResult } from '@urivf/core/ui/types';
import type { WebSkiaLibrary } from '@urivf/skia-web/library';
import type { DirectDisplay, DisplayComposition } from '../direct-display.ts';

/** CanvasKit Ganesh on WebGL2. The library that lays out text also owns this surface. */
export class GaneshDisplay implements DirectDisplay {
  readonly failureStage = 'main-webgl2';
  constructor(private readonly library: WebSkiaLibrary) {}
  open(canvas: HTMLCanvasElement): void {
    this.library.useDisplayCanvas(canvas);
    // CanvasKit draws on this thread, so it compiles each picture as it is recorded.
    this.library.setDeferredFramePictures(false);
  }
  observe(listener: (event: RendererNotification) => void): Disposable {
    return this.library.observe(listener);
  }
  // The backend already gives the library its metrics and visibility.
  updateMetrics(): void {}
  setVisible(): void {}
  canBuildFrame(): boolean {
    return this.library.canBuildFrame();
  }
  submit(
    frame: PaintFrame,
    lease: ResourceLease,
    diagnostics?: FrameDiagnostics,
    composition?: DisplayComposition,
  ): SubmitResult {
    return this.library.submit(frame, lease, diagnostics, composition);
  }
  pollCompletedFrames(): void {
    this.library.pollCompletedFrames();
  }
  lose(): void {
    this.library.lose();
  }
  restore(): void {
    this.library.restore();
  }
  parkCanvas(canvas: HTMLCanvasElement): boolean {
    return this.library.parkDisplayCanvas(canvas);
  }
  releaseCanvas(canvas: HTMLCanvasElement): void {
    this.library.releaseDisplayCanvas(canvas);
  }
  // The backend disposes the library after the worker and recovery work have settled.
  dispose(): void {}
}
