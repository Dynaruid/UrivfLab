// SPDX-License-Identifier: BSD-3-Clause
// The image codecs and the unpacking of packed fonts, which the published Skia module has not:
// a second module of the runtime, built from the crate the palettev renderer links into its
// own. It holds nothing between calls but the codecs that are open, so one instance serves
// every view of the page and outlives every device.
import type { EngineFailureStage } from '@urivf/core/hosting/engine-module';
import type { Failure } from './runtime.ts';

/** The entry of `Urivf/engine/image-codec` this file is written for. */
export const imageCodecAbi = 1;

/** An encoded image whose header is read. */
interface ModuleCodec {
  width(): number;
  height(): number;
  media_type(): string;
  oriented(): boolean;
  duration(index: number): number;
  frame_count(): number;
  repetition_count(): number;
  next_frame(targetWidth: number, targetHeight: number): Uint8Array;
  shown(): number;
  free(): void;
}

/** What the package uses of `image-codec.mjs`, the script wasm-bindgen writes. */
interface CodecModule {
  default(options: { module_or_path: WebAssembly.Module }): Promise<unknown>;
  abi_version(): number;
  raster(
    width: number,
    height: number,
    pixels: Uint8Array,
    straight: boolean,
    targetWidth: number,
    targetHeight: number,
  ): Uint8Array;
  png(width: number, height: number, pixels: Uint8Array): Uint8Array;
  unpack_font(bytes: Uint8Array): Uint8Array;
  open(bytes: Uint8Array): ModuleCodec;
}

const names = ['default', 'abi_version', 'raster', 'png', 'unpack_font', 'open'] as const;

/** The header of an encoded image, and its frames one at a time. */
export interface OpenImage {
  readonly width: number;
  readonly height: number;
  readonly mediaType: string;
  readonly oriented: boolean;
  readonly frameCount: number;
  readonly repetitionCount: number;
  duration(index: number): number;
  /**
   * The premultiplied rows of the next frame, resized to the target when one is given, and how
   * long the frame shows in milliseconds.
   */
  next(target?: { readonly width: number; readonly height: number }): {
    readonly pixels: Uint8Array;
    readonly duration: number;
  };
  close(): void;
}

export class ImageCodec {
  /** What stopped the module. Its memory is in an unknown state from then on. */
  private trapped: InstanceType<Failure> | undefined;

  private constructor(
    private readonly module: CodecModule,
    private readonly Failure: Failure,
  ) {}

  /** Starts the module of an imported script on its compiled Wasm. Nothing is fetched. */
  static async start(
    script: Record<string, unknown>,
    compiled: WebAssembly.Module,
    Failure: Failure,
  ): Promise<ImageCodec> {
    const missing = names.filter((name) => typeof script[name] !== 'function');
    if (missing.length)
      throw new Failure('module', `The image codec of Graphite lacks ${missing.join(', ')}`);
    const module = script as unknown as CodecModule;
    try {
      await module.default({ module_or_path: compiled });
    } catch (error) {
      throw new Failure('module', 'The image codec of Graphite failed to start', { cause: error });
    }
    if (module.abi_version() !== imageCodecAbi)
      throw new Failure('module', 'The image codec of Graphite differs from its loader');
    return new ImageCodec(module, Failure);
  }

  private call<T>(run: (module: CodecModule) => T): T {
    if (this.trapped) throw this.trapped;
    try {
      return run(this.module);
    } catch (error) {
      const stage = (error as { stage?: unknown } | null)?.stage;
      if (error instanceof Error && typeof stage === 'string')
        throw new this.Failure(stage as EngineFailureStage, error.message, { cause: error });
      // A trap: nothing calls into the module again.
      this.trapped = new this.Failure(
        'panic',
        'The image codec of Graphite stopped: ' +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
      throw this.trapped;
    }
  }

  /**
   * sRGB RGBA rows as a view keeps them: premultiplied, and at the target size when one is
   * given, filtered linearly. Rows with `straight` alpha are multiplied by it.
   */
  raster(
    width: number,
    height: number,
    pixels: Uint8Array,
    straight: boolean,
    target?: { readonly width: number; readonly height: number },
  ): Uint8Array {
    return this.call((module) =>
      module.raster(width, height, pixels, straight, target?.width ?? 0, target?.height ?? 0),
    );
  }

  /** Premultiplied RGBA rows as a PNG. */
  png(width: number, height: number, pixels: Uint8Array): Uint8Array {
    return this.call((module) => module.png(width, height, pixels));
  }

  /** A WOFF2 font file as the TrueType or OpenType file packed in it. */
  unpackFont(bytes: Uint8Array): Uint8Array {
    return this.call((module) => module.unpack_font(bytes));
  }

  /** Reads the header of an encoded image. Nothing is decoded until a frame is asked for. */
  open(bytes: Uint8Array): OpenImage {
    const codec = this.call((module) => module.open(bytes));
    let open = true;
    const header = this.call(() => ({
      width: codec.width(),
      height: codec.height(),
      mediaType: codec.media_type(),
      oriented: codec.oriented(),
      frameCount: codec.frame_count(),
      repetitionCount: codec.repetition_count(),
    }));
    const live = (): void => {
      if (!open) throw new this.Failure('image-decode', 'The image codec is disposed');
    };
    return {
      ...header,
      duration: (index) => {
        live();
        return this.call(() => codec.duration(index));
      },
      next: (target) => {
        live();
        return this.call(() => {
          const pixels = codec.next_frame(target?.width ?? 0, target?.height ?? 0);
          return { pixels, duration: codec.shown() };
        });
      },
      close: () => {
        if (!open) return;
        open = false;
        // A module that stopped frees nothing; its memory goes with the page.
        if (!this.trapped) this.call(() => codec.free());
      },
    };
  }
}
