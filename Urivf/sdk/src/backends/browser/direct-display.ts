// SPDX-License-Identifier: BSD-3-Clause
import type { Disposable } from '@urivf/core/foundation/disposable';
import type { ResourceLease } from '@urivf/core/hosting/resources';
import type { FrameDiagnostics } from '@urivf/core/ui/frame';
import type { PaintFrame, RendererNotification, SubmitResult } from '@urivf/core/ui/types';
import type { WebDisplayComposition, WebSurfaceMetrics } from '@urivf/core/hosting/web-surface';
import type { RenderFailureStage } from './render-common.ts';

/** A frame split across the display canvas and platform-view foreground canvases. */
export type DisplayComposition = WebDisplayComposition<HTMLCanvasElement>;

/**
 * Draws a view's frames on its display canvas from the main thread.
 *
 * `BrowserRenderer` keeps the view's lifetime and the checks every frame passes before
 * submission. A display owns one GPU surface and the leases of the frames it accepted.
 */
export interface DirectDisplay {
  /** Recorded with a failure to open the surface or to finish a frame. */
  readonly failureStage: RenderFailureStage;
  /** The stage of a failure to open, when the display tells several apart. */
  stageOf?(error: unknown): RenderFailureStage;
  /**
   * The stage a failure to open reports in a `WebRenderProfileError`. A display without it
   * has one way to fail, and the view reports a WebGL2 initialization failure.
   */
  profileFailureStage?(error: unknown): string;
  /** Why this display cannot split a frame across platform-view layers, if it cannot. */
  readonly compositionUnsupported?: string;
  /**
   * Whether an error `submit` threw for a split frame left every surface without the frame,
   * so the whole frame may be submitted with the same lease. Without it, any error does.
   */
  compositionFailed?(error: unknown): boolean;
  /**
   * Why the last accepted split frame did not reach every platform-view layer, once. The
   * platform views then fail instead of showing layers the frame did not draw.
   */
  takeCompositionFailure?(): string | undefined;
  /** Adapter or context description, once open. */
  readonly description?: string | undefined;
  open(canvas: HTMLCanvasElement): void | Promise<void>;
  observe(listener: (event: RendererNotification) => void): Disposable;
  updateMetrics(metrics: WebSurfaceMetrics): void;
  setVisible(visible: boolean): void;
  canBuildFrame(): boolean;
  /** A rejected frame leaves its lease with the caller. */
  submit(
    frame: PaintFrame,
    lease: ResourceLease,
    diagnostics?: FrameDiagnostics,
    composition?: DisplayComposition,
  ): SubmitResult;
  pollCompletedFrames(): void;
  lose(): void;
  restore(): void;
  parkCanvas(canvas: HTMLCanvasElement): boolean;
  releaseCanvas(canvas: HTMLCanvasElement): void;
  /** Return every lease the display still holds and release its surface. */
  dispose(): void | Promise<void>;
}
