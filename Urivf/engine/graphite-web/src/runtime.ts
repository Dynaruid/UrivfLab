// SPDX-License-Identifier: BSD-3-Clause
// What lives as long as the page: the compiled module and its instances. Who owns what:
//
// - Page runtime: the compiled Wasm, the two scripts, and the current instance. An instance
//   does CPU work (paths, pictures, runtime effects) from the moment it starts. The module of
//   image codecs is started once and is no part of any instance.
// - Device generation: the `GPUDevice` every surface of the page draws on, and the Graphite
//   context of one instance on it. Skia holds one context for the life of an instance, so a
//   lost device takes its instance with it and the next surface starts both anew.
// - View: a resource store. It keeps what the view gave it and makes the Skia objects of the
//   current instance again when the instance changed.
// - Surface: a canvas configured on one device generation, and the textures, pictures and
//   programs registered on it. It never outlives its device.
import type {
  EngineApi,
  EngineError,
  EngineFailureStage,
  EngineResources,
  EngineRuntime,
  EngineRuntimeManifest,
  EngineSurface,
  EngineUnsupported,
  FrameOwner,
} from '@urivf/core/hosting/engine-module';
import type { ImageCodec } from './codec.ts';
import { browserGpu, textureUsage } from './gpu.ts';
import type { GpuAdapter, GpuCanvasContext, GpuDevice } from './gpu.ts';
import { PaintError } from './paint.ts';
import type { RuntimeProgram } from './paint.ts';
import { GraphiteResources } from './resources.ts';
import { checkSkiaModule, Skia, skiaWasm } from './skia.ts';
import { GraphiteSurface } from './surface.ts';
import { legalizeViewports, refusesOutsideViewport } from './viewport.ts';

/** The default export of `skia-wasm.js`: Emscripten's module factory. */
export type SkiaFactory = (options: object) => Promise<unknown>;

/** What the package uses of `index.js`. */
export interface SkiaWrapper {
  readonly Skia: {
    /** `module` is called for the started module instead of importing its script. */
    init(options: { device: object; module: () => unknown }): Promise<{ tick(): boolean }>;
  };
}

/** SkSL programs one device keeps compiled. */
const maxEffects = 256;

export type Failure = new (
  stage: EngineFailureStage,
  message: string,
  options?: ErrorOptions,
  unsupported?: EngineUnsupported,
) => EngineError;

/** One device and the context of one instance on it. */
export class GraphiteDevice {
  /** Why the device draws no more. */
  lost: string | undefined;
  /** Surfaces told of a GPU error nothing caught. */
  readonly surfaces = new Set<{ fault(message: string): void }>();
  private readonly effects = new Map<string, RuntimeProgram>();
  /** How many of them are the renderer's own. */
  private internal = 0;

  constructor(
    readonly skia: Skia,
    readonly gpu: GpuDevice,
    /** The wrapper's object for the context, for what it does as the package would. */
    private readonly sk: { tick(): boolean },
    /** What the browser prefers for a canvas, which is what one is configured with. */
    readonly format: string,
    readonly maxDimension: number,
    readonly description: string,
  ) {
    void gpu.lost.then((info) => {
      this.lost = `${info.reason ?? 'unknown'}: ${info.message}`;
    });
    gpu.addEventListener('uncapturederror', (event) => {
      const error = (event as { error?: { message?: string } }).error;
      for (const surface of this.surfaces) surface.fault(error?.message ?? 'GPU error');
    });
  }

  /**
   * The compiled effect of an SkSL shader, kept for every surface of the device. Compiling
   * needs no GPU; what the device makes of it Skia keeps itself. `internal` for the renderer's
   * own effects, which are few and count against no app.
   */
  effect(source: string, internal = false): RuntimeProgram {
    const known = this.effects.get(source);
    if (known) return known;
    const { skia } = this,
      { m } = skia;
    if (!internal && this.effects.size - this.internal >= maxEffects)
      throw new PaintError(`a device holds at most ${maxEffects} SkSL effects`);
    const pointer = m._sk_runtime_effect_make(skia.string(source).pointer, 0);
    if (!pointer) throw new PaintError(skia.error());
    skia.own('ref', pointer, 'runtime effect');
    for (let index = m._sk_runtime_effect_uniform_count(pointer) - 1; index >= 0; index--)
      if (skia.f32(m._sk_runtime_effect_uniform(pointer, index), 4)[3] === 1) {
        skia.drop(pointer);
        throw new PaintError('Runtime shaders require float uniforms');
      }
    const program = { pointer, floats: m._sk_runtime_effect_uniform_size(pointer) / 4 };
    this.effects.set(source, program);
    if (internal) this.internal++;
    return program;
  }

  /** Lets Skia see what the GPU finished. True while it still waits for work. */
  tick(): boolean {
    return this.lost === undefined && this.sk.tick();
  }
}

export class GraphiteRuntime implements EngineRuntime {
  private device: Promise<GraphiteDevice> | undefined;

  private constructor(
    readonly manifest: EngineRuntimeManifest,
    readonly identity: string,
    private readonly compiled: WebAssembly.Module,
    private readonly factory: SkiaFactory,
    private readonly wrapper: SkiaWrapper,
    /** Decodes and encodes images and unpacks fonts, whatever becomes of a device. */
    readonly codec: ImageCodec,
    private readonly Failure: Failure,
    /** The instance CPU work runs on now. */
    private current: Skia,
  ) {}

  static async start(
    manifest: EngineRuntimeManifest,
    identity: string,
    compiled: WebAssembly.Module,
    factory: SkiaFactory,
    wrapper: SkiaWrapper,
    codec: ImageCodec,
    Failure: Failure,
  ): Promise<GraphiteRuntime> {
    const first = await instantiate(compiled, factory, Failure);
    return new GraphiteRuntime(
      manifest,
      identity,
      compiled,
      factory,
      wrapper,
      codec,
      Failure,
      first,
    );
  }

  /** The instance a view's queries run on. It stays usable when its device is lost. */
  cpu(): Skia {
    return this.current;
  }

  openResources(inks?: FrameOwner): EngineResources {
    return new GraphiteResources(this, this.Failure, inks);
  }

  async open(
    canvas: HTMLCanvasElement,
    api: EngineApi,
    owner?: FrameOwner,
  ): Promise<EngineSurface> {
    const { Failure } = this;
    if (api !== 'webgpu')
      throw new Failure('backend-mismatch', `Graphite does not draw with ${api}`);
    if (!owner)
      throw new Failure(
        'frame-decode',
        'A Graphite surface needs the owner of the frames it draws',
      );
    const device = await this.openDevice();
    let context: GpuCanvasContext | null;
    try {
      context = canvas.getContext('webgpu') as unknown as GpuCanvasContext | null;
    } catch (error) {
      throw new Failure('webgpu-surface', 'The canvas gives no WebGPU context', { cause: error });
    }
    if (!context)
      throw new Failure(
        'webgpu-surface',
        'The canvas gives no WebGPU context: it may hold a context of another kind',
      );
    try {
      context.configure({
        device: device.gpu,
        format: device.format,
        alphaMode: 'premultiplied',
        // Effects read what the frame has drawn on the canvas's own texture.
        usage: textureUsage.renderAttachment | textureUsage.copySrc | textureUsage.textureBinding,
      });
      // A canvas that was configured on a device lost with the GPU process shows nothing of
      // the device after it until its backing store is made anew (Chromium 156). A surface
      // starts with an empty canvas in any case.
      const { width } = canvas;
      canvas.width = width;
    } catch (error) {
      throw new Failure('webgpu-surface', 'The adapter cannot present to the canvas', {
        cause: error,
      });
    }
    return new GraphiteSurface(device, canvas, context, owner, Failure);
  }

  /** The device of the page, opened by the first surface and again after a loss. */
  private openDevice(): Promise<GraphiteDevice> {
    const known = this.device;
    if (known) {
      return known.then((device) => {
        if (device.lost === undefined) return device;
        if (this.device === known) this.device = undefined;
        return this.openDevice();
      });
    }
    const opening = this.startDevice();
    this.device = opening;
    void opening.catch(() => {
      if (this.device === opening) this.device = undefined;
    });
    return opening;
  }

  private async startDevice(): Promise<GraphiteDevice> {
    const { Failure } = this;
    if ((globalThis as { isSecureContext?: boolean }).isSecureContext === false)
      throw new Failure('webgpu-unavailable', 'WebGPU needs a secure context (HTTPS or localhost)');
    const gpu = browserGpu();
    if (!gpu) throw new Failure('webgpu-unavailable', 'this browser does not expose navigator.gpu');
    let adapter: GpuAdapter | null;
    try {
      adapter = await gpu.requestAdapter();
    } catch (error) {
      throw new Failure('webgpu-adapter', 'WebGPU gave no adapter', { cause: error });
    }
    if (!adapter) throw new Failure('webgpu-adapter', 'WebGPU has no adapter for this page');
    let device: GpuDevice;
    try {
      device = await adapter.requestDevice({
        label: 'Urivf Graphite',
        // The default texture size limit is 8192; take what the adapter offers.
        requiredLimits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D },
      });
    } catch (error) {
      throw new Failure('webgpu-device', 'The WebGPU adapter gave no device', { cause: error });
    }
    quietQueue(device);
    // Skia draws with viewports that reach outside their attachment, and WebKit drops the
    // whole frame of one.
    let inside = false;
    try {
      inside = await refusesOutsideViewport(device);
      if (inside) legalizeViewports(device);
    } catch {
      // The device was lost while it was asked: opening goes on and finds that out.
    }
    const format = gpu.getPreferredCanvasFormat();
    if (format !== 'bgra8unorm' && format !== 'rgba8unorm') {
      device.destroy();
      throw new Failure('webgpu-surface', `the canvas offers no 8-bit unorm format: ${format}`);
    }
    // An instance holds the context of one device for good: one that had a device is spent.
    let skia = this.current;
    if (skia.contextual) {
      try {
        skia = await instantiate(this.compiled, this.factory, Failure);
      } catch (error) {
        device.destroy();
        throw error;
      }
    }
    skia.contextual = true;
    let sk: { tick(): boolean };
    try {
      // The package's own start of a context, on the instance already running: its factory
      // is asked for the module once and answers with this one.
      sk = await this.wrapper.Skia.init({ device, module: () => skia.m });
    } catch (error) {
      device.destroy();
      throw new Failure('webgpu-device', 'Skia makes no Graphite context on the device', {
        cause: error,
      });
    }
    // From here the views make their Skia objects on this instance. Until here they kept
    // answering on the one before, whose device was lost.
    this.current = skia;
    const info = adapter.info;
    // Browsers leave the adapter's name empty unless the page may see it.
    const description = [
      `Skia Graphite on Dawn (skia-wasm ${skiaWasm.version})`,
      'WebGPU ' + format,
      info?.vendor,
      info?.architecture,
      info?.device,
      info?.description,
      inside && 'viewports kept inside attachments',
    ]
      .filter((part) => part)
      .join(' ');
    return new GraphiteDevice(
      skia,
      device,
      sk,
      format,
      device.limits.maxTextureDimension2D,
      description,
    );
  }
}

/**
 * Makes the queue of the runtime's own device answer a lost device with silence. The glue of
 * skia-wasm 0.3.0 waits for `onSubmittedWorkDone` without a handler for its rejection, and a
 * browser whose GPU process ends rejects every such wait: each would be an unhandled rejection
 * on the page. The work is not done then, so the wait never ends; the loss is told by
 * `device.lost`, and the instance that waited is given up with its device.
 */
function quietQueue(device: GpuDevice): void {
  const { queue } = device;
  const workDone = queue.onSubmittedWorkDone;
  Object.defineProperty(queue, 'onSubmittedWorkDone', {
    configurable: true,
    value: (): Promise<void> =>
      new Promise((resolve) => {
        workDone.call(queue).then(resolve, () => {});
      }),
  });
}

/** Starts an instance of the compiled module. Nothing is fetched. */
async function instantiate(
  compiled: WebAssembly.Module,
  factory: SkiaFactory,
  Failure: Failure,
): Promise<Skia> {
  let module: unknown;
  try {
    module = await new Promise((resolve, reject) => {
      factory({
        // Emscripten would fetch the module from beside its script, which has no address.
        instantiateWasm(
          imports: WebAssembly.Imports,
          done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
        ) {
          WebAssembly.instantiate(compiled, imports).then(
            (instance) => done(instance, compiled),
            reject,
          );
          return {};
        },
        locateFile(name: string): string {
          throw new Error(`skia-wasm asked for ${name}, which is not fetched`);
        },
      }).then(resolve, reject);
    });
  } catch (error) {
    throw new Failure('module', `skia-wasm ${skiaWasm.version} failed to start`, { cause: error });
  }
  return new Skia(checkSkiaModule(module, Failure), Failure);
}
