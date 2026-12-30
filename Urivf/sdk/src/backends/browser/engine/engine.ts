// SPDX-License-Identifier: BSD-3-Clause
import type { EngineApi } from '@urivf/core/hosting/engine-module';
import type { TextRunStyle } from '@urivf/core/ui/text-styles';
import type { ResourceId, ViewOwner } from '@urivf/core/ui/types';
import type { RenderFailureStage } from '../render-common.ts';

/**
 * What tells one renderer from another among those that ship as a Wasm module and draw Web
 * frames. They share the display, the text service and the resource owner beside
 * this file; each keeps its own backend module, which alone names its package.
 */
export interface WebEngine {
  /** The renderer's name in messages. */
  readonly name: string;
  readonly stages: {
    /** Its runtime files and module. */
    readonly runtime: RenderFailureStage;
    /** A submitted frame. */
    readonly frame: RenderFailureStage;
    /** Each GPU API it draws with. */
    readonly surface: Readonly<Partial<Record<EngineApi, RenderFailureStage>>>;
  };
  /**
   * The renderer runs SkSL itself, so frames carry the SkSL of an effect that has it. Another
   * renderer takes the effect's GPU program.
   */
  readonly sksl: boolean;
  /**
   * The GPU APIs on which the browser tells that a frame is finished about a display interval
   * after the GPU finished it. A display takes a third frame there while the oldest one in
   * flight is younger than two intervals, so that a late report does not cost a frame.
   */
  readonly lateCompletion?: readonly EngineApi[];
  /** Starts the inks of one text. */
  textInks(stored: (image: ResourceId) => number): EngineTextInks;
  /** The owner the frames of `textInks` name, for a module that reads them as frames. */
  readonly textInkOwner?: ViewOwner;
}

/** The colors a style draws with, and the last two numbers its module reads of the style. */
export interface EngineTextInk {
  readonly color: number;
  readonly background: number;
  readonly last: readonly [number, number];
}

/** How a renderer's module takes the colors and paints of the styles of one text. */
export interface EngineTextInks {
  /** `color` is what text without a foreground takes. Called once for each style, in order. */
  add(style: TextRunStyle, color: number): EngineTextInk;
  /** A Web frame of the paints the styles draw with, for a module that takes them. */
  paints(): Uint8Array | undefined;
}
