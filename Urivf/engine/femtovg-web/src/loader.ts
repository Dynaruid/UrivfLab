// SPDX-License-Identifier: BSD-3-Clause
import { sha256 as portableSha256 } from '@noble/hashes/sha2.js';

/**
 * The browser GPU API a femtovg surface draws with. wgpu runs either one from the same module:
 * a surface opens the API asked for and no other.
 */
export type FemtovgApi = 'webgpu' | 'webgl2';

/** Written by the package build next to the files it describes. */
export interface FemtovgRuntimeManifest {
  readonly schema: 'urivf.femtovg/v1';
  readonly abi: 9;
  readonly version: string;
  readonly engine: {
    readonly femtovg: string;
    readonly wgpu: string;
    /** The Parley that lays out text in the module. */
    readonly parley: string;
    readonly wasmBindgen: string;
  };
  readonly files: readonly {
    readonly id: 'femtovg-web.mjs' | 'femtovg-web.wasm';
    readonly path: string;
    readonly sha256: string;
  }[];
}

/**
 * The step that failed. The first group is the files of the runtime. The second is the GPU,
 * where `backend-mismatch` is an adapter of another API than the surface asked for. The third
 * is a frame; every frame stage fails before the GPU receives the frame. The fourth is a view
 * resource: an image that does not decode or fit, a read of pixels the surface cannot give, and
 * path rows no frame carries.
 */
export type FemtovgFailureStage =
  | 'manifest'
  | 'missing-file'
  | 'integrity'
  | 'module'
  | 'canvas-realm'
  | 'webgpu-unavailable'
  | 'webgpu-adapter'
  | 'webgpu-device'
  | 'webgpu-surface'
  | 'webgl2-context'
  | 'webgl2-adapter'
  | 'webgl2-device'
  | 'webgl2-surface'
  | 'backend-mismatch'
  | 'surface-lost'
  | 'frame-size'
  | 'frame-decode'
  | 'frame-scene'
  | 'frame-glyphs'
  | 'frame-unsupported'
  | 'frame-render'
  | 'picture-budget'
  | 'image-size'
  | 'image-budget'
  | 'image-decode'
  | 'image-read'
  | 'path-invalid'
  | 'text-font'
  | 'text-spec'
  | 'text-stale'
  | 'program-invalid'
  | 'program-budget'
  | 'panic';

/**
 * What a frame needs that the renderer cannot draw yet. A frame is refused for commands, or,
 * when every command was read, for what the renderer lacks to draw them: then `count` counts
 * the reasons, and no opcode or picture is named.
 */
export interface FemtovgUnsupported {
  /** Commands refused in the frame and the pictures it draws. */
  readonly count: number;
  /** Their Web frame wire opcodes, ascending. */
  readonly opcodes: readonly number[];
  /** Picture identities around the first refused command, outermost first. */
  readonly pictures: readonly number[];
  /** What the renderer refused, such as `runtime shader without a GPU program` or `text`. */
  readonly reasons: readonly string[];
}

/** Reads `x, y, width, height, right-to-left` records. */
function textBoxes(values: Float64Array): FemtovgTextBox[] {
  const boxes: FemtovgTextBox[] = [];
  for (let at = 0; at + 5 <= values.length; at += 5)
    boxes.push({
      x: values[at]!,
      y: values[at + 1]!,
      width: values[at + 2]!,
      height: values[at + 3]!,
      rtl: values[at + 4] === 1,
    });
  return boxes;
}

/** Reads `start, end` and the box that follows, or nothing. */
function graphemeOf(values: Float64Array): FemtovgGrapheme | undefined {
  const [bounds] = textBoxes(values.subarray(2));
  return bounds ? { start: values[0]!, end: values[1]!, bounds } : undefined;
}

export class FemtovgError extends Error {
  constructor(
    readonly stage: FemtovgFailureStage,
    message: string,
    options?: ErrorOptions,
    readonly unsupported?: FemtovgUnsupported,
  ) {
    super(message, options);
    this.name = 'FemtovgError';
  }
}

export interface FemtovgTarget {
  /** Size of the canvas backing store in pixels. */
  readonly width: number;
  readonly height: number;
  /** Pixels per frame unit. */
  readonly scale: number;
  /** The frame covers `left..right` and `0..bottom`; other pixels stay transparent. */
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

export interface FemtovgFrameResult {
  readonly sequence: number;
  /** Draw commands that reached the scene. */
  readonly drawn: number;
  /** Paragraphs the frame drew. */
  readonly paragraphs: number;
  /** Glyphs the frame handed to femtovg, with the fonts the layouts chose. */
  readonly glyphs: number;
  /** GPU passes the frame took: femtovg scenes, region copies and effect programs. */
  readonly passes: number;
  readonly effects: FemtovgEffectCounts;
}

/** The effects a frame ran, by what ran them. */
export interface FemtovgEffectCounts {
  readonly backdrops: number;
  /** Layers drawn apart and run through an effect. */
  readonly filteredLayers: number;
  /** Layers drawn apart because a backdrop inside them reads their content. */
  readonly isolatedLayers: number;
  /** Program runs of an app's own WGSL effect. */
  readonly appPrograms: number;
  /** Program runs of the WGSL counterpart an SkSL effect carries. */
  readonly counterparts: number;
  /** Program runs of the SDK's own effects: blurs and color matrices. */
  readonly builtins: number;
  /** Layer blurs femtovg draws itself. */
  readonly femtovgBlurs: number;
  /**
   * Draws whose SkSL runtime shader paint ran its WGSL counterpart in a pass of its own, then
   * filled with the result. Each is also one of `counterparts`.
   */
  readonly shaderPaints: number;
}

/**
 * Both profiles run WGSL. A missing source marks a legacy program whose use is
 * refused during staging, with the command and picture path.
 */
export interface FemtovgEffectProgram {
  readonly wgsl: {
    readonly source: string;
    readonly entryPoint: string;
    readonly texture: boolean;
    readonly sampler: boolean;
    readonly frame: boolean;
    /** WGSL bytes of the parameter block; zero when the program reads none. */
    readonly parameters: number;
  } | null;
  readonly std140: number;
  /** `[std140 offset, WGSL offset, length]` triples. */
  readonly spans: readonly number[];
  /** The std140 offset of each float an SkSL counterpart takes; `null` for parameter bytes. */
  readonly floats: readonly number[] | null;
}

export interface FemtovgTextureStats {
  readonly images: number;
  readonly imageBytes: number;
  /** Paragraphs the surface shares with the view's resource store. */
  readonly paragraphs: number;
  /**
   * Glyphs a font holds as pictures (bitmap color emoji), kept as textures while a paragraph
   * of the surface draws them. One glyph at one size is one picture.
   */
  readonly glyphPictures: number;
  readonly glyphPictureBytes: number;
  /** Textures the glyphs of the text drawn so far take. */
  readonly glyphAtlasBytes: number;
  /**
   * Pictures the surface keeps of small blurred shapes its frames draw again, such as the shadow
   * of a slider's thumb, and the bytes they take with a stencil each.
   */
  readonly shapePictures: number;
  readonly shapePictureBytes: number;
  /**
   * Since the surface was opened: blurred shapes drawn from such a picture, pictures made, and
   * shapes blurred anew although nothing cut them.
   */
  readonly shapePicturesDrawn: number;
  readonly shapePicturesMade: number;
  readonly shapesBlurred: number;
}

/** A rectangle of a laid-out text and the direction of the text in it. */
export interface FemtovgTextBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rtl: boolean;
}

/** A grapheme of a paragraph: its UTF-16 range and the box it takes. */
export interface FemtovgGrapheme {
  readonly start: number;
  readonly end: number;
  readonly bounds: FemtovgTextBox;
}

export interface FemtovgParagraphLine {
  /** UTF-16 range; `end` stops before a line break. */
  readonly start: number;
  readonly end: number;
  readonly baseline: number;
  readonly ascent: number;
  readonly descent: number;
  readonly height: number;
  /** Where the text without its trailing spaces starts, and how wide it is. */
  readonly left: number;
  readonly width: number;
  readonly hardBreak: boolean;
}

/** A paragraph laid out at one width. Offsets are UTF-16 indices of its text. */
export interface FemtovgParagraphGeometry {
  readonly height: number;
  readonly alphabeticBaseline: number;
  readonly ideographicBaseline: number;
  readonly minIntrinsicWidth: number;
  readonly maxIntrinsicWidth: number;
  readonly longestLine: number;
  /** The text is longer than its line limit shows. */
  readonly overflow: boolean;
  /** Distinct code points no font of the set draws. */
  readonly unresolved: number;
  readonly lines: readonly FemtovgParagraphLine[];
  /** One box for each placeholder a line shows, in text order. */
  readonly placeholders: readonly FemtovgTextBox[];
}

export interface FemtovgTextStats {
  readonly fonts: number;
  readonly fontBytes: number;
  readonly fontSets: number;
  readonly shaped: number;
  readonly paragraphs: number;
  readonly paragraphBytes: number;
}

/** An encoded image whose frames a view asks for one at a time. Decoded by the module. */
export interface FemtovgCodec {
  /** Size of the picture as it stands upright. */
  readonly width: number;
  readonly height: number;
  /** The media type of the encoded image, such as `image/png`. */
  readonly mediaType: string;
  /** The file stores the picture turned or mirrored, and says how to stand it upright. */
  readonly oriented: boolean;
  readonly frameCount: number;
  /** How often the animation plays again after its first run; -1 without end. */
  readonly repetitionCount: number;
  /** How long frame `index` shows, in milliseconds, as the file says; zero for a still. */
  duration(index: number): number;
  /**
   * Decode the next frame into image `id` of the store the codec was opened from, resized to
   * the target when one is given. Returns how long the frame shows, in milliseconds. After the
   * last frame the first follows.
   */
  nextFrame(id: number, target?: { readonly width: number; readonly height: number }): number;
  dispose(): void;
}

/**
 * What a view holds apart from any surface: the pixels of its images, its image codecs, its
 * fonts and laid-out paragraphs, and its path and text queries. Nothing here touches the GPU,
 * so it works before a surface opens and keeps everything when a surface is lost; a surface
 * takes an image or a paragraph from it by identity.
 */
export interface FemtovgResources {
  /**
   * Whether filling a path covers the point. `codes` holds the verb of each row a frame would
   * carry for the path, and zero for the corner row after `addRRect`; `values` six numbers a
   * row. A point on the outline counts as covered.
   */
  contains(
    codes: Uint8Array,
    values: Float64Array,
    evenOdd: boolean,
    x: number,
    y: number,
  ): boolean;
  /**
   * Keep sRGB RGBA rows as image `id`. Rows with `straight` alpha are multiplied by it; a
   * `target` resizes the picture with a linear filter.
   */
  addImage(
    id: number,
    width: number,
    height: number,
    pixels: Uint8Array,
    options?: {
      readonly straight?: boolean;
      readonly target?: { readonly width: number; readonly height: number };
    },
  ): void;
  /**
   * Decode an encoded image at its own size into image `id`, at once: the picture of a still
   * image, or the first frame of an animation.
   */
  decodeImage(id: number, bytes: Uint8Array): { readonly width: number; readonly height: number };
  /** Premultiplied RGBA rows of image `id`, top row first. */
  imagePixels(id: number): Uint8Array;
  /** Image `id` as a PNG. */
  imagePng(id: number): Uint8Array;
  releaseImage(id: number): void;
  /** Read the header of an encoded image; frames decode as they are asked for. */
  openCodec(bytes: Uint8Array): FemtovgCodec;
  /** Premultiplied RGBA rows as a PNG, for pixels read back from a surface. */
  encodePng(width: number, height: number, pixels: Uint8Array): Uint8Array;
  stats(): { readonly images: number; readonly bytes: number };
  /**
   * Keep a font file as font `id`. Returns the family its faces are laid out as: `family`, or
   * the name the file gives.
   */
  addFont(id: number, bytes: Uint8Array, family?: string): string;
  /** Let go of a font. Texts shaped with it, and frames that draw them, keep its bytes. */
  releaseFont(id: number): void;
  /** Open font set `id`: the fonts one catalog of the view names, in its order. */
  openFontSet(id: number, fonts: readonly number[]): void;
  closeFontSet(id: number): void;
  /**
   * Shape a text with the fonts of set `fonts` and keep it as shaped text `id`. `numbers`
   * describe the text as the SDK writes it; `strings` are what its styles name. Returns the
   * code points no font of the set draws.
   */
  shapeText(
    id: number,
    fonts: number,
    text: string,
    strings: readonly string[],
    numbers: Float64Array,
  ): Uint32Array;
  releaseShaped(id: number): void;
  /**
   * Break shaped text `shaped` into lines `width` wide and keep the result as paragraph `id`.
   * One shaped text is broken at as many widths as its paragraphs need.
   */
  layoutParagraph(id: number, shaped: number, width: number): FemtovgParagraphGeometry;
  /** Let go of a paragraph. Surfaces that hold it, and frames that draw it, keep it. */
  releaseParagraph(id: number): void;
  /**
   * The boxes over UTF-16 range `start..end`. `height`: 0 the text's own box, 5 the strut,
   * anything else the line. `widest` stretches the outer boxes of a line to the edges.
   */
  paragraphBoxes(
    id: number,
    start: number,
    end: number,
    height: number,
    widest: boolean,
  ): FemtovgTextBox[];
  /** The text position nearest a point, and the grapheme there. */
  paragraphPosition(
    id: number,
    x: number,
    y: number,
  ): { readonly offset: number; readonly upstream: boolean; readonly grapheme?: FemtovgGrapheme };
  /** The grapheme at a UTF-16 offset, unless no line shows it. */
  paragraphGrapheme(id: number, offset: number): FemtovgGrapheme | undefined;
  paragraphWord(id: number, offset: number): { readonly start: number; readonly end: number };
  /** The line that holds a UTF-16 offset, or -1. */
  paragraphLine(id: number, offset: number): number;
  textStats(): FemtovgTextStats;
  dispose(): void;
}

/** A part of a frame in target pixels, at `scale` pixels per frame unit. */
export interface FemtovgRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

export interface FemtovgSurface {
  /** The API the surface was opened for. */
  readonly api: FemtovgApi;
  /** The API of the adapter wgpu draws with. A surface never opens with another than `api`. */
  readonly backend: FemtovgApi;
  /** The wgpu backend, the canvas format and what the adapter says of itself. */
  readonly description: string;
  /** The largest backing width or height the GPU accepts. */
  readonly maxDimension: number;
  /** Keep a picture's Web frame bytes so later frames can draw it by identity. */
  registerPicture(id: number, generation: number, frame: Uint8Array): void;
  releasePicture(id: number): void;
  /** Keep a decoded image as a texture: premultiplied sRGB RGBA rows. */
  registerImage(
    id: number,
    generation: number,
    width: number,
    height: number,
    pixels: Uint8Array,
  ): void;
  /**
   * Keep image `stored` of a view's resource store as the texture of image `id`. The pixels
   * stay in the store, which gives them again to the surface that follows a loss.
   */
  registerStoredImage(
    id: number,
    generation: number,
    resources: FemtovgResources,
    stored: number,
  ): void;
  /**
   * Draw a recorded frame into a `width` by `height` texture of its own, one pixel a frame
   * unit, and keep the texture as image `id`: later frames draw it by identity and nothing is
   * read back. The recording draws with what the surface holds and fails as `stage` does.
   */
  renderImage(
    id: number,
    generation: number,
    frame: Uint8Array,
    width: number,
    height: number,
  ): FemtovgFrameResult;
  /**
   * Read back an image `renderImage` drew: premultiplied RGBA rows, top row first. The GPU
   * copies them into a buffer and maps it, so nothing waits on the main thread; on WebGL2 the
   * promise settles from a later `poll`.
   */
  readImage(id: number): Promise<Uint8Array>;
  /**
   * Draw a region of a frame, in target pixels, and return it before this returns:
   * premultiplied RGBA rows, top row first. The surface's canvas keeps what it shows. It fails
   * as `stage` does, and it waits for the GPU: read an image with `readImage` instead where the
   * pixels may come later.
   */
  drawNow(frame: Uint8Array, region: FemtovgRegion): Uint8Array;
  releaseImage(id: number): void;
  /**
   * Hold paragraph `stored` of a view's resource store as paragraph `id`, which frames name
   * with `generation`. Nothing is copied or uploaded: the surface shares the layout and draws
   * its glyphs with the fonts the layout chose.
   */
  registerStoredParagraph(
    id: number,
    generation: number,
    resources: FemtovgResources,
    stored: number,
  ): void;
  releaseParagraph(id: number): void;
  takeTextureStats(): FemtovgTextureStats;
  /**
   * Check the WGSL entry point and bindings, then register the program as `id`.
   * The pipeline is built on first use. Device errors surface through `takeFault`.
   */
  registerProgram(id: number, program: FemtovgEffectProgram): void;
  /**
   * Draw one Web frame. The GPU work is still pending when this returns. A frame that names a
   * paragraph the surface lacks, or whose glyphs femtovg cannot draw (`frame-glyphs`), fails
   * before anything reaches the GPU.
   */
  submit(frame: Uint8Array, target: FemtovgTarget): FemtovgFrameResult;
  /**
   * Build and check one Web frame as `submit` does, without drawing it. `present` draws it
   * and `discard` drops it. A frame drawn on several surfaces is staged on each before any
   * draws, so one a surface refuses reaches none. Releasing a resource drops a staged frame.
   */
  stage(frame: Uint8Array, target: FemtovgTarget): FemtovgFrameResult;
  /** Draw the staged frame. */
  present(): void;
  discard(): void;
  /**
   * Sequences of the frames the GPU finished since the last call. Nothing else tells that a
   * frame is done, and nothing waits for one: a surface disposed with frames in flight leaves
   * them to the GPU.
   */
  poll(): readonly number[];
  /** Why the surface cannot draw any more, once its device or context is gone. */
  lost(): string | undefined;
  /** The first GPU error since the last call. WebGPU reports them after the submit. */
  takeFault(): string | undefined;
  dispose(): void;
}

export interface FemtovgRuntime {
  readonly identity: string;
  readonly manifest: FemtovgRuntimeManifest;
  open(canvas: HTMLCanvasElement, api: FemtovgApi): Promise<FemtovgSurface>;
  /** Open the resource store of one view. Needs no canvas and no GPU. */
  openResources(): FemtovgResources;
}

interface WasmResources {
  contains(
    codes: Uint8Array,
    values: Float64Array,
    even_odd: boolean,
    x: number,
    y: number,
  ): boolean;
  add_image(
    id: number,
    width: number,
    height: number,
    pixels: Uint8Array,
    straight: boolean,
    target_width: number,
    target_height: number,
  ): void;
  decode_image(id: number, bytes: Uint8Array): Uint32Array;
  image_pixels(id: number): Uint8Array;
  image_png(id: number): Uint8Array;
  release_image(id: number): boolean;
  stats(): Float64Array;
  add_font(id: number, bytes: Uint8Array, family: string | undefined): string;
  release_font(id: number): boolean;
  open_font_set(id: number, fonts: Uint32Array): void;
  close_font_set(id: number): boolean;
  shape_text(
    id: number,
    fonts: number,
    text: string,
    strings: string,
    numbers: Float64Array,
  ): Uint32Array;
  release_shaped(id: number): boolean;
  layout_paragraph(id: number, shaped: number, width: number): Float64Array;
  release_paragraph(id: number): boolean;
  paragraph_boxes(
    id: number,
    start: number,
    end: number,
    height: number,
    widest: boolean,
  ): Float64Array;
  paragraph_position(id: number, x: number, y: number): Float64Array;
  paragraph_grapheme(id: number, offset: number): Float64Array;
  paragraph_word(id: number, offset: number): Uint32Array;
  paragraph_line(id: number, offset: number): number;
  text_stats(): Float64Array;
  free(): void;
}
interface WasmCodec {
  width(): number;
  height(): number;
  media_type(): string;
  oriented(): boolean;
  duration(index: number): number;
  frame_count(): number;
  repetition_count(): number;
  next_frame(
    resources: WasmResources,
    id: number,
    target_width: number,
    target_height: number,
  ): number;
  free(): void;
}

interface WasmSurface {
  backend(): string;
  describe(): string;
  max_dimension(): number;
  register_picture(id: number, generation: number, bytes: Uint8Array): void;
  release_picture(id: number): boolean;
  register_image(
    id: number,
    generation: number,
    width: number,
    height: number,
    pixels: Uint8Array,
  ): void;
  register_stored_image(
    id: number,
    generation: number,
    resources: WasmResources,
    stored: number,
  ): void;
  render_image(
    id: number,
    generation: number,
    bytes: Uint8Array,
    width: number,
    height: number,
  ): Float64Array;
  read_image(id: number): Promise<Uint8Array>;
  draw_now(
    frame: Uint8Array,
    left: number,
    top: number,
    width: number,
    height: number,
    scale: number,
  ): Uint8Array;
  release_image(id: number): boolean;
  register_stored_paragraph(
    id: number,
    generation: number,
    resources: WasmResources,
    stored: number,
  ): void;
  release_paragraph(id: number): boolean;
  take_texture_stats(): Float64Array;
  register_program(
    id: number,
    wgsl: string | undefined,
    entry_point: string,
    wgsl_inputs: number,
    wgsl_parameters: number,
    parameter_bytes: number,
    spans: Uint32Array,
    floats: Uint32Array | undefined,
  ): void;
  submit(
    bytes: Uint8Array,
    width: number,
    height: number,
    left: number,
    right: number,
    bottom: number,
    scale: number,
  ): Float64Array;
  stage(
    bytes: Uint8Array,
    width: number,
    height: number,
    left: number,
    right: number,
    bottom: number,
    scale: number,
  ): Float64Array;
  present(): void;
  discard(): void;
  poll(): Float64Array;
  lost(): string | undefined;
  take_fault(): string | undefined;
  free(): void;
}
interface WasmModule {
  default(input: { module_or_path: BufferSource }): Promise<unknown>;
  abi_version(): number;
  take_panic(): string | undefined;
  open_webgpu(canvas: HTMLCanvasElement): Promise<WasmSurface>;
  open_webgl2(canvas: HTMLCanvasElement): Promise<WasmSurface>;
  open_resources(): WasmResources;
  open_codec(bytes: Uint8Array): WasmCodec;
  encode_png(width: number, height: number, pixels: Uint8Array): Uint8Array;
}

const abi = 9;
const files = ['femtovg-web.mjs', 'femtovg-web.wasm'] as const;
const maxFileBytes = 16 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/;
const version = /^\d+\.\d+\.\d+$/;

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  // Pages served without TLS have no SubtleCrypto.
  const hash = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    : portableSha256(bytes);
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Returns the identity of the runtime: the hashes of its two files. */
export function checkFemtovgManifest(root: URL, manifest: FemtovgRuntimeManifest): string {
  if (
    !root.pathname.endsWith('/') ||
    root.search ||
    root.hash ||
    manifest?.schema !== 'urivf.femtovg/v1' ||
    manifest.abi !== abi ||
    !version.test(manifest.version) ||
    !['femtovg', 'wgpu', 'parley', 'wasmBindgen'].every((name) =>
      version.test(manifest.engine?.[name as keyof FemtovgRuntimeManifest['engine']] ?? ''),
    ) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== files.length ||
    files.some((id, index) => {
      const file = manifest.files[index];
      return file?.id !== id || file.path !== id || !hex.test(file.sha256);
    })
  )
    throw new FemtovgError('manifest', 'Invalid femtovg runtime manifest');
  return manifest.files.map((file) => file.sha256).join('/');
}

async function read(root: URL, file: FemtovgRuntimeManifest['files'][number]) {
  const url = new URL(file.path, root);
  let response: Response;
  try {
    response = await fetch(url, { redirect: 'error' });
  } catch (error) {
    throw new FemtovgError('missing-file', `femtovg runtime file ${file.id} could not be fetched`, {
      cause: error,
    });
  }
  if (!response.ok)
    throw new FemtovgError(
      'missing-file',
      `femtovg runtime file ${file.id}: HTTP ${response.status}`,
    );
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > maxFileBytes)
    throw new FemtovgError(
      'integrity',
      `femtovg runtime file ${file.id} has ${bytes.byteLength} bytes`,
    );
  const actual = await sha256(bytes);
  if (actual !== file.sha256)
    throw new FemtovgError(
      'integrity',
      `femtovg runtime file ${file.id} SHA-256: expected ${file.sha256}, received ${actual}`,
    );
  return bytes;
}

const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number') : [];

async function instantiate(
  root: URL,
  manifest: FemtovgRuntimeManifest,
  identity: string,
): Promise<FemtovgRuntime> {
  const [script, wasm] = await Promise.all(manifest.files.map((file) => read(root, file)));
  const url = URL.createObjectURL(new Blob([script!], { type: 'text/javascript' }));
  let module: WasmModule;
  try {
    module = (await import(/* @vite-ignore */ url)) as WasmModule;
    await module.default({ module_or_path: wasm! });
  } catch (error) {
    throw new FemtovgError('module', 'femtovg runtime module failed to start', { cause: error });
  } finally {
    URL.revokeObjectURL(url);
  }
  return bindFemtovgModule(module, manifest, identity);
}

/**
 * The runtime of a module already started. `loadFemtovg` ends here; a test that starts the
 * module itself, where no page fetches it, begins here.
 */
export function bindFemtovgModule(
  started: unknown,
  manifest: FemtovgRuntimeManifest,
  identity: string,
): FemtovgRuntime {
  const module = started as WasmModule;
  if (module.abi_version() !== manifest.abi)
    throw new FemtovgError('module', 'femtovg runtime module ABI differs from its manifest');

  // A trap leaves the module's memory in an unknown state, so nothing calls into it again.
  let trapped: FemtovgError | undefined;
  function failure(error: unknown): FemtovgError {
    if (error instanceof FemtovgError) return error;
    const stage = (error as { stage?: unknown } | null)?.stage;
    if (error instanceof Error && typeof stage === 'string') {
      const details = error as Error & {
        opcodes?: unknown;
        pictures?: unknown;
        count?: unknown;
        reasons?: unknown;
      };
      return new FemtovgError(
        stage as FemtovgFailureStage,
        error.message,
        { cause: error },
        stage === 'frame-unsupported'
          ? {
              count: typeof details.count === 'number' ? details.count : 0,
              opcodes: numbers(details.opcodes),
              pictures: numbers(details.pictures),
              reasons: Array.isArray(details.reasons)
                ? details.reasons.filter((item): item is string => typeof item === 'string')
                : [],
            }
          : undefined,
      );
    }
    let panic: string | undefined;
    try {
      panic = module.take_panic();
    } catch {
      // The trap already explains the failure.
    }
    return (trapped = new FemtovgError(
      'panic',
      panic ?? (error instanceof Error ? error.message : String(error)),
      { cause: error },
    ));
  }
  function call<T>(run: () => T): T {
    if (trapped) throw trapped;
    try {
      return run();
    } catch (error) {
      throw failure(error);
    }
  }

  /** The module's store behind each open one, for a surface that takes an image from it. */
  const stores = new WeakMap<FemtovgResources, WasmResources>();
  function openResources(): FemtovgResources {
    const store = call(() => module.open_resources());
    let open = true;
    const codecs = new Set<WasmCodec>();
    const live = <T>(run: () => T): T => {
      if (!open) throw new FemtovgError('image-size', 'The resource store is closed');
      return call(run);
    };
    const resources: FemtovgResources = {
      contains: (codes, values, evenOdd, x, y) =>
        live(() => store.contains(codes, values, evenOdd, x, y)),
      addImage(id, width, height, pixels, options) {
        const target = options?.target;
        live(() =>
          store.add_image(
            id,
            width,
            height,
            pixels,
            options?.straight === true,
            target?.width ?? 0,
            target?.height ?? 0,
          ),
        );
      },
      decodeImage(id, bytes) {
        const [width = 0, height = 0] = live(() => store.decode_image(id, bytes));
        return { width, height };
      },
      imagePixels: (id) => live(() => store.image_pixels(id)),
      imagePng: (id) => live(() => store.image_png(id)),
      releaseImage(id) {
        if (open && !trapped) call(() => store.release_image(id));
      },
      openCodec(bytes) {
        const codec = live(() => module.open_codec(bytes));
        codecs.add(codec);
        const read = <T>(run: () => T): T => {
          if (!codecs.has(codec))
            throw new FemtovgError('image-decode', 'The image codec is closed');
          return call(run);
        };
        return {
          width: read(() => codec.width()),
          height: read(() => codec.height()),
          mediaType: read(() => codec.media_type()),
          oriented: read(() => codec.oriented()),
          frameCount: read(() => codec.frame_count()),
          repetitionCount: read(() => codec.repetition_count()),
          duration: (index) => read(() => codec.duration(index)),
          nextFrame: (id, target) =>
            read(() => codec.next_frame(store, id, target?.width ?? 0, target?.height ?? 0)),
          dispose() {
            if (codecs.delete(codec) && !trapped) call(() => codec.free());
          },
        };
      },
      encodePng: (width, height, pixels) => live(() => module.encode_png(width, height, pixels)),
      stats() {
        const [images = 0, bytes = 0] = open && !trapped ? call(() => store.stats()) : [];
        return { images, bytes };
      },
      addFont: (id, bytes, family) => live(() => store.add_font(id, bytes, family)),
      releaseFont(id) {
        if (open && !trapped) call(() => store.release_font(id));
      },
      openFontSet: (id, fonts) => live(() => store.open_font_set(id, Uint32Array.from(fonts))),
      closeFontSet(id) {
        if (open && !trapped) call(() => store.close_font_set(id));
      },
      shapeText(id, fonts, text, strings, numbers) {
        if (strings.some((value) => value.includes('\0')))
          throw new FemtovgError('text-spec', 'A text names a string that holds NUL');
        return live(() => store.shape_text(id, fonts, text, strings.join('\0'), numbers));
      },
      releaseShaped(id) {
        if (open && !trapped) call(() => store.release_shaped(id));
      },
      layoutParagraph(id, shaped, width) {
        const values = live(() => store.layout_paragraph(id, shaped, width));
        const at = (index: number) => values[index] ?? 0;
        const lines: FemtovgParagraphLine[] = [];
        let next = 10;
        for (let line = 0; line < at(8); line++, next += 9)
          lines.push({
            start: at(next),
            end: at(next + 1),
            baseline: at(next + 2),
            ascent: at(next + 3),
            descent: at(next + 4),
            height: at(next + 5),
            left: at(next + 6),
            width: at(next + 7),
            hardBreak: at(next + 8) !== 0,
          });
        return {
          height: at(0),
          alphabeticBaseline: at(1),
          ideographicBaseline: at(2),
          minIntrinsicWidth: at(3),
          maxIntrinsicWidth: at(4),
          longestLine: at(5),
          overflow: at(6) !== 0,
          unresolved: at(7),
          lines,
          placeholders: textBoxes(values.subarray(next, next + at(9) * 5)),
        };
      },
      releaseParagraph(id) {
        if (open && !trapped) call(() => store.release_paragraph(id));
      },
      paragraphBoxes: (id, start, end, height, widest) =>
        textBoxes(live(() => store.paragraph_boxes(id, start, end, height, widest))),
      paragraphPosition(id, x, y) {
        const values = live(() => store.paragraph_position(id, x, y));
        const grapheme = graphemeOf(values.subarray(2));
        return {
          offset: values[0] ?? 0,
          upstream: values[1] === 1,
          ...(grapheme ? { grapheme } : {}),
        };
      },
      paragraphGrapheme: (id, offset) =>
        graphemeOf(live(() => store.paragraph_grapheme(id, offset))),
      paragraphWord(id, offset) {
        const [start = 0, end = 0] = live(() => store.paragraph_word(id, offset));
        return { start, end };
      },
      paragraphLine: (id, offset) => live(() => store.paragraph_line(id, offset)),
      textStats() {
        const [fonts = 0, fontBytes = 0, fontSets = 0, shaped = 0, paragraphs = 0, bytes = 0] =
          open && !trapped ? call(() => store.text_stats()) : [];
        return { fonts, fontBytes, fontSets, shaped, paragraphs, paragraphBytes: bytes };
      },
      dispose() {
        if (!open) return;
        open = false;
        stores.delete(resources);
        if (trapped) return;
        for (const codec of codecs) call(() => codec.free());
        codecs.clear();
        call(() => store.free());
      },
    };
    stores.set(resources, store);
    return resources;
  }

  return Object.freeze({
    identity,
    manifest,
    openResources,
    async open(canvas: HTMLCanvasElement, api: FemtovgApi): Promise<FemtovgSurface> {
      if (trapped) throw trapped;
      // wgpu checks the WebGL2 context against this window's constructors and traps on a
      // canvas that belongs to another window.
      if (api === 'webgl2' && !(canvas instanceof HTMLCanvasElement))
        throw new FemtovgError(
          'canvas-realm',
          'femtovg WebGL2 needs a canvas created by the window that loaded the runtime',
        );
      let surface: WasmSurface;
      try {
        surface = await (api === 'webgpu'
          ? module.open_webgpu(canvas)
          : module.open_webgl2(canvas));
      } catch (error) {
        throw failure(error);
      }
      let open = true;
      // The module refuses an adapter of another API itself; this is what it opened.
      const backend = call(() => surface.backend()) as FemtovgApi;
      const description = call(() => surface.describe());
      const maxDimension = call(() => surface.max_dimension());
      type Draw = (
        bytes: Uint8Array,
        width: number,
        height: number,
        left: number,
        right: number,
        bottom: number,
        scale: number,
      ) => Float64Array;
      const described = (result: Float64Array): FemtovgFrameResult => {
        const at = (index: number) => result[index] ?? 0;
        return {
          sequence: at(0),
          drawn: at(1),
          paragraphs: at(2),
          glyphs: at(12),
          passes: at(3),
          effects: {
            backdrops: at(4),
            filteredLayers: at(5),
            isolatedLayers: at(6),
            appPrograms: at(7),
            counterparts: at(8),
            builtins: at(9),
            femtovgBlurs: at(10),
            shaderPaints: at(11),
          },
        };
      };
      const frameResult = (draw: Draw, frame: Uint8Array, target: FemtovgTarget) =>
        described(
          call(() =>
            draw(
              frame,
              target.width,
              target.height,
              target.left,
              target.right,
              target.bottom,
              target.scale,
            ),
          ),
        );
      return {
        api,
        backend,
        description,
        maxDimension,
        registerPicture: (id, generation, frame) =>
          call(() => surface.register_picture(id, generation, frame)),
        releasePicture(id) {
          if (open) call(() => surface.release_picture(id));
        },
        registerImage: (id, generation, width, height, pixels) =>
          call(() => surface.register_image(id, generation, width, height, pixels)),
        registerStoredImage(id, generation, resources, stored) {
          const held = stores.get(resources);
          if (!held)
            throw new FemtovgError('image-size', 'The resource store is closed or foreign');
          call(() => surface.register_stored_image(id, generation, held, stored));
        },
        renderImage: (id, generation, frame, width, height) =>
          described(call(() => surface.render_image(id, generation, frame, width, height))),
        async readImage(id) {
          if (!open) throw new FemtovgError('surface-lost', 'the surface is closed');
          try {
            return await call(() => surface.read_image(id));
          } catch (error) {
            throw failure(error);
          }
        },
        drawNow: (frame, { x, y, width, height, scale }) =>
          call(() => surface.draw_now(frame, x, y, width, height, scale)),
        releaseImage(id) {
          if (open) call(() => surface.release_image(id));
        },
        registerStoredParagraph(id, generation, resources, stored) {
          const store = stores.get(resources);
          if (!store) throw new FemtovgError('text-stale', 'The resource store is closed');
          call(() => surface.register_stored_paragraph(id, generation, store, stored));
        },
        releaseParagraph(id) {
          if (open) call(() => surface.release_paragraph(id));
        },
        takeTextureStats() {
          const [
            images = 0,
            imageBytes = 0,
            paragraphs = 0,
            glyphPictures = 0,
            glyphPictureBytes = 0,
            glyphAtlasBytes = 0,
            shapePictures = 0,
            shapePictureBytes = 0,
            shapePicturesDrawn = 0,
            shapePicturesMade = 0,
            shapesBlurred = 0,
          ] = open ? call(() => surface.take_texture_stats()) : [];
          return {
            images,
            imageBytes,
            paragraphs,
            glyphPictures,
            glyphPictureBytes,
            glyphAtlasBytes,
            shapePictures,
            shapePictureBytes,
            shapePicturesDrawn,
            shapePicturesMade,
            shapesBlurred,
          };
        },
        registerProgram(id, program) {
          const { wgsl, std140 } = program;
          call(() =>
            surface.register_program(
              id,
              wgsl?.source,
              wgsl?.entryPoint ?? '',
              wgsl ? (wgsl.texture ? 1 : 0) | (wgsl.sampler ? 2 : 0) | (wgsl.frame ? 4 : 0) : 0,
              wgsl?.parameters ?? 0,
              std140,
              Uint32Array.from(program.spans),
              program.floats ? Uint32Array.from(program.floats) : undefined,
            ),
          );
        },
        submit: (frame, target) => frameResult(surface.submit.bind(surface), frame, target),
        stage: (frame, target) => frameResult(surface.stage.bind(surface), frame, target),
        present() {
          call(() => surface.present());
        },
        discard() {
          call(() => surface.discard());
        },
        poll: () => (open ? Array.from(call(() => surface.poll())) : []),
        lost: () => (open ? call(() => surface.lost()) : 'the surface is closed'),
        takeFault: () => (open ? call(() => surface.take_fault()) : undefined),
        dispose() {
          if (!open) return;
          open = false;
          if (!trapped) call(() => surface.free());
        },
      };
    },
  });
}

let cache: { readonly key: string; readonly runtime: Promise<FemtovgRuntime> } | undefined;

/**
 * Fetches, verifies and starts the runtime under `root`. Every caller on the page shares one
 * module, so preparing early and opening later starts it once.
 */
export function loadFemtovg(root: URL, manifest: FemtovgRuntimeManifest): Promise<FemtovgRuntime> {
  let identity: string;
  try {
    identity = checkFemtovgManifest(root, manifest);
  } catch (error) {
    return Promise.reject(error);
  }
  const key = root.href + '#' + identity;
  if (cache) {
    if (cache.key !== key)
      return Promise.reject(
        new FemtovgError('manifest', 'femtovg runtime changes require a page reload'),
      );
    return cache.runtime;
  }
  const runtime = instantiate(root, manifest, identity);
  cache = { key, runtime };
  void runtime.catch(() => {
    if (cache?.runtime === runtime) cache = undefined;
  });
  return runtime;
}
