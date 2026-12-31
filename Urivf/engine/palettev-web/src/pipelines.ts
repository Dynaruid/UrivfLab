// SPDX-License-Identifier: BSD-3-Clause
/**
 * Render pipelines compiled before a frame needs them.
 *
 * A browser compiles a render pipeline when a device first makes it, and no frame is shown
 * until that is done. On a phone's GPU one takes about 150 ms, and a page that shows for the
 * first time draws with a dozen that no frame drew with before. The same pipeline asked for
 * with `createRenderPipelineAsync` is compiled beside the frames.
 *
 * The renderer names its pipelines in code and asks for them when a surface opens, and the
 * module asks for those of its effect passes. It does so inside a declaration: while one is
 * open, a render pipeline asked of the device is compiled beside the frames, and the caller
 * is handed an object it does not draw with. When a draw later asks for a pipeline of the
 * same content it is handed the compiled one. No browser has to keep one pipeline for each
 * content for this.
 *
 * A frame that would draw with a pipeline still being compiled is better not drawn yet: the
 * browser would compile the pipeline again where the frame is, and show nothing until then.
 * So a declaration has a number, and `waits` tells whether its first pipelines are done.
 *
 * Compiling the fragment shader is most of what a pipeline takes. A browser keeps the result
 * for the next pipeline of the same shader, but two asked for together each compile it. So of
 * the pipelines of one fragment shader the first is compiled alone, and the others after it.
 *
 * A pipeline is still compiled where it is drawn when no declaration named it, or when the
 * frame came before the pipeline's turn among those a surface opened with. The journal keeps
 * both: the shaders, layouts and settings they are made of last between visits in the page's
 * storage, and the next device compiles them with the first pipelines its first frame waits
 * for.
 */

/** What of a `GPUDevice` the journal calls. The package builds without WebGPU types. */
interface Device {
  createShaderModule(descriptor: object): object;
  createBindGroupLayout(descriptor: object): object;
  createPipelineLayout(descriptor: object): object;
  createRenderPipeline(descriptor: object): object;
  createRenderPipelineAsync(descriptor: object): Promise<object>;
  pushErrorScope(filter: 'validation'): void;
  popErrorScope(): Promise<object | null>;
}

/**
 * A journal as it is kept. A shader or a layout is named by its kind (`m`, `b`, `l`) and a
 * hash of the descriptor it was made with, and descriptors name each other so.
 */
export interface PipelineJournal {
  /** The runtime that made the pipelines. Another runtime starts with none. */
  readonly identity: string;
  /** The descriptor of each shader and layout, as JSON, by its name. */
  readonly objects: Readonly<Record<string, string>>;
  /** The distinct members of the pipeline descriptors, each as `"name":value`. */
  readonly parts: readonly string[];
  /**
   * The pipelines, those the last visit made first, in the order it made them. Each is the
   * visits since a surface last made it, then its members in `parts`.
   */
  readonly pipelines: readonly (readonly number[])[];
}

export interface PipelineJournalOptions {
  /** The identity of the runtime: a journal of another one is not read. */
  readonly identity: string;
  /** Where the journal lasts between visits. Without it the journal lasts as long as the page. */
  readonly store?: { read(): string | null; write(text: string): void } | undefined;
  /** Pipelines compiled at one time after the first ones. */
  readonly atOnce?: number | undefined;
  /** Runs `write` some time later. Tests run it themselves. */
  readonly defer?: ((write: () => void) => void) | undefined;
  /** The time in milliseconds. Tests count it themselves. */
  readonly now?: (() => number) | undefined;
}

/** The pipelines one device compiles ahead. */
export interface PipelinesAhead {
  /**
   * Opens a declaration with `true` and closes it with `false`. What is asked of the device in
   * between is compiled beside the frames, and nothing draws with what the caller is handed.
   * Closing returns the number of the declaration, or 0 when it asked for nothing new or
   * another declaration is still open around it.
   */
  declare(open: boolean): number;
  /**
   * Whether a frame that draws with what a declaration asked for should wait: the first
   * pipelines it asked for are still being compiled. Those that waited their turn start now.
   */
  waits(declaration: number): boolean;
  /** What the surfaces of the page asked of the pipelines of the runtime. */
  counts(): PipelineCounts;
}

/** Pipelines a journal keeps at most. */
const MOST = 256;
/** Visits a pipeline stays in the journal without a surface making it. */
const KEPT_VISITS = 8;
/**
 * The first pipelines a declaration asks for are those a frame waits for, and of what a
 * surface opens with they are not held to a few at a time. The renderer names the ones first
 * screens draw with first: the capture of a backdrop, then quads and strips, then what draws
 * in a pass with a stencil (`made_ahead` of palettev). That is as far as this reaches.
 */
const FIRST = 41;
/** Milliseconds a frame waits for a declaration at most, whatever becomes of its pipelines. */
const LONGEST_WAIT = 5000;
/** Characters of the longest shader or layout a journal keeps. */
const LONGEST = 64 * 1024;

const named = /^[mbl]:/;

function hash(text: string): string {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++)
    value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  return (value >>> 0).toString(36) + '.' + text.length;
}

interface Entry {
  readonly parts: readonly string[];
  age: number;
  /** Its place among the pipelines this visit made. */
  made?: number;
}

/** What the surfaces of a page asked of the pipelines of a runtime. */
export interface PipelineCounts {
  /** Pipelines asked for ahead: those declared, and those of the journal. */
  declared: number;
  /** Of those, the ones the browser has compiled, and the ones it refused. */
  compiled: number;
  refused: number;
  /** Pipelines a draw asked for that were compiled ahead by then, */
  ahead: number;
  /** that were asked for ahead and not compiled yet, */
  late: number;
  /** and that nothing had asked for. The last two are compiled inside a frame. */
  unseen: number;
}

/** The pipelines of one page: every device of a runtime reads and writes the same journal. */
class Journal {
  /** Pipelines compiled inside a frame, by the JSON of their descriptor, in the order kept. */
  readonly entries = new Map<string, Entry>();
  readonly objects = new Map<string, string>();
  readonly counts: PipelineCounts = {
    declared: 0,
    compiled: 0,
    refused: 0,
    ahead: 0,
    late: 0,
    unseen: 0,
  };
  /** Pipelines of the journal this visit made. */
  made = 0;
  private saving = false;

  constructor(private readonly options: PipelineJournalOptions) {}

  /** Takes what was kept. Every pipeline is a visit older by now, and the oldest leave. */
  read(kept: PipelineJournal): void {
    const pipelines = kept.pipelines
      .map(([age = 0, ...members]) => ({
        age: age + 1,
        parts: members.map((member) => kept.parts[member] ?? ''),
      }))
      .filter((entry) => entry.age <= KEPT_VISITS);
    // Past the most a journal keeps, those not made for the longest leave first.
    const youngest = new Set([...pipelines].sort((a, b) => a.age - b.age).slice(0, MOST));
    for (const entry of pipelines)
      if (youngest.has(entry)) this.entries.set('{' + entry.parts.join(',') + '}', entry);
    for (const [name, text] of Object.entries(kept.objects)) this.objects.set(name, text);
  }

  /** What to keep: the pipelines, and of the shaders and layouts those they are made of. */
  written(): PipelineJournal {
    const parts = new Map<string, number>();
    const objects: Record<string, string> = {};
    const keep = (text: string) => {
      for (const [, name = ''] of text.matchAll(/"([mbl]:[^"]+)"/g)) {
        const object = this.objects.get(name);
        if (object === undefined || name in objects) continue;
        objects[name] = object;
        keep(object);
      }
    };
    // What this visit made comes first the next time, in the order the frames needed it.
    const order = [...this.entries].sort(
      ([, a], [, b]) => (a.made ?? Infinity) - (b.made ?? Infinity),
    );
    const pipelines = order.map(([text, entry]) => {
      keep(text);
      const members = entry.parts.map((part) => {
        if (!parts.has(part)) parts.set(part, parts.size);
        return parts.get(part) ?? 0;
      });
      return [entry.age, ...members];
    });
    return { identity: this.options.identity, objects, parts: [...parts.keys()], pipelines };
  }

  /** Writes the journal to the store some time after it changed. */
  changed(): void {
    const { store, defer = (write) => setTimeout(write, 2000) } = this.options;
    if (!store || this.saving) return;
    this.saving = true;
    defer(() => {
      this.saving = false;
      try {
        store.write(JSON.stringify(this.written()));
      } catch {
        // A full or closed store keeps what it held.
      }
    });
  }
}

/** A kept journal of this runtime, unless the text holds none. */
function parse(text: string | null | undefined, identity: string): PipelineJournal | undefined {
  try {
    const kept = JSON.parse(text ?? 'null') as Partial<PipelineJournal> | null;
    if (
      kept?.identity === identity &&
      Array.isArray(kept.parts) &&
      Array.isArray(kept.pipelines) &&
      kept.pipelines.every(Array.isArray) &&
      typeof kept.objects === 'object' &&
      kept.objects
    )
      return kept as PipelineJournal;
  } catch {
    // Not a journal.
  }
  return undefined;
}

/** A pipeline to compile beside the frames. */
interface Task {
  /** The JSON of the descriptor, which a draw asks with. */
  readonly text: string;
  readonly run: () => Promise<unknown>;
  state: 'waiting' | 'started' | 'done';
}

interface Page {
  readonly journal: Journal;
  /** Each fragment shader: its first pipeline while that is compiled, and then null. */
  readonly shaders: Map<string, Promise<void> | null>;
  /** Pipelines being compiled now, and those that wait for one of them to finish. */
  active: number;
  readonly waiting: Task[];
}

const pages = new Map<string, Page>();

function page(options: PipelineJournalOptions): Page {
  let found = pages.get(options.identity);
  if (found) return found;
  const journal = new Journal(options);
  let kept: PipelineJournal | undefined;
  try {
    kept = parse(options.store?.read(), options.identity);
  } catch {
    // A store that cannot be read holds nothing.
  }
  if (kept) journal.read(kept);
  // The ages of this visit are kept even if no pipeline is new, and what another runtime
  // kept is replaced.
  journal.changed();
  found = { journal, shaders: new Map(), active: 0, waiting: [] };
  pages.set(options.identity, found);
  return found;
}

/** What names the fragment shader of a pipeline, by the JSON of its descriptor. */
function shaderOf(text: string): string {
  const { vertex, fragment = vertex } = JSON.parse(text) as Record<string, object | undefined>;
  const { module, entryPoint, constants } = (fragment ?? {}) as Record<string, unknown>;
  return JSON.stringify([module, entryPoint, constants]);
}

/**
 * Has `device` compile ahead the render pipelines asked of it inside a declaration and those
 * of the journal, and keeps a journal of the others it makes. Call it before anything is made
 * with the device. Returns nothing for a device that cannot be watched.
 *
 * The device's own methods are replaced by ones that note what passes and call the browser's.
 * Nothing here fails the caller: a device that cannot be watched draws as it did.
 */
export function compileAhead(
  target: unknown,
  options: PipelineJournalOptions,
): PipelinesAhead | undefined {
  const device = target as Device;
  const shared = page(options);
  const { journal } = shared;
  const { counts } = journal;
  /** The name of each shader and layout this device made, and the last object of each name. */
  const names = new WeakMap<object, string>();
  const live = new Map<string, object>();
  /**
   * Pipelines this device was asked for ahead or made, and those it has: a browser keeps a
   * pipeline for as long as something holds it, so these are held for as long as the device
   * is. A renderer that takes the place of another is handed them again.
   */
  const asked = new Set<string>();
  const compiled = new Map<string, object>();
  /** Pipelines a draw of this device asked for, which are counted once. */
  const drawn = new Set<string>();
  /** Declarations open now, and what they asked for. */
  let declaring = 0;
  const opened: Task[] = [];
  /** The first pipelines of each declaration a frame may wait for, and since when one does. */
  const declarations = new Map<number, { readonly first: readonly Task[]; since?: number }>();
  let declared = 0;
  const now = options.now ?? (() => performance.now());
  const encode = (value: unknown) =>
    JSON.stringify(value, (_, member: unknown) =>
      typeof member === 'object' && member !== null ? (names.get(member) ?? member) : member,
    );
  const makers = {
    m: device.createShaderModule,
    b: device.createBindGroupLayout,
    l: device.createPipelineLayout,
  };
  const kinds = {
    createShaderModule: 'm',
    createBindGroupLayout: 'b',
    createPipelineLayout: 'l',
  } as const;
  const { createRenderPipeline, createRenderPipelineAsync } = device;
  if (
    [...Object.values(makers), createRenderPipeline, createRenderPipelineAsync].some(
      (method) => typeof method !== 'function',
    )
  )
    return undefined;

  /** The shader or layout of a name: the one the device made, or one made from the journal. */
  function object(name: string): object | undefined {
    const made = live.get(name);
    if (made) return made;
    const text = journal.objects.get(name);
    if (text === undefined) return undefined;
    const descriptor = revive(text);
    if (!descriptor) return undefined;
    const created = makers[name[0] as 'm' | 'b' | 'l'].call(device, descriptor);
    names.set(created, name);
    live.set(name, created);
    return created;
  }
  /** A descriptor with the objects its JSON names, unless one of them cannot be made. */
  function revive(text: string): object | undefined {
    let whole = true;
    const descriptor = JSON.parse(text, (_, member: unknown) => {
      if (typeof member !== 'string' || !named.test(member)) return member;
      const found = object(member);
      whole &&= found !== undefined;
      return found;
    }) as object;
    return whole ? descriptor : undefined;
  }

  function pump(): void {
    while (shared.active < (options.atOnce ?? 4)) {
      const next = shared.waiting.shift();
      if (!next) break;
      start(next);
    }
  }
  /** Starts a pipeline now, whether or not its turn has come. */
  function start(task: Task): void {
    if (task.state !== 'waiting') return;
    task.state = 'started';
    shared.active++;
    void task.run().finally(() => {
      task.state = 'done';
      shared.active--;
      pump();
    });
  }
  /**
   * Has the browser compile the pipeline of `text` beside the frames. `descriptor` gives what
   * it is made with when it is asked for; without one that is made from the journal.
   */
  function compile(text: string, descriptor?: object): Task {
    asked.add(text);
    counts.declared++;
    const make = async () => {
      // What a journal holds may be refused by a browser that changed since: such an error
      // stays here, away from the handler of the surface.
      device.pushErrorScope('validation');
      let pipeline: Promise<object> | undefined;
      try {
        const made = descriptor ?? revive(text);
        if (made) pipeline = createRenderPipelineAsync.call(device, made);
      } catch {
        // A descriptor the browser does not take.
      }
      const refused = device.popErrorScope().catch(() => null);
      try {
        if (pipeline) {
          const made = await pipeline;
          // A draw that came first compiled its own.
          if (!compiled.has(text)) compiled.set(text, made);
          counts.compiled++;
        }
        if (!pipeline || (await refused)) forget(text);
      } catch (error) {
        // A device that is lost compiles nothing, and its journal is as good as it was.
        if ((error as { reason?: unknown } | null)?.reason === 'validation') forget(text);
      }
    };
    const run = () => {
      const { shaders } = shared;
      const shader = shaderOf(text);
      const first = shaders.get(shader);
      if (first) return first.then(make);
      const made = make();
      // Whatever became of it, the others wait no longer.
      if (first === undefined)
        shaders.set(
          shader,
          made.finally(() => shaders.set(shader, null)),
        );
      return made;
    };
    return { text, run, state: 'waiting' };
  }
  function forget(text: string): void {
    counts.refused++;
    // A draw that asks for it finds out why it was refused.
    asked.delete(text);
    if (journal.entries.delete(text)) journal.changed();
  }
  /**
   * The pipelines of the journal in its order: those among `declared`, and those nothing
   * asked this device for yet.
   */
  function journalled(declared: readonly Task[]): Task[] {
    const named = new Map(declared.map((task) => [task.text, task]));
    const tasks: Task[] = [];
    for (const text of journal.entries.keys()) {
      const task = named.get(text) ?? (asked.has(text) ? undefined : compile(text));
      if (task) tasks.push(task);
    }
    return tasks;
  }
  function declare(open: boolean): number {
    if (open) {
      declaring++;
      return 0;
    }
    if (!declaring || --declaring) return 0;
    const tasks = opened.splice(0);
    let first = tasks.slice(0, FIRST);
    if (!declared) {
      // What a surface opens with: the first frame waits for the first pipelines of the
      // declaration and of the journal, which start all at once. An app drew with those of
      // the journal before, and with what a declaration names it may never: they go first,
      // also those the declaration names further down.
      const kept = journalled(tasks);
      first = [...first, ...kept.slice(0, FIRST)];
      first.forEach(start);
      shared.waiting.unshift(...new Set([...kept, ...tasks]));
    } else {
      // What is declared later goes first: an effect an app registered is drawn with, and of
      // the variants the renderer named when the surface opened some never are.
      shared.waiting.unshift(...tasks);
    }
    // Those started are no longer waiting for a turn.
    for (let index = shared.waiting.length; index--;)
      if (shared.waiting[index]?.state !== 'waiting') shared.waiting.splice(index, 1);
    pump();
    declared++;
    if (!first.length) return 0;
    declarations.set(declared, { first });
    return declared;
  }
  function waits(number: number): boolean {
    const declaration = declarations.get(number);
    if (!declaration) return false;
    const { first } = declaration;
    const since = (declaration.since ??= now());
    // A frame needs them: their turn is now.
    first.forEach(start);
    if (first.every((task) => task.state === 'done') || now() - since > LONGEST_WAIT) {
      declarations.delete(number);
      return false;
    }
    return true;
  }

  for (const [method, kind] of Object.entries(kinds) as [keyof typeof kinds, 'm' | 'b' | 'l'][])
    device[method] = function (this: Device, descriptor: object) {
      const made = makers[kind].call(this, descriptor);
      try {
        const text = encode(descriptor);
        const name = kind + ':' + hash(text);
        names.set(made, name);
        live.set(name, made);
        if (text.length <= LONGEST && !journal.objects.has(name)) journal.objects.set(name, text);
      } catch {
        // A descriptor JSON cannot hold: the pipelines made of it are not kept.
      }
      return made;
    };
  device.createRenderPipeline = function (this: Device, descriptor: object) {
    let parts: string[] | undefined;
    try {
      parts = Object.entries(descriptor)
        .filter(([, member]) => member !== undefined)
        .map(([name, member]) => JSON.stringify(name) + ':' + encode(member));
    } catch {
      // As above.
    }
    const text = parts && '{' + parts.join(',') + '}';
    if (declaring) {
      if (text !== undefined && !asked.has(text)) opened.push(compile(text, descriptor));
      // Nothing draws with what a declaration is handed.
      return {};
    }
    if (text === undefined || !parts) return createRenderPipeline.call(this, descriptor);
    const ready = compiled.get(text);
    const entry = journal.entries.get(text);
    if (!drawn.has(text)) {
      drawn.add(text);
      if (ready) counts.ahead++;
      else if (asked.has(text)) counts.late++;
      else counts.unseen++;
      // What is compiled here, inside a frame, is kept for the next visit if its shaders and
      // layout can be made again: what no declaration names is compiled ahead then, and what
      // one names is compiled before the first frame.
      if (entry) {
        entry.age = 0;
        entry.made ??= journal.made++;
        journal.changed();
      } else if (!ready) {
        const whole = [...text.matchAll(/"([mbl]:[^"]+)"/g)].every(([, name = '']) =>
          journal.objects.has(name),
        );
        if (whole && /"layout":"l:/.test(text) && /"module":"m:/.test(text)) {
          journal.entries.set(text, { parts, age: 0, made: journal.made++ });
          journal.changed();
        }
      }
    }
    if (ready) return ready;
    const made = createRenderPipeline.call(this, descriptor);
    asked.add(text);
    compiled.set(text, made);
    return made;
  };

  return { declare, waits, counts: () => counts };
}

/** Forgets the journals of the page. Tests start each from nothing. */
export function forgetPipelineJournals(): void {
  pages.clear();
}
