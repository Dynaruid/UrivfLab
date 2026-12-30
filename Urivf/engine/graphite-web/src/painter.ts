// SPDX-License-Identifier: BSD-3-Clause
// Replays the commands of a frame on a Skia canvas, with the calls CanvasKit is given for the
// Ganesh renderer (`engine/skia-web/src/replay.ts`).
//
// A frame without scene effects is recorded as a picture when it is staged, so everything it
// needs is made and checked before a texture is asked for. A frame with them is read whole
// then, and drawn on the texture itself when it is presented: an effect reads what was drawn
// before it, which no recording holds. Such a frame is drawn as the Ganesh renderer draws it
// (`engine/skia-web/src/scene-effects.ts`): a backdrop effect samples a copy of the pixels
// under it, a layer with an effect is drawn on a surface of its own first, and so is a layer
// that holds something that reads the drawing. An effect of WGSL runs in a pass of the page's
// between two submits of Skia's (`passes.ts`).
import { blendModes } from '@urivf/core/ui/paint';
import type { PaintSnapshot } from '@urivf/core/ui/paint';
import { filterQualities, tileModes } from '@urivf/core/ui/paint-effects-data';
import type {
  ImageFilterSnapshot,
  RuntimeFilterSnapshot,
  VariableBlurFilterSnapshot,
} from '@urivf/core/ui/paint-effects-data';
import type { PaintCommand, PaintFrame, ResourceId } from '@urivf/core/ui/types';
import backdropMix from '../assets/shaders/backdrop_mix.sksl';
import boundedBlur from '../assets/shaders/bounded_blur.sksl';
import type { GpuTexture } from './gpu.ts';
import { Arena, imageFilter, nativePaint, PaintError, rgba, sampling } from './paint.ts';
import type { PaintSources, RuntimeProgram } from './paint.ts';
import { nativePath } from './path.ts';
import { frameBlock, parameterBlock } from './programs.ts';
import type { Payload, ProgramEntry } from './programs.ts';
import {
  areaOf,
  emptyArea,
  gridLocal,
  gridOf,
  gridOfPixels,
  identity3,
  intersect,
  invert3,
  multiply3,
  scale3,
  translate3,
} from './scene.ts';
import type { Area, Bounds, Grid, Matrix, Scene, Target } from './scene.ts';
import { drawShadow } from './shadow.ts';
import type { ShadowHost } from './shadow.ts';
import type { Skia } from './skia.ts';
import { variableBlurShader, variableBlurSources } from './variable-blur.ts';

type Command = PaintCommand;

/** An image a surface holds as a texture Skia draws. */
export interface ImageEntry {
  readonly generation: number;
  /** The handle of Skia's store. */
  readonly handle: number;
  readonly width: number;
  readonly height: number;
}

/** What a frame holds, as `EngineFrameResult` tells it. */
export interface Stats {
  drawn: number;
  paragraphs: number;
  /** Passes of the page's own, for effects of WGSL. */
  passes: number;
  backdrops: number;
  filteredLayers: number;
  isolatedLayers: number;
  appPrograms: number;
  counterparts: number;
  builtins: number;
  shaderPaints: number;
  /** Commands that read the drawing, or draw through a pass: no recording holds them. */
  scene: number;
}

export const noStats = (): Stats => ({
  drawn: 0,
  paragraphs: 0,
  passes: 0,
  backdrops: 0,
  filteredLayers: 0,
  isolatedLayers: 0,
  appPrograms: 0,
  counterparts: 0,
  builtins: 0,
  shaderPaints: 0,
  scene: 0,
});

const statNames = Object.keys(noStats()) as (keyof Stats)[];

/** A picture a surface holds: its commands, and what replaying them once found. */
export interface PictureEntry {
  readonly generation: number;
  readonly frame: PaintFrame;
  /** Skia's recording of the commands, made the first time the picture is drawn. */
  recorded?: number;
  /**
   * The images and pictures the recording draws, with those of the pictures inside it. The
   * recording holds Skia's objects of them, so it ends when the surface gives one of them up.
   */
  uses?: ReadonlySet<string>;
  /** A transform inside moves content off its plane, so the transform around it matters. */
  deep?: boolean;
  /**
   * It casts a shadow, which is drawn in the pixels of the device: the recording is good
   * under `linear` alone, what the transform around it does besides moving.
   */
  shadowed?: boolean;
  linear?: readonly number[] | undefined;
  /** What reading the picture found, while the surface holds what it held then. */
  checked?: {
    readonly epoch: number;
    /** How deep pictures nest inside it. */
    readonly depth: number;
    readonly stats: Readonly<Stats>;
  };
}

/** A paragraph a surface holds: the layout of the view's store, drawn on this surface. */
export interface ParagraphEntry {
  readonly generation: number;
  /** Why the renderer cannot draw one of the paints of its text. */
  readonly refusal: string | undefined;
  /** Draws the paragraph with its corner at a point of the canvas. */
  draw(canvas: number, x: number, y: number): void;
}

/** What a surface holds for the frames it draws. */
export interface Library {
  readonly skia: Skia;
  /** Counts the changes of what the surface holds. */
  readonly epoch: number;
  /**
   * The image frames name so. With `kept`, also one the surface gave up that the recording
   * of a picture still draws.
   */
  image(resource: ResourceId, kept?: boolean): ImageEntry | undefined;
  picture(resource: ResourceId): PictureEntry | undefined;
  paragraph(resource: ResourceId): ParagraphEntry | undefined;
  /** The compiled SkSL. `internal` for the renderer's own, which no app's budget counts. */
  effect(source: string, internal?: boolean): RuntimeProgram;
  /** The registered program a frame names by its description. */
  program(text: string): ProgramEntry | undefined;
}

/** Commands a frame holds that the renderer cannot draw. */
export class Refusal {
  count = 0;
  readonly opcodes = new Set<number>();
  readonly reasons = new Set<string>();
  /** Picture identities around the first refused command, outermost first. */
  pictures: readonly number[] | undefined;

  add(opcode: number, reason: string, pictures: readonly number[]): void {
    this.count++;
    this.opcodes.add(opcode);
    this.reasons.add(reason);
    this.pictures ??= [...pictures];
  }
}

/** A resource a frame names that the surface does not hold. */
export class MissingResource extends Error {}
/** A frame that nests or repeats pictures past what one frame may expand to. */
export class PictureBudget extends Error {}
/** A picture that cannot be recorded apart from the drawing around it. */
class Unrecordable extends Error {}

/** The Web frame wire opcode of each command, for what a refusal names. */
const opcodes: Readonly<Record<Command['op'], number>> = {
  clear: 1,
  save: 2,
  restore: 3,
  transform: 4,
  clip: 5,
  rect: 6,
  rrect: 7,
  image: 8,
  paragraph: 9,
  drawRect: 11,
  drawRRect: 12,
  drawOval: 13,
  drawLine: 14,
  saveLayer: 15,
  clipRect: 16,
  clipRRect: 17,
  drawPath: 21,
  clipPath: 22,
  drawImageRect: 31,
  drawImageNine: 33,
  drawPicture: 35,
  drawShadow: 36,
  drawPaint: 37,
  saveBackdropFilter: 38,
};

const maxPictureDepth = 32;
const maxExpandedCommands = 1 << 20;
/** The cull rectangle of a recording: nothing a frame draws is outside it. */
const everywhere = [-1e7, -1e7, 2e7, 2e7] as const;
/** `SkTileMode`. */
const clamp = 0,
  decal = 3;

const identity = (): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** `a` then-applied-to `b`: column-major 4x4, as frames carry them. */
function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = identity();
  for (let column = 0; column < 4; column++)
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[column * 4 + k]!;
      out[column * 4 + row] = sum;
    }
  return out;
}

/** What a 4x4 transform does to the plane, row by row. */
const plane = (t: readonly number[]): number[] => [
  t[0]!,
  t[4]!,
  t[12]!,
  t[1]!,
  t[5]!,
  t[13]!,
  t[3]!,
  t[7]!,
  t[15]!,
];

/** Whether a transform takes points of the plane off it. */
const leavesPlane = (m: readonly number[]): boolean => m[2] !== 0 || m[6] !== 0 || m[14] !== 0;
/** Whether a transform places a point by how far off the plane it is. */
const readsDepth = (m: readonly number[]): boolean => m[8] !== 0 || m[9] !== 0 || m[11] !== 0;
const projects = (m: Matrix): boolean => m[6] !== 0 || m[7] !== 0 || m[8] !== 1;

const identityOf = (resource: ResourceId): number =>
  Number(resource.id.slice(resource.id.indexOf(':') + 1));

function describeResource(kind: string, resource: ResourceId): string {
  return `${kind} ${resource.id.slice(resource.id.indexOf(':') + 1)} generation ${resource.generation} is not registered`;
}

// ---- Filters the surface runs itself.

/** A filter that reads the scene through a program or bounds, which Skia cannot run itself. */
type SceneFilter =
  | {
      readonly kind: 'bounded';
      readonly bounds: Bounds;
      readonly sigmaX: number;
      readonly sigmaY: number;
    }
  | { readonly kind: 'variable'; readonly filter: VariableBlurFilterSnapshot }
  /** SkSL, with the layer or the backdrop as its one child. */
  | { readonly kind: 'runtime'; readonly filter: RuntimeFilterSnapshot }
  /** A registered program of WGSL. */
  | { readonly kind: 'program'; readonly filter: RuntimeFilterSnapshot };

function isScene(filter: ImageFilterSnapshot): boolean {
  return (
    filter.kind === 'runtimeFilter' ||
    filter.kind === 'variableBlur' ||
    (filter.kind === 'blur' && filter.bounds !== null)
  );
}

/** The scene effect of a filter, why the renderer refuses the filter, or nothing. */
function sceneFilter(
  filter: ImageFilterSnapshot | null | undefined,
): SceneFilter | string | undefined {
  if (!filter) return undefined;
  switch (filter.kind) {
    case 'runtimeFilter':
      if (filter.gpu !== undefined) return { kind: 'program', filter };
      // A frame for this renderer names the WGSL of such an effect.
      if (filter.webGL2 !== undefined) return 'backdrop effect written with its WebGL2 program';
      return filter.source ? { kind: 'runtime', filter } : 'runtime effect without SkSL';
    case 'variableBlur':
      return { kind: 'variable', filter };
    case 'blur':
      return filter.bounds
        ? { kind: 'bounded', bounds: filter.bounds, sigmaX: filter.sigmaX, sigmaY: filter.sigmaY }
        : undefined;
    case 'compose':
      return composed(filter.outer) ?? composed(filter.inner);
    default:
      return undefined;
  }
}

/** Why a filter inside a composed one is refused, if it is. */
function composed(filter: ImageFilterSnapshot): string | undefined {
  switch (filter.kind) {
    case 'runtimeFilter':
      return 'runtime filter inside a composed filter';
    case 'variableBlur':
      return 'variable blur inside a composed filter';
    case 'blur':
      return filter.bounds ? 'bounded blur inside a composed filter' : undefined;
    case 'compose':
      return composed(filter.outer) ?? composed(filter.inner);
    default:
      return undefined;
  }
}

/** Where an effect draws, and how far beyond that it reads, in local units. */
function extentOf(scene: SceneFilter): { readonly bounds: Bounds; readonly padding: number } {
  switch (scene.kind) {
    case 'bounded':
      return { bounds: scene.bounds, padding: Math.max(scene.sigmaX, scene.sigmaY) * 2.5 };
    case 'variable':
      return {
        bounds: scene.filter.bounds,
        padding: 3 * Math.max(scene.filter.startSigma, scene.filter.endSigma),
      };
    default:
      return { bounds: scene.filter.bounds, padding: scene.filter.samplingRadius };
  }
}

const payloadOf = (filter: RuntimeFilterSnapshot): Payload =>
  filter.gpuInput
    ? { kind: 'bytes', values: filter.gpuInput.bytes }
    : { kind: 'floats', values: filter.uniforms };

/** Why the renderer cannot draw text with a paint, if it cannot. */
export function paintRefusal(paint: PaintSnapshot): string | undefined {
  if (paint.shader?.kind === 'runtime' && (paint.shader.gpu !== undefined || !paint.shader.source))
    return 'runtime shader without SkSL';
  const filter = paint.imageFilter;
  if (!filter) return undefined;
  const scene = sceneFilter(filter);
  if (typeof scene === 'string') return scene;
  switch (scene?.kind) {
    case 'bounded':
      return 'bounded blur';
    case 'variable':
      return 'variable blur';
    case 'runtime':
    case 'program':
      return 'runtime effect filter';
    default:
      return undefined;
  }
}

/** Checks SkSL a frame runs: that it compiles, and takes what the frame gives it. */
function checkSksl(
  library: Library,
  source: string,
  uniforms: number,
  children: number,
  internal = false,
): void {
  const effect = library.effect(source, internal);
  if (effect.floats !== uniforms)
    throw new PaintError(
      `Runtime effect expects ${effect.floats} float values, received ${uniforms}`,
    );
  const declared = source.match(/\buniform\s+shader\s+\w+/g)?.length ?? 0;
  if (declared !== children)
    throw new PaintError(
      `Runtime effect samples ${declared} shaders where the frame gives it ${children}`,
    );
}

/**
 * The program a frame names, checked against what the frame gives it. False when the renderer
 * refuses the command.
 */
function checkProgram(
  library: Library,
  text: string,
  payload: Payload,
  input: boolean,
  refuse: (reason: string) => void,
): boolean {
  const entry = library.program(text);
  if (!entry) throw new MissingResource('an effect program of the frame is not registered');
  const { wgsl } = entry.program;
  if (!wgsl) {
    refuse('backdrop effect without WGSL');
    return false;
  }
  if (!input && wgsl.texture) {
    refuse('shader paint of WGSL that reads an input texture');
    return false;
  }
  const block = parameterBlock(entry.program, payload);
  if (typeof block === 'string') throw new PaintError(`effect program ${entry.id}: ${block}`);
  return true;
}

/**
 * Reads a frame and the pictures it draws without drawing: what the renderer refuses goes to
 * `refusal`, a resource the surface lacks throws. Returns how deep pictures nest in the frame.
 */
export function inspect(
  frame: PaintFrame,
  library: Library,
  refusal: Refusal,
  stats: Stats,
  pictures: number[] = [],
  budget = { left: maxExpandedCommands },
): number {
  if ((budget.left -= frame.commands.length) < 0)
    throw new PictureBudget(`a frame expands to more than ${maxExpandedCommands} commands`);
  stats.drawn += frame.commands.length;
  let deepest = 0;
  for (const command of frame.commands) {
    switch (command.op) {
      case 'paragraph': {
        const entry = library.paragraph(command.resource);
        if (!entry) throw new MissingResource(describeResource('paragraph', command.resource));
        if (entry.refusal) refusal.add(opcodes.paragraph, entry.refusal, pictures);
        stats.paragraphs++;
        break;
      }
      case 'image':
      case 'drawImageRect':
      case 'drawImageNine':
        if (!library.image(command.resource))
          throw new MissingResource(describeResource('image', command.resource));
        break;
      case 'drawPicture': {
        const entry = library.picture(command.resource);
        if (!entry) throw new MissingResource(describeResource('picture', command.resource));
        if (pictures.length >= maxPictureDepth)
          throw new PictureBudget(`pictures nest deeper than ${maxPictureDepth}`);
        const checked = entry.checked;
        // Read before, and nothing it names has changed since; or recorded, and the recording
        // holds what it draws, an image the surface gave up since among it.
        if (checked && (entry.recorded || checked.epoch === library.epoch)) {
          // What was read then lies as deep under this frame as it lay under that one.
          if (pictures.length + 1 + checked.depth > maxPictureDepth)
            throw new PictureBudget(`pictures nest deeper than ${maxPictureDepth}`);
          deepest = Math.max(deepest, 1 + checked.depth);
          if ((budget.left -= checked.stats.drawn) < 0)
            throw new PictureBudget(`a frame expands to more than ${maxExpandedCommands} commands`);
          for (const name of statNames) stats[name] += checked.stats[name];
          break;
        }
        const before = { ...stats },
          refused = refusal.count;
        pictures.push(identityOf(command.resource));
        const depth = inspect(entry.frame, library, refusal, stats, pictures, budget);
        pictures.pop();
        deepest = Math.max(deepest, 1 + depth);
        if (refusal.count === refused) {
          const found = noStats();
          for (const name of statNames) found[name] = stats[name] - before[name];
          entry.checked = { epoch: library.epoch, depth, stats: found };
        }
        break;
      }
    }
    if ('paint' in command) inspectPaint(command, library, refusal, stats, pictures);
  }
  return deepest;
}

function inspectPaint(
  command: Extract<Command, { readonly paint: PaintSnapshot }>,
  library: Library,
  refusal: Refusal,
  stats: Stats,
  pictures: readonly number[],
): void {
  const { paint } = command;
  const code = opcodes[command.op];
  const refuse = (reason: string) => refusal.add(code, reason, pictures);
  const layer = command.op === 'saveLayer' || command.op === 'saveBackdropFilter';
  const scene = sceneFilter(paint.imageFilter);
  if (typeof scene === 'string') return refuse(scene);
  const shader = paint.shader;
  // A pass of its own draws a shader of WGSL.
  let drawn = false;
  if (shader?.kind === 'image' && !library.image(shader.image))
    throw new MissingResource(describeResource('image', shader.image));
  if (shader?.kind === 'runtime') {
    if (shader.gpu !== undefined) {
      if (layer) return refuse('WGSL shader in the paint of a layer');
      const payload: Payload = { kind: 'floats', values: shader.uniforms };
      if (!checkProgram(library, shader.gpu, payload, false, refuse)) return;
      drawn = true;
    } else if (!shader.source) return refuse('runtime shader without SkSL');
    else {
      checkSksl(library, shader.source, shader.uniforms.length, 0);
      stats.shaderPaints++;
    }
  }
  if (scene) {
    // Ganesh draws such a paint without its filter.
    if (!layer) return refuse('scene effect on a command that saves no layer');
    switch (scene.kind) {
      case 'program': {
        const payload = payloadOf(scene.filter);
        if (!checkProgram(library, scene.filter.gpu!, payload, true, refuse)) return;
        stats.passes += 2;
        if (payload.kind === 'bytes') stats.appPrograms++;
        else stats.counterparts++;
        break;
      }
      case 'runtime':
        checkSksl(library, scene.filter.source, scene.filter.uniforms.length, 1);
        stats.builtins++;
        break;
      case 'bounded':
        checkSksl(library, boundedBlur, 9, 1, true);
        stats.builtins++;
        break;
      case 'variable':
        for (const source of variableBlurSources) library.effect(source, true);
        stats.builtins++;
        break;
    }
    stats.scene++;
  }
  if (drawn) {
    stats.passes++;
    stats.shaderPaints++;
    stats.scene++;
  }
  if (command.op === 'saveBackdropFilter') stats.backdrops++;
  else if (command.op === 'saveLayer') {
    if (scene) stats.isolatedLayers++;
    else if (paint.imageFilter) stats.filteredLayers++;
  }
}

// ---- Layers of a frame that hold something no layer of Skia's can.

interface LayerSpan {
  /** The index of the restore that closes the layer, or the length of the frame. */
  readonly end: number;
  /** Something inside reads the drawing, or draws through a pass of the page's. */
  readonly reads: boolean;
}

const plans = new WeakMap<
  PaintFrame,
  { readonly epoch: number; readonly library: Library; readonly spans: Map<number, LayerSpan> }
>();

/** The layers of a frame by the index of the command that saves each. */
function layersOf(frame: PaintFrame, library: Library): ReadonlyMap<number, LayerSpan> {
  const known = plans.get(frame);
  if (known && known.library === library && known.epoch === library.epoch) return known.spans;
  const { commands } = frame;
  const spans = new Map<number, LayerSpan>();
  const scopes: { readonly start: number; reads: boolean }[] = [];
  const close = (end: number) => {
    const scope = scopes.pop();
    if (!scope) return;
    if (commands[scope.start]!.op !== 'save') spans.set(scope.start, { end, reads: scope.reads });
    if (scope.reads && scopes.length) scopes.at(-1)!.reads = true;
  };
  for (const [index, command] of commands.entries()) {
    const parent = scopes.at(-1);
    if (parent && !parent.reads) {
      if (command.op === 'drawPicture')
        parent.reads = (library.picture(command.resource)?.checked?.stats.scene ?? 0) > 0;
      else if ('paint' in command) {
        const shader = command.paint.shader;
        const filter = command.paint.imageFilter;
        parent.reads =
          (shader?.kind === 'runtime' && shader.gpu !== undefined) ||
          (!!filter &&
            isScene(filter) &&
            (command.op === 'saveBackdropFilter' ||
              (filter.kind === 'runtimeFilter' && filter.gpu !== undefined)));
      }
    }
    switch (command.op) {
      case 'save':
      case 'saveLayer':
      case 'saveBackdropFilter':
        scopes.push({ start: index, reads: false });
        break;
      case 'restore':
        close(index);
        break;
    }
  }
  // A layer the frame leaves open ends with the frame.
  while (scopes.length) close(commands.length);
  plans.set(frame, { epoch: library.epoch, library, spans });
  return spans;
}

interface Saved {
  readonly matrix: number[];
  /** A layer of Skia's was saved. */
  readonly layer: boolean;
  readonly clip: Area | undefined;
}

/** Where a painter draws, when that is a surface and no recording. */
interface Live {
  readonly scene: Scene;
  readonly target: Target;
}

export interface PainterOptions {
  /** The transform the canvas holds when the painter starts. */
  readonly base?: Matrix;
  /**
   * What the transform from the painter's start to the device does besides moving: `a, b, c,
   * d` of `x' = ax + by`, `y' = cx + dy`. Nothing when it is not known, as inside a recording
   * a transform with perspective draws.
   */
  readonly linear?: readonly number[] | undefined;
  /** The transform of the frame so far, for a painter that continues another. */
  readonly matrix?: readonly number[];
  readonly live?: Live;
  /** The pixels the clip leaves, for a painter on a surface. */
  readonly clip?: Area;
  /**
   * Records a frame that is drawn on a surface later, to make and check what it draws with:
   * what reads the drawing is left out, and the recording is not drawn.
   */
  readonly dry?: boolean;
}

/** Draws commands on one canvas. Native objects it makes go to `arena`. */
export class Painter implements PaintSources, ShadowHost {
  readonly skia: Skia;
  private readonly base: Matrix;
  private readonly linear: readonly number[] | undefined;
  private readonly live: Live | undefined;
  private readonly dry: boolean;
  /** The transform of the frame since the first painter started, and those saved under it. */
  private matrix: number[];
  private readonly saved: Saved[] = [];
  /** The pixels the clip leaves at most, on a surface. */
  private clip: Area | undefined;
  /** How many layers of Skia's are open. */
  private layers = 0;
  private solid = 0;
  /** A transform drawn so far took content off its plane. */
  deep = false;
  /** A shadow was drawn. */
  shadowed = false;
  /** The images and pictures drawn so far, with those of the pictures among them. */
  readonly uses: Set<string>;
  /** Inside the commands of a picture that has a recording, which keeps its images. */
  private kept = 0;

  constructor(
    private readonly library: Library,
    private readonly arena: Arena,
    private readonly canvas: number,
    options: PainterOptions = {},
    uses = new Set<string>(),
  ) {
    this.skia = library.skia;
    this.base = options.base ?? identity3;
    this.linear = options.linear;
    this.live = options.live;
    this.dry = options.dry === true;
    this.matrix = options.matrix ? [...options.matrix] : identity();
    this.clip = options.clip;
    this.uses = uses;
  }

  /** The image a command or a paint names, which the recording then draws. */
  private held(resource: ResourceId): ImageEntry {
    const entry = this.library.image(resource, this.kept > 0);
    if (!entry) throw new MissingResource(describeResource('image', resource));
    this.uses.add(resource.id);
    return entry;
  }

  image(resource: ResourceId): number {
    return this.held(resource).handle;
  }

  effect(source: string, internal?: boolean): RuntimeProgram {
    return this.library.effect(source, internal);
  }

  /** A paint of one color with soft edges, which the plain commands draw with. */
  private plain(color: number): number {
    const { m } = this.skia;
    if (!this.solid) {
      this.solid = this.arena.take(this.skia.own('paint', m._sk_paint_new(), 'paint'));
      m._sk_paint_set_anti_alias(this.solid, 1);
    }
    m._sk_paint_set_color(this.solid, ...rgba(color));
    return this.solid;
  }

  /** The eight corner radii of a rounded rectangle command. */
  private radii(command: Extract<Command, { op: 'rrect' | 'drawRRect' | 'clipRRect' }>): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly radii: number;
  } {
    if ('rrect' in command) {
      const v = command.rrect.values;
      return {
        x: v[0],
        y: v[1],
        width: v[2] - v[0],
        height: v[3] - v[1],
        radii: this.skia.floats(v.slice(4)),
      };
    }
    return {
      ...command.rect,
      radii: this.skia.floats(Array.from({ length: 8 }, () => command.radius)),
    };
  }

  private set(matrix: Matrix): void {
    this.skia.m._sk_canvas_set_matrix(
      this.canvas,
      matrix[0]!,
      matrix[1]!,
      matrix[2]!,
      matrix[3]!,
      matrix[4]!,
      matrix[5]!,
      matrix[6]!,
      matrix[7]!,
      matrix[8]!,
    );
  }

  /** Gives the canvas the transform of the frame so far. */
  private setMatrix(): void {
    this.set(multiply3(this.base, plane(this.matrix)));
  }

  /** The transform the canvas holds, to the pixels of its surface. */
  private total(): number[] {
    return this.skia.f32(this.skia.m._sk_canvas_matrix(this.canvas), 9);
  }

  private transform(values: readonly number[]): void {
    const { m } = this.skia;
    if (values.length === 16) {
      // Skia's canvas here takes the transform of a plane, so the whole one is kept here and
      // the canvas is given what it does to the plane.
      this.deep ||= leavesPlane(values);
      this.matrix = multiply(this.matrix, values);
      this.setMatrix();
      return;
    }
    const [a, b, c, d, x, y] = values as [number, number, number, number, number, number];
    this.matrix = multiply(this.matrix, [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, x, y, 0, 1]);
    if (a === 1 && b === 0 && c === 0 && d === 1) m._sk_canvas_translate(this.canvas, x, y);
    else m._sk_canvas_concat(this.canvas, a, c, x, b, d, y, 0, 0, 1);
  }

  /** Keeps the clip of a surface within a rectangle of local space. */
  private narrow(x: number, y: number, width: number, height: number): void {
    if (!this.clip) return;
    const total = this.total();
    // Under perspective the rectangle may reach anywhere: the clip is left as wide as it was.
    if (!projects(total))
      this.clip = intersect(this.clip, areaOf(total, { x, y, width, height }, 0));
  }

  /** The paint of a command, with the filter Skia runs itself. */
  private paint(value: PaintSnapshot, filtered = true): number {
    const paint = nativePaint(this.arena, value, this);
    const shader = value.shader;
    if (shader?.kind === 'runtime' && shader.gpu !== undefined) {
      const made = this.generate(shader.gpu, shader.uniforms);
      // Without one the clip leaves no pixel, and the command draws nothing either way.
      if (made) this.skia.m._sk_paint_set_shader(paint, made);
    }
    if (filtered && value.imageFilter) {
      const filter = imageFilter(this.arena, value.imageFilter);
      if (filter) this.skia.m._sk_paint_set_image_filter(paint, filter);
    }
    return paint;
  }

  // ---- Shadows.

  /** The reduction for a soft path shadow, or one to keep Skia's normal mask filter. */
  private shadowReduction(value: PaintSnapshot): number {
    const mask = value.maskFilter;
    // Limit the rounding error of blurring premultiplied color to faint shadows.
    if (
      mask?.style !== 'normal' ||
      mask.sigma <= 4 ||
      value.color >>> 24 > 64 ||
      value.style !== 'fill' ||
      !value.isAntiAlias ||
      value.blendMode !== 'srcOver' ||
      value.shader ||
      value.colorFilter ||
      value.imageFilter ||
      value.invertColors ||
      value.dither
    )
      return 1;
    // A picture drawn again at a different scale must choose its resolution again.
    if (!this.linear) throw new Unrecordable();
    this.shadowed = true;
    const linear = this.linearNow();
    if (!linear || linear[1] !== 0 || linear[2] !== 0 || linear[0] !== linear[3]) return 1;
    // Four pixels per sigma keep the Gaussian in two passes. Leave extreme scales to Skia.
    const factor = (mask.sigma * linear[0]!) / 4;
    return factor > 1 && factor <= 64 ? factor : 1;
  }

  /**
   * Graphite normally expands a path's blurred coverage into a full-resolution mask before
   * shading it. For a solid fill we can blur the color itself and sample that smaller image
   * directly. Keep the clip on the destination, including any hole cut out of the shadow.
   */
  private drawPath(path: number, value: PaintSnapshot): void {
    const { skia, canvas, arena } = this,
      { m } = skia;
    const factor = this.shadowReduction(value);
    if (factor === 1 || !value.maskFilter) {
      m._sk_canvas_draw_path(canvas, path, this.paint(value));
      return;
    }
    const paint = this.paint({ ...value, maskFilter: null });
    const { sigma } = value.maskFilter;
    const blur = arena.take(
      skia.own(
        'ref',
        m._sk_image_filter_blur(sigma, sigma, tileModes.indexOf('decal'), 0),
        'path blur',
      ),
    );
    const matrix = skia.floats(scale3(factor, factor));
    const filter = arena.take(
      skia.own(
        'ref',
        m._sk_image_filter_matrix_transform(matrix, filterQualities.indexOf('low'), blur),
        'scaled path blur',
      ),
    );
    m._sk_paint_set_image_filter(paint, filter);
    const count = m._sk_canvas_save(canvas);
    try {
      // The inverse scale in the filter restores both the path and its blur to their size.
      m._sk_canvas_scale(canvas, 1 / factor, 1 / factor);
      m._sk_canvas_draw_path(canvas, path, paint);
    } finally {
      m._sk_canvas_restore_to_count(canvas, count);
    }
  }

  private shadow(command: Extract<Command, { op: 'drawShadow' }>): void {
    const { skia, canvas } = this,
      { m } = skia;
    // Under a transform that is not known whole, the drawing around the recording draws it.
    if (!this.linear) throw new Unrecordable();
    this.shadowed = true;
    const [a, b, c, d] = this.linear as [number, number, number, number];
    const determinant = a * d - b * c;
    if (!determinant || !Number.isFinite(determinant)) return;
    // The shadow is drawn in pixels: the canvas is given what is left of its transform when
    // that of the frame so far is taken out, which only moves.
    const count = m._sk_canvas_save(canvas);
    try {
      this.set(
        multiply3(this.base, [
          d / determinant,
          -b / determinant,
          0,
          -c / determinant,
          a / determinant,
          0,
          0,
          0,
          1,
        ]),
      );
      drawShadow(this, canvas, command, multiply3([a, b, 0, c, d, 0, 0, 0, 1], plane(this.matrix)));
    } finally {
      m._sk_canvas_restore_to_count(canvas, count);
    }
  }

  // ---- Pictures.

  /** What the transform to the device does besides moving, where a picture is drawn now. */
  private linearNow(): readonly number[] | undefined {
    if (!this.linear) return undefined;
    const p = plane(this.matrix);
    if (projects(p)) return undefined;
    const [a, b, c, d] = this.linear as [number, number, number, number];
    return [
      a * p[0]! + b * p[3]!,
      a * p[1]! + b * p[4]!,
      c * p[0]! + d * p[3]!,
      c * p[1]! + d * p[4]!,
    ];
  }

  private picture(entry: PictureEntry, depth: number): void {
    const { skia } = this,
      { m } = skia;
    const scene = (entry.checked?.stats.scene ?? 0) > 0;
    let native = 0;
    if (!scene)
      try {
        native = recorded(this.library, entry, depth + 1, this.linearNow());
      } catch (error) {
        if (!(error instanceof Unrecordable)) throw error;
      }
    if (native && !(entry.deep && readsDepth(this.matrix))) {
      m._sk_canvas_draw_picture(this.canvas, native, 0);
      this.deep ||= entry.deep === true;
      this.shadowed ||= entry.shadowed === true;
      // Drawn as a recording, what it draws is not seen here.
      if (entry.uses) for (const used of entry.uses) this.uses.add(used);
      return;
    }
    // No recording draws it here: one holds what its transforms do to the plane alone, a
    // shadow of the device it was made for, and nothing that reads the drawing. Its commands
    // are drawn here, with the whole transform.
    if (scene && !this.live && !this.dry) throw new Unrecordable();
    const count = m._sk_canvas_save(this.canvas);
    const state = this.state();
    const kept = native ? 1 : 0;
    this.kept += kept;
    try {
      this.range(entry.frame, 0, entry.frame.commands.length, depth + 1);
    } finally {
      this.kept -= kept;
      m._sk_canvas_restore_to_count(this.canvas, count);
      this.restore(state);
    }
  }

  private state(): {
    readonly matrix: number[];
    readonly saved: number;
    readonly clip: Area | undefined;
    readonly layers: number;
  } {
    return { matrix: this.matrix, saved: this.saved.length, clip: this.clip, layers: this.layers };
  }

  private restore(state: ReturnType<Painter['state']>): void {
    this.matrix = state.matrix;
    this.saved.length = state.saved;
    this.clip = state.clip;
    this.layers = state.layers;
  }

  /** Draws a frame and leaves the canvas as it was given. */
  draw(frame: PaintFrame, depth = 0): void {
    this.span(frame, 0, frame.commands.length, depth);
  }

  /** Draws some commands of a frame and leaves the canvas as it was given. */
  private span(frame: PaintFrame, start: number, end: number, depth: number): void {
    const { m } = this.skia;
    const count = m._sk_canvas_save(this.canvas);
    const state = this.state();
    try {
      this.range(frame, start, end, depth);
    } finally {
      m._sk_canvas_restore_to_count(this.canvas, count);
      this.restore(state);
    }
  }

  private push(layer: boolean): void {
    this.saved.push({ matrix: this.matrix, layer, clip: this.clip });
    if (layer) this.layers++;
  }

  private range(frame: PaintFrame, start: number, end: number, depth: number): void {
    const { skia, canvas, live } = this,
      { m } = skia;
    const floor = this.saved.length;
    for (let index = start; index < end; index++) {
      const command = frame.commands[index]!;
      // Arguments written for the command before are read by now.
      skia.reset();
      switch (command.op) {
        case 'drawPicture': {
          const entry = this.library.picture(command.resource);
          if (!entry) throw new MissingResource(describeResource('picture', command.resource));
          this.uses.add(command.resource.id);
          this.picture(entry, depth);
          break;
        }
        case 'clear':
          m._sk_canvas_clear(canvas, ...rgba(command.color));
          break;
        case 'save':
          m._sk_canvas_save(canvas);
          this.push(false);
          break;
        case 'restore':
          // A frame restores no further than it saved.
          if (this.saved.length > floor) {
            m._sk_canvas_restore(canvas);
            const saved = this.saved.pop()!;
            this.matrix = saved.matrix;
            this.clip = saved.clip;
            if (saved.layer) this.layers--;
          }
          break;
        case 'transform':
          this.transform(command.matrix);
          break;
        case 'clip': {
          const { x, y, width, height } = command.rect;
          this.narrow(x, y, width, height);
          m._sk_canvas_clip_rect(canvas, x, y, width, height, 1, 1);
          break;
        }
        case 'rect': {
          const { x, y, width, height } = command.rect;
          m._sk_canvas_draw_rect(canvas, x, y, width, height, this.plain(command.color));
          break;
        }
        case 'rrect': {
          const { x, y, width, height, radii } = this.radii(command);
          m._sk_canvas_draw_rounded_rect_corners(
            canvas,
            x,
            y,
            width,
            height,
            radii,
            this.plain(command.color),
          );
          break;
        }
        case 'image': {
          const image = this.held(command.resource);
          const { x, y, width, height } = command.rect;
          m._sk_canvas_draw_image_rect_sampled(
            canvas,
            image.handle,
            skia.ltrb(0, 0, image.width, image.height),
            skia.ltrb(x, y, width, height),
            0,
            0,
            0,
            0,
            1,
            this.plain(0xff000000),
          );
          break;
        }
        case 'drawImageRect':
        case 'drawImageNine': {
          const image = this.held(command.resource);
          const quality = command.paint.filterQuality ?? 'none';
          const paint = this.paint(command.paint);
          const { x, y, width, height } = command.dst;
          if (command.op === 'drawImageNine') {
            const c = command.center;
            m._sk_canvas_draw_image_nine(
              canvas,
              image.handle,
              skia.ints([c.x, c.y, c.x + c.width, c.y + c.height]),
              skia.ltrb(x, y, width, height),
              quality === 'none' ? 0 : 1,
              paint,
            );
          } else {
            const s = command.src;
            m._sk_canvas_draw_image_rect_sampled(
              canvas,
              image.handle,
              skia.ltrb(s.x, s.y, s.width, s.height),
              skia.ltrb(x, y, width, height),
              ...sampling(quality),
              // What CanvasKit asks for: texels beside the part blend into its edges.
              1,
              paint,
            );
          }
          break;
        }
        case 'drawRect': {
          const paint = this.paint(command.paint);
          const { x, y, width, height } = command.rect;
          m._sk_canvas_draw_rect(canvas, x, y, width, height, paint);
          break;
        }
        case 'drawOval': {
          const paint = this.paint(command.paint);
          const { x, y, width, height } = command.rect;
          m._sk_canvas_draw_oval(canvas, x, y, width, height, paint);
          break;
        }
        case 'drawRRect': {
          const paint = this.paint(command.paint);
          const { x, y, width, height, radii } = this.radii(command);
          m._sk_canvas_draw_rounded_rect_corners(canvas, x, y, width, height, radii, paint);
          break;
        }
        case 'drawLine':
          m._sk_canvas_draw_line(
            canvas,
            command.from.x,
            command.from.y,
            command.to.x,
            command.to.y,
            this.paint(command.paint),
          );
          break;
        case 'drawPaint':
          m._sk_canvas_draw_paint(canvas, this.paint(command.paint));
          break;
        case 'drawShadow':
          this.shadow(command);
          break;
        case 'saveLayer': {
          const scene = sceneFilter(command.paint.imageFilter);
          if (typeof scene === 'string') throw new PaintError(scene);
          if (scene && !live && !this.dry) throw new Unrecordable();
          if (live) {
            const span = layersOf(frame, this.library).get(index);
            if (span && (scene || (span.reads && this.layers === 0))) {
              const content = (painter: Painter) =>
                painter.span(frame, index + 1, Math.min(span.end, end), depth);
              const drawn = scene
                ? this.sceneEffect(scene, command.paint, content)
                : this.sceneLayer(command.paint, content);
              if (drawn) {
                // On to the restore that closes the layer, which the loop then passes.
                index = span.end;
                break;
              }
            }
          }
          const paint = this.paint(command.paint);
          const b = command.bounds;
          m._sk_canvas_save_layer(
            canvas,
            paint,
            b ? skia.floats([b.x, b.y, b.width, b.height]) : 0,
            0,
          );
          this.push(true);
          break;
        }
        case 'saveBackdropFilter': {
          const scene = sceneFilter(command.paint.imageFilter);
          if (typeof scene === 'string') throw new PaintError(scene);
          if (scene && !live && !this.dry) throw new Unrecordable();
          if (scene && live) {
            // Inside a layer of Skia's there is no drawing of the layer to read.
            if (this.layers === 0) {
              this.sceneEffect(scene, command.paint, undefined);
              m._sk_canvas_save(canvas);
              this.push(false);
              break;
            }
          }
          // The filter is of what lies under the layer; the rest of the paint draws the layer.
          const paint = this.paint(command.paint, false);
          const backdrop = command.paint.imageFilter
            ? imageFilter(this.arena, command.paint.imageFilter)
            : 0;
          m._sk_canvas_save_layer(canvas, paint, 0, backdrop);
          this.push(true);
          break;
        }
        case 'clipRect': {
          const { x, y, width, height } = command.rect;
          if (command.clipOp === 'intersect') this.narrow(x, y, width, height);
          m._sk_canvas_clip_rect(
            canvas,
            x,
            y,
            width,
            height,
            command.clipOp === 'intersect' ? 1 : 0,
            command.doAntiAlias ? 1 : 0,
          );
          break;
        }
        case 'clipRRect': {
          const { x, y, width, height, radii } = this.radii(command);
          if (command.clipOp === 'intersect') this.narrow(x, y, width, height);
          m._sk_canvas_clip_rounded_rect(
            canvas,
            x,
            y,
            width,
            height,
            radii,
            command.clipOp === 'intersect' ? 1 : 0,
            command.doAntiAlias ? 1 : 0,
          );
          break;
        }
        case 'drawPath':
        case 'clipPath': {
          const path = nativePath(skia, command.path);
          try {
            if (command.op === 'drawPath') this.drawPath(path, command.paint);
            else {
              if (this.clip && command.clipOp === 'intersect') {
                const [x, y, width, height] = skia.f32(m._sk_path_bounds(path, 0), 4) as [
                  number,
                  number,
                  number,
                  number,
                ];
                this.narrow(x, y, width, height);
              }
              m._sk_canvas_clip_path(
                canvas,
                path,
                command.clipOp === 'intersect' ? 1 : 0,
                command.doAntiAlias ? 1 : 0,
              );
            }
          } finally {
            // The canvas copies the path.
            skia.drop(path);
          }
          break;
        }
        case 'paragraph': {
          const entry = this.library.paragraph(command.resource);
          if (!entry) throw new MissingResource(describeResource('paragraph', command.resource));
          this.uses.add(command.resource.id);
          entry.draw(canvas, command.x, command.y);
          break;
        }
        default:
          throw new PaintError(`${(command as Command).op} is not drawn`);
      }
    }
  }

  // ---- Scene effects, on a surface.

  /** A runtime shader of SkSL with float uniforms and shaders to sample. */
  private runtime(
    source: string,
    uniforms: readonly number[],
    children: readonly number[],
    internal: boolean,
  ): number {
    const { skia } = this,
      { m } = skia;
    const effect = this.library.effect(source, internal);
    if (effect.floats !== uniforms.length)
      throw new PaintError(
        `Runtime effect expects ${effect.floats} float values, received ${uniforms.length}`,
      );
    const made = m._sk_runtime_effect_make_shader(
      effect.pointer,
      skia.floats(uniforms),
      uniforms.length,
      skia.ints(children),
      children.length,
      0,
    );
    if (!made) throw new PaintError(skia.error());
    return this.arena.take(skia.own('ref', made, 'runtime shader'));
  }

  /** Draws part of a frame on a surface of its own, which holds `area` of this one. */
  private apart(area: Area, content: (painter: Painter) => void): Target {
    const live = this.live!;
    const width = area.right - area.left,
      height = area.bottom - area.top;
    const child = live.scene.child(width, height);
    const painter = new Painter(
      this.library,
      this.arena,
      child.canvas,
      {
        base: multiply3(translate3(-area.left, -area.top), this.base),
        linear: this.linear,
        matrix: this.matrix,
        live: { scene: live.scene, target: child },
        clip: { left: 0, top: 0, right: width, bottom: height },
      },
      this.uses,
    );
    painter.kept = this.kept;
    painter.setMatrix();
    content(painter);
    this.deep ||= painter.deep;
    this.shadowed ||= painter.shadowed;
    return child;
  }

  /**
   * Draws a layer that holds something which reads the drawing: on a surface of its own, where
   * that reads the layer, and then as the layer's paint draws it. False leaves it to Skia.
   */
  private sceneLayer(value: PaintSnapshot, content: (painter: Painter) => void): boolean {
    const { skia, canvas } = this,
      { m } = skia;
    const { scene, target } = this.live!;
    const area = intersect(this.clip!, {
      left: 0,
      top: 0,
      right: target.width,
      bottom: target.height,
    });
    if (emptyArea(area)) return true;
    const inverse = invert3(this.total());
    if (!inverse) return false;
    const child = this.apart(area, content);
    const local = multiply3(inverse, translate3(area.left, area.top));
    const paint = this.paint(value);
    const shader = this.arena.take(scene.sample(scene.snapshot(child), decal, false, local));
    m._sk_paint_set_shader(paint, shader);
    m._sk_canvas_draw_paint(canvas, paint);
    return true;
  }

  /**
   * Draws an effect over its bounds: of `content`, a layer drawn apart first, or of the drawing
   * under it. False when nothing was drawn and a layer is left to Skia.
   */
  private sceneEffect(
    effect: SceneFilter,
    value: PaintSnapshot,
    content: ((painter: Painter) => void) | undefined,
  ): boolean {
    const { skia, canvas, arena } = this,
      { m } = skia;
    const { scene, target } = this.live!;
    const matrix = this.total();
    const inverse = invert3(matrix);
    if (!inverse) return false;
    const { bounds, padding } = extentOf(effect);
    if (emptyArea(intersect(areaOf(matrix, bounds, 0), this.clip!))) return true;
    const area = intersect(areaOf(matrix, bounds, padding), {
      left: 0,
      top: 0,
      right: target.width,
      bottom: target.height,
    });
    if (emptyArea(area)) return content === undefined;
    const child = content ? this.apart(area, content) : undefined;
    const opacity = child ? 1 : (value.color >>> 24) / 255;
    const local = multiply3(inverse, translate3(area.left, area.top));
    // What the effect samples: the layer, or a copy of the drawing before the effect.
    const passed = effect.kind === 'program' && opacity >= 1;
    const input = passed ? 0 : child ? scene.snapshot(child) : scene.snapshot(target, area);
    const sampled = () => arena.take(scene.sample(input, decal, true, local));
    let shader: number;
    switch (effect.kind) {
      case 'variable':
        shader = variableBlurShader(
          scene,
          arena,
          (source) => this.library.effect(source, true),
          { image: input, width: area.right - area.left, height: area.bottom - area.top },
          local,
          effect.filter,
        );
        break;
      case 'runtime':
        shader = this.runtime(effect.filter.source, effect.filter.uniforms, [sampled()], false);
        break;
      case 'bounded': {
        const { x, y, width, height } = effect.bounds;
        const { sigmaX: sx, sigmaY: sy } = effect;
        shader = this.runtime(
          boundedBlur,
          [x, y, width, height, sx, sy, sx, sy, -1],
          [sampled()],
          true,
        );
        break;
      }
      case 'program':
        shader = this.program(
          effect.filter,
          child
            ? { texture: child.texture, left: 0, bottom: area.bottom - area.top }
            : { texture: target.texture, left: area.left, bottom: area.bottom },
          area,
          matrix,
          inverse,
        );
        break;
    }
    const paint = this.paint(value);
    if (!child) {
      if (opacity < 1) shader = this.runtime(backdropMix, [opacity], [sampled(), shader], true);
      // The effect replaces the pixels under it.
      m._sk_paint_set_color(paint, 0, 0, 0, 1);
      m._sk_paint_set_blend_mode(paint, blendModes.indexOf('src'));
    }
    m._sk_paint_set_shader(paint, shader);
    m._sk_canvas_draw_rect(canvas, bounds.x, bounds.y, bounds.width, bounds.height, paint);
    return true;
  }

  /** The registered program of a frame, and its parameter block for what the frame gives. */
  private block(
    text: string,
    payload: Payload,
  ): { readonly entry: ProgramEntry; readonly parameters: Uint8Array } {
    const entry = this.library.program(text);
    if (!entry) throw new MissingResource('an effect program of the frame is not registered');
    const parameters = parameterBlock(entry.program, payload);
    if (typeof parameters === 'string')
      throw new PaintError(`effect program ${entry.id}: ${parameters}`);
    return { entry, parameters };
  }

  /** Runs a program over the whole of `output`. */
  private run(
    text: string,
    payload: Payload,
    input: GpuTexture | undefined,
    output: GpuTexture,
    grid: Grid,
    time: number,
  ): void {
    const { entry, parameters } = this.block(text, payload);
    this.live!.scene.passes.run(
      entry.id,
      entry.program.wgsl!,
      {
        texture: input,
        frame: frameBlock(
          input ? [input.width, input.height] : [0, 0],
          [output.width, output.height],
          grid.origin,
          grid.scale,
          time,
        ),
        parameters,
      },
      output,
    );
  }

  /**
   * Runs an effect of WGSL over `area` of the surface, which `source` holds up and right from
   * its column and row, and samples the result.
   */
  private program(
    filter: RuntimeFilterSnapshot,
    source: { readonly texture: GpuTexture; readonly left: number; readonly bottom: number },
    area: Area,
    matrix: Matrix,
    inverse: Matrix,
  ): number {
    const { skia, arena } = this,
      { m } = skia;
    const { scene } = this.live!;
    const payload = payloadOf(filter);
    // The passes read what Skia has drawn so far.
    scene.flush();
    const grid =
      payload.kind === 'bytes'
        ? gridOfPixels(matrix, inverse, area)
        : gridOf(matrix, inverse, area);
    const input = scene.passes.spare(grid.width, grid.height);
    if (grid.upright) scene.passes.capture(source.texture, source.left, source.bottom, input);
    else {
      // The effect measures its own space along the axes of its input, so the pixels are
      // drawn on those first.
      const turned = scene.child(grid.width, grid.height);
      const place = translate3(area.left - source.left, area.bottom - source.bottom);
      const pixels = invert3(grid.toLocal);
      if (!pixels) throw new PaintError('an effect under a transform that has no inverse');
      const paint = arena.take(skia.own('paint', m._sk_paint_new(), 'paint'));
      m._sk_paint_set_shader(
        paint,
        arena.take(
          scene.sample(scene.wrap(source.texture), decal, true, multiply3(inverse, place)),
        ),
      );
      m._sk_paint_set_blend_mode(paint, blendModes.indexOf('src'));
      m._sk_canvas_set_matrix(
        turned.canvas,
        ...(pixels as [number, number, number, number, number, number, number, number, number]),
      );
      m._sk_canvas_draw_paint(turned.canvas, paint);
      scene.flush();
      scene.passes.capture(turned.texture, 0, grid.height, input);
    }
    const resolution = filter.gpuInput?.resolutionScale ?? 1;
    const sized = (length: number) => Math.max(1, Math.round(length * resolution));
    const output = scene.passes.spare(sized(grid.width), sized(grid.height));
    this.run(filter.gpu!, payload, input, output, grid, filter.gpuInput?.time ?? 0);
    return arena.take(
      scene.sample(scene.wrap(output), clamp, true, gridLocal(grid, output.width, output.height)),
    );
  }

  /**
   * Runs a paint shader of WGSL into a texture over the pixels the clip leaves, and samples it.
   * Nothing when no pixel shows.
   */
  private generate(text: string, uniforms: readonly number[]): number {
    if (!this.live) {
      if (this.dry) return 0;
      throw new Unrecordable();
    }
    const { scene, target } = this.live;
    const matrix = this.total();
    const inverse = invert3(matrix);
    if (!inverse) return 0;
    const area = intersect(this.clip!, {
      left: 0,
      top: 0,
      right: target.width,
      bottom: target.height,
    });
    if (emptyArea(area)) return 0;
    const grid = gridOf(matrix, inverse, area);
    const output = scene.passes.spare(grid.width, grid.height);
    this.run(text, { kind: 'floats', values: uniforms }, undefined, output, grid, 0);
    return this.arena.take(
      scene.sample(scene.wrap(output), clamp, true, gridLocal(grid, output.width, output.height)),
    );
  }
}

const sameLinear = (a: readonly number[] | undefined, b: readonly number[] | undefined): boolean =>
  !!a && !!b && a.every((value, index) => value === b[index]);

/**
 * Skia's recording of a picture, made once: the picture is the surface's until it is released.
 * A recording holds its own references of what it draws. One with a shadow is made for what
 * the transform around it does besides moving, `linear`, and is made again under another.
 */
export function recorded(
  library: Library,
  entry: PictureEntry,
  depth = 0,
  linear?: readonly number[],
): number {
  if (entry.recorded && (!entry.shadowed || sameLinear(entry.linear, linear)))
    return entry.recorded;
  if (entry.shadowed && !linear) throw new Unrecordable();
  let made: ReturnType<typeof record>;
  try {
    made = record(library, entry.frame, depth, linear);
  } catch (error) {
    // Known the next time without another try.
    if (error instanceof Unrecordable && !linear) entry.shadowed = true;
    throw error;
  }
  if (entry.recorded) library.skia.drop(entry.recorded);
  entry.deep = made.deep;
  entry.uses = made.uses;
  entry.shadowed = made.shadowed;
  entry.linear = linear ? [...linear] : undefined;
  return (entry.recorded = made.picture);
}

/** Records a frame as a Skia picture, which the caller gives up with `skia.drop`. */
export function record(
  library: Library,
  frame: PaintFrame,
  depth = 0,
  linear?: readonly number[],
  dry = false,
): {
  readonly picture: number;
  readonly deep: boolean;
  readonly shadowed: boolean;
  readonly uses: ReadonlySet<string>;
} {
  const { skia } = library,
    { m } = skia;
  const recorder = skia.own('recorder', m._sk_picture_recorder_new(), 'picture recorder');
  const arena = new Arena(skia);
  try {
    const canvas = m._sk_picture_recorder_begin(recorder, ...everywhere);
    if (!canvas) skia.fail('frame-render', 'Skia records no picture');
    const painter = new Painter(library, arena, canvas, { linear, dry });
    painter.draw(frame, depth);
    return {
      picture: skia.own('ref', m._sk_picture_recorder_finish(recorder), 'picture'),
      deep: painter.deep,
      shadowed: painter.shadowed,
      uses: painter.uses,
    };
  } finally {
    try {
      arena.dispose();
    } finally {
      skia.drop(recorder);
    }
  }
}

/** Where a frame lies on the texture it is drawn on. */
export interface Placement {
  /** Maps the units of the frame to pixels: it scales evenly and moves. */
  readonly base: Matrix;
  /** The pixels the frame may draw on. */
  readonly clip: Area;
}

const linearOf = (base: Matrix): readonly number[] => [base[0]!, base[1]!, base[3]!, base[4]!];

/**
 * Draws a frame on a surface, with the effects that read what is drawn there. The canvas of
 * the surface holds `place.base` and is clipped to `place.clip`.
 */
export function paintLive(
  library: Library,
  arena: Arena,
  scene: Scene,
  target: Target,
  frame: PaintFrame,
  place: Placement,
): void {
  const painter = new Painter(library, arena, target.canvas, {
    base: place.base,
    linear: linearOf(place.base),
    live: { scene, target },
    clip: place.clip,
  });
  painter.draw(frame);
}
