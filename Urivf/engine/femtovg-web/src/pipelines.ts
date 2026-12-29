// SPDX-License-Identifier: BSD-3-Clause
/**
 * Render pipelines compiled before a frame needs them.
 *
 * A browser compiles a render pipeline when a device first makes it, and no frame is shown
 * until that is done. On a phone's GPU one takes about 150 ms, and a page that shows for the
 * first time draws with a dozen that no frame drew with before. The same pipeline asked for
 * with `createRenderPipelineAsync` is compiled beside the frames, and Chromium keeps one
 * pipeline for each content: made again later, by the renderer, it is there at once.
 *
 * So the loader keeps a journal of the shaders, layouts and render pipelines the device of a
 * surface makes, and has the next device compile them ahead. The journal lasts between visits
 * in the page's storage, and a runtime starts with the one its package holds (`seed`).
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
  /** The runtime that made the pipelines. Another runtime starts from its own seed. */
  readonly identity: string;
  /** The canvas format the pipelines were recorded with, when it is not the reader's. */
  readonly screen?: string;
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
  /** The journal a runtime starts with where the store holds none of its own. */
  readonly seed?: (() => Promise<PipelineJournal | undefined>) | undefined;
  /** The canvas format of this browser, which the pipelines of a seed are moved to. */
  readonly screen?: string | undefined;
  /** Pipelines compiled at one time after the first ones. */
  readonly atOnce?: number | undefined;
  /** Runs `write` some time later. Tests run it themselves. */
  readonly defer?: ((write: () => void) => void) | undefined;
}

/** Pipelines a journal keeps at most. */
const MOST = 256;
/** Visits a pipeline stays in the journal without a surface making it. */
const KEPT_VISITS = 8;
/**
 * The first pipelines of a journal are those the first frame draws with, which waits for
 * them: they are compiled all at once. On a Galaxy S25 the first frame of a sample was done
 * 1.3 to 1.8 s after the page opened so, and 2.1 to 3.6 s with each compiled as it was drawn.
 */
const FIRST = 20;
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

/** What the surfaces of a page asked of its journal. Tests read it. */
export interface PipelineCounts {
  /** Pipelines the browser compiled ahead, and those of the journal it refused. */
  compiled: number;
  refused: number;
  /** Pipelines a surface made that were compiled ahead by then, */
  ahead: number;
  /** that the journal held and the browser had not compiled yet, */
  late: number;
  /** and that the journal did not hold. */
  unseen: number;
}

/** The pipelines of one page: every device of a runtime reads and writes the same journal. */
class Journal {
  /** Pipelines by the JSON of their descriptor, in the order they are compiled ahead. */
  readonly entries = new Map<string, Entry>();
  readonly objects = new Map<string, string>();
  readonly counts: PipelineCounts = { compiled: 0, refused: 0, ahead: 0, late: 0, unseen: 0 };
  /** Pipelines this visit made. */
  made = 0;
  private saving = false;

  constructor(private readonly options: PipelineJournalOptions) {}

  /** Takes what was kept. Every pipeline is a visit older by now, and the oldest leave. */
  read(kept: PipelineJournal): void {
    const format = (part: string) =>
      kept.screen && this.options.screen && kept.screen !== this.options.screen
        ? part.replaceAll(`"format":"${kept.screen}"`, `"format":"${this.options.screen}"`)
        : part;
    const parts = kept.parts.map(format);
    const pipelines = kept.pipelines
      .map(([age = 0, ...members]) => ({
        age: age + 1,
        parts: members.map((member) => parts[member] ?? ''),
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

interface Page {
  readonly journal: Journal;
  /** Resolves once the journal holds what was kept or what the runtime starts with. */
  readonly ready: Promise<void>;
  /** Pipelines being compiled now, and those that wait for one of them to finish. */
  active: number;
  readonly waiting: (() => Promise<unknown>)[];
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
  let ready = Promise.resolve();
  if (kept) {
    journal.read(kept);
    // The ages of this visit are kept even if no pipeline is new.
    journal.changed();
  } else if (options.seed)
    ready = options.seed().then(
      (seed) => {
        if (seed) journal.read(seed);
        journal.changed();
      },
      () => undefined,
    );
  found = { journal, ready, active: 0, waiting: [] };
  pages.set(options.identity, found);
  return found;
}

/**
 * Keeps a journal of what `device` makes and compiles the journal's pipelines ahead. Call it
 * before anything is made with the device.
 *
 * The device's own methods are replaced by ones that note what passes and call the browser's.
 * Nothing here fails the caller: a device that cannot be watched draws as it did.
 */
export function compileAhead(target: unknown, options: PipelineJournalOptions): void {
  const device = target as Device;
  const { journal, ready } = page(options);
  const shared = pages.get(options.identity) as Page;
  /** The name of each shader and layout this device made, and the last object of each name. */
  const names = new WeakMap<object, string>();
  const live = new Map<string, object>();
  /** Pipelines asked to be compiled ahead, and those compiled: the browser keeps a pipeline
   * for as long as something holds it, so these are held for as long as the device is. */
  const asked = new Set<string>();
  const compiled = new Map<string, object>();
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
    return;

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
    while (shared.active < (options.atOnce ?? 4) && shared.waiting.length) start();
  }
  function start(): void {
    const next = shared.waiting.shift();
    if (!next) return;
    shared.active++;
    void next().finally(() => {
      shared.active--;
      pump();
    });
  }
  /** Asks the browser for the pipelines of the journal, in its order. */
  function compile(): void {
    let first = FIRST;
    for (const text of journal.entries.keys()) {
      if (asked.has(text)) continue;
      asked.add(text);
      shared.waiting.push(async () => {
        // What the journal holds may be refused by a browser that changed since: such an
        // error stays here, away from the handler of the surface.
        device.pushErrorScope('validation');
        let pipeline: Promise<object> | undefined;
        try {
          const descriptor = revive(text);
          if (descriptor) pipeline = createRenderPipelineAsync.call(device, descriptor);
        } catch {
          // A descriptor the browser does not take.
        }
        const refused = device.popErrorScope().catch(() => null);
        try {
          if (pipeline) {
            compiled.set(text, await pipeline);
            journal.counts.compiled++;
          }
          if (!pipeline || (await refused)) forget(text);
        } catch (error) {
          // A device that is lost compiles nothing, and its journal is as good as it was.
          if ((error as { reason?: unknown } | null)?.reason === 'validation') forget(text);
        }
      });
      if (first-- > 0) start();
    }
    pump();
  }
  function forget(text: string): void {
    journal.counts.refused++;
    if (journal.entries.delete(text)) journal.changed();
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
    try {
      note(descriptor);
    } catch {
      // As above.
    }
    return createRenderPipeline.call(this, descriptor);
  };
  function note(descriptor: object): void {
    const parts = Object.entries(descriptor)
      .filter(([, member]) => member !== undefined)
      .map(([name, member]) => JSON.stringify(name) + ':' + encode(member));
    const text = '{' + parts.join(',') + '}';
    const entry = journal.entries.get(text);
    // A pipeline is counted and placed the first time a visit makes it.
    if (entry?.made !== undefined) return;
    const { counts } = journal;
    if (compiled.has(text)) counts.ahead++;
    else if (entry && asked.has(text)) counts.late++;
    else counts.unseen++;
    if (entry) {
      entry.age = 0;
      entry.made = journal.made++;
    } else {
      // Only a pipeline whose shaders and layout the journal can make again is kept.
      const whole = [...text.matchAll(/"([mbl]:[^"]+)"/g)].every(([, name = '']) =>
        journal.objects.has(name),
      );
      if (!whole || !/"layout":"l:/.test(text) || !/"module":"m:/.test(text)) return;
      journal.entries.set(text, { parts, age: 0, made: journal.made++ });
      // The device is about to compile it itself.
      asked.add(text);
    }
    journal.changed();
  }

  void ready.then(compile);
}

/** What the surfaces of this page asked of the journal of a runtime. */
export function pipelineCounts(identity: string): PipelineCounts | undefined {
  return pages.get(identity)?.journal.counts;
}

/** Forgets the journals of the page. Tests start each from nothing. */
export function forgetPipelineJournals(): void {
  pages.clear();
}
