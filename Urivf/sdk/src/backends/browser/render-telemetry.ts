// SPDX-License-Identifier: BSD-3-Clause
import type { EnginePipelineCounts } from '@urivf/core/hosting/engine-module';
import type { FrameBuildToken } from '@urivf/core/ui/types';
import type { RenderFailureStage, WebRenderMode, WebRenderPath } from './render-common.ts';

type Timing =
  | 'mainSubmit'
  | 'encode'
  | 'engineStage'
  | 'enginePresent'
  | 'workerDecode'
  | 'workerRegistration'
  | 'workerReplay'
  | 'workerSubmit'
  | 'fence'
  | 'registrationAck'
  | 'inputToSubmit';
/** What the view was asked to use and what it resolved to before opening a GPU surface. */
export interface WebRenderSelection {
  /** Profile named by an SDK option or the URL. Absent when the app default applied. */
  readonly requestedProfile?: string;
  readonly profile: string;
  readonly renderer: string;
  readonly gpuBackend: string;
  /** Profiles this build supplies, the app default first. */
  readonly suppliedProfiles: readonly string[];
  /** Render mode as requested, before `auto` was resolved to the main thread. */
  readonly requestedMode: WebRenderMode;
  /** Services the renderer takes from CanvasKit, by the names of the backend contract. */
  readonly borrowedServices: readonly string[];
  /** Services that fail when called, because the build supplies no CanvasKit to borrow. */
  readonly unavailableServices: readonly string[];
}
export class WebRenderTelemetry {
  readonly started = performance.now();
  /** Adapter or context the display reported after it opened. */
  gpu: string | undefined;
  /** Commands the last frame drew, where the renderer counts them. */
  drawnCommands = 0;
  /** Commands the last refused frame needed that the renderer cannot draw yet. */
  unsupportedCommands = 0;
  /** Direct GPU surfaces opened for the view, counting those opened again after a loss. */
  surfaceGeneration = 0;
  private readonly unsupportedOpcodes = new Set<number>();
  /** What the renderer refused about those commands, such as `blend mode clear`. */
  private readonly unsupportedReasons = new Set<string>();
  /**
   * Bytes of the textures a palettev or Graphite surface answers for: its images, and on palettev
   * its glyphs. Skia tells no size of its glyph textures, so those of Graphite are not in it.
   */
  textureBytes = 0;
  /**
   * Textures a palettev surface keeps of pictures that frames draw again unchanged: how many,
   * their bytes, and since the surface was opened the pictures drawn from one, the textures
   * made, the pictures drawn at the whole pixel nearest to where they lay, and the clips put
   * whole pixels from where the frame before put them.
   */
  keptPictures: readonly number[] = Object.freeze([0, 0, 0, 0, 0, 0]);
  /**
   * Of the last frame of a palettev surface: pictures a texture could stand for, those an
   * earlier frame drew at the same size, those drawn from a texture, textures made, pictures
   * drawn off their place, pixels drawn from textures, and records read; then the pictures
   * drawn command by command, by why (see `EngineTextureStats.framePictures`).
   */
  framePictures: readonly number[] = Object.freeze([]);
  /**
   * Render pipelines of the page's palettev WebGPU surfaces: `declared` were asked for ahead of
   * a frame. Of those a draw asked for, `ahead` were compiled by then, `late` were still being
   * compiled and `unseen` nothing had asked for; the last two were made inside a frame.
   * Undefined where no surface compiles pipelines ahead.
   */
  pipelines: EnginePipelineCounts | undefined;
  /** Distinct visible paragraphs summed over accepted frames and surfaces. */
  paragraphRequests = 0;
  /**
   * Glyphs a palettev surface drew from layouts, summed the same way. Undefined once a Graphite
   * surface drew a frame: Skia does not count them.
   */
  glyphs: number | undefined = 0;
  /**
   * Effects a palettev or Graphite surface ran, summed over frames. `appPrograms` are an app's
   * own WGSL effects, `counterparts` WGSL effects of floats, `builtins` the SDK's blurs and color
   * matrices or, on Graphite, SkSL effects; `engineBlurs` are layer blurs palettev draws itself.
   * `shaderPaints` are draws that filled with what an SkSL paint's counterpart generated.
   */
  readonly effects = {
    backdrops: 0,
    filteredLayers: 0,
    isolatedLayers: 0,
    appPrograms: 0,
    counterparts: 0,
    builtins: 0,
    engineBlurs: 0,
    shaderPaints: 0,
  };
  /** GPU passes the last frame of such a surface took: scenes, region copies and effect programs. */
  framePasses = 0;
  path: WebRenderPath | undefined;
  workerIsolated: boolean | undefined;
  reservedBytes = 0;
  resourceBytes = 0;
  peakResourceBytes = 0;
  accepted = 0;
  gpuRetired = 0;
  discarded = 0;
  firstGpuFrameMs: number | undefined;
  sharedPublished = 0;
  sharedConsumed = 0;
  buffersDetached = 0;
  buffersReturned = 0;
  buffersReused = 0;
  encodedBytes = 0;
  registrationBatches = 0;
  workerPictureCompilations = 0;
  resourceUploadBytes = 0;
  private lastInputSequence = 0;
  maxPending = 0;
  private readonly timing = new Map<Timing, number[]>();
  private readonly failures: { stage: RenderFailureStage; reason: string }[] = [];

  constructor(
    readonly requested: WebRenderPath,
    readonly secureContext: boolean,
    readonly crossOriginIsolated: boolean,
    readonly wasmMemory: 'shared' | 'compatible',
    readonly selection: WebRenderSelection,
  ) {}

  commands(
    drawn: number,
    unsupported: number,
    opcodes: readonly number[],
    reasons: readonly string[] = [],
  ): void {
    this.drawnCommands = drawn;
    this.unsupportedCommands = unsupported;
    for (const opcode of opcodes) this.unsupportedOpcodes.add(opcode);
    for (const reason of reasons)
      if (this.unsupportedReasons.size < 32) this.unsupportedReasons.add(reason);
  }

  sample(name: Timing, value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    let samples = this.timing.get(name);
    if (!samples) {
      samples = [];
      this.timing.set(name, samples);
    }
    if (samples.length === 256) samples.shift();
    samples.push(value);
  }

  inputSubmitted(token: FrameBuildToken, inputTimeOrigin: number, submittedAt: number): void {
    const { inputSequence, inputTimestamp } = token;
    if (
      inputTimestamp === undefined ||
      inputSequence === undefined ||
      inputSequence <= this.lastInputSequence
    )
      return;
    this.lastInputSequence = inputSequence;
    this.sample('inputToSubmit', submittedAt - inputTimeOrigin - inputTimestamp);
  }

  retired(result: 'gpu-retired' | 'drained' | 'discarded'): void {
    if (result === 'gpu-retired') {
      this.gpuRetired++;
      this.firstGpuFrameMs ??= performance.now() - this.started;
    } else {
      this.discarded++;
    }
  }

  failure(stage: RenderFailureStage, error: unknown): void {
    if (this.failures.length === 8) this.failures.shift();
    const reason = error instanceof Error ? error.message : String(error);
    this.failures.push({ stage, reason: reason.slice(0, 512) });
  }

  snapshot() {
    const p95Ms: Partial<Record<Timing, number>> = {};
    for (const [name, values] of this.timing) {
      const sorted = [...values].sort((a, b) => a - b);
      p95Ms[name] = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
    }
    return Object.freeze({
      requested: this.requested,
      requestedMode: this.selection.requestedMode,
      requestedProfile: this.selection.requestedProfile,
      profile: this.selection.profile,
      renderer: this.selection.renderer,
      gpuBackend: this.selection.gpuBackend,
      suppliedProfiles: this.selection.suppliedProfiles,
      borrowedServices: Object.freeze([...this.selection.borrowedServices]),
      unavailableServices: Object.freeze([...this.selection.unavailableServices]),
      gpu: this.gpu,
      surfaceGeneration: this.surfaceGeneration,
      path: this.path,
      secureContext: this.secureContext,
      crossOriginIsolated: this.crossOriginIsolated,
      wasmMemory: this.wasmMemory,
      workerIsolated: this.workerIsolated,
      failures: Object.freeze(this.failures.map((failure) => Object.freeze({ ...failure }))),
      firstGpuFrameMs: this.firstGpuFrameMs,
      accepted: this.accepted,
      gpuRetired: this.gpuRetired,
      discarded: this.discarded,
      sharedPublished: this.sharedPublished,
      sharedConsumed: this.sharedConsumed,
      buffersDetached: this.buffersDetached,
      buffersReturned: this.buffersReturned,
      buffersReused: this.buffersReused,
      encodedBytes: this.encodedBytes,
      registrationBatches: this.registrationBatches,
      workerPictureCompilations: this.workerPictureCompilations,
      resourceUploadBytes: this.resourceUploadBytes,
      maxPending: this.maxPending,
      reservedBytes: this.reservedBytes,
      resourceBytes: this.resourceBytes,
      peakResourceBytes: this.peakResourceBytes,
      drawnCommands: this.drawnCommands,
      unsupportedCommands: this.unsupportedCommands,
      unsupportedOpcodes: Object.freeze([...this.unsupportedOpcodes].sort((a, b) => a - b)),
      unsupportedReasons: Object.freeze([...this.unsupportedReasons].sort()),
      textureBytes: this.textureBytes,
      keptPictures: this.keptPictures,
      framePictures: this.framePictures,
      pipelines: this.pipelines,
      paragraphRequests: this.paragraphRequests,
      glyphs: this.glyphs,
      effects: Object.freeze({ ...this.effects }),
      framePasses: this.framePasses,
      p95Ms: Object.freeze(p95Ms),
    });
  }
}
export type WebRenderDiagnostics = ReturnType<WebRenderTelemetry['snapshot']>;
