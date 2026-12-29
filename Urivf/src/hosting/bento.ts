// SPDX-License-Identifier: BSD-3-Clause
import type { ScrollFrameRequest, ScrollFrameResult } from './bento.generated.ts';
import { bindSession, type Commands, type BentoSession } from './bento-session.generated.ts';
import { engineCommands, type BentoEngine } from './bento-web.generated.ts';
import { admittedParagraphDemand, prepareLayoutPolicy } from './bento-pipeline.ts';
import { compareBox, compareSliver, delegateSize, measuredSize } from './bento-local.ts';
export { prepareLayoutPolicy } from './bento-pipeline.ts';
export type { BentoSession } from './bento-session.generated.ts';
export type { BentoEngine } from './bento-web.generated.ts';
/** The engine rejected a command. Its state is as it was before that command. */
export class BentoEngineError extends Error {
  constructor(
    message: string,
    /** The tree node whose rule or input was rejected, when a tree layout failed. */
    readonly node: number | null,
  ) {
    super(message);
    this.name = 'BentoEngineError';
  }
}

/** Shared by the two transports. No timing or per-call allocation without a reader. */
export function measureBentoTransport(now: () => number) {
  const empty = () => ({
    calls: 0,
    requestBytes: 0,
    responseBytes: 0,
    roundTripMs: 0,
    failures: 0,
  });
  type Counts = ReturnType<typeof empty>;
  const captures = new Set<{ total: Counts; commands: Map<string, Counts> }>();
  return {
    measureHost() {
      const capture = { total: empty(), commands: new Map<string, Counts>() };
      captures.add(capture);
      return {
        finish() {
          captures.delete(capture);
          return {
            ...capture.total,
            commands: Object.fromEntries(
              [...capture.commands].map(([name, counts]) => [name, { ...counts }]),
            ),
          };
        },
      };
    },
    start(command: string, requestBytes: number) {
      if (!captures.size) return undefined;
      const name = command.slice(command.indexOf('|') + 1);
      const active: Counts[] = [];
      for (const capture of captures) {
        let counts = capture.commands.get(name);
        if (!counts) capture.commands.set(name, (counts = empty()));
        active.push(capture.total, counts);
      }
      for (const counts of active) {
        counts.calls++;
        counts.requestBytes += requestBytes;
      }
      const started = now();
      return (bytes: number, failed = false) => {
        const duration = now() - started;
        for (const counts of active) {
          counts.responseBytes += bytes;
          counts.roundTripMs += duration;
          if (failed) counts.failures++;
        }
      };
    },
  };
}

type MeasurementOps = Pick<
  BentoSession,
  | 'prepareParagraph'
  | 'measuredSize'
  | 'editorWidth'
  | 'editorHeight'
  | 'editorViewport'
  | 'editorBaseline'
>;
const measurementOps = new WeakMap<BentoSession, MeasurementOps>();
const frameSessions = new WeakMap<
  BentoSession,
  (read: () => ScrollFrameRequest) => ScrollFrameResult
>();
export function requestScrollFrame(session: BentoSession, read: () => ScrollFrameRequest) {
  return frameSessions.get(session)!(read);
}
export function supportsScrollFrame(session: BentoSession) {
  return !session.closed && frameSessions.has(session);
}
/** A session backed by the generated engine contract can reuse pure computation results. */
export function isEngineLayoutSession(session: BentoSession): boolean {
  return !session.closed && measurementOps.has(session);
}

// Renderers reuse a completed scalar Rust reply. Public session commands keep
// their generation semantics, including for caller-supplied measurement hosts.
export function layoutMeasurements(session: BentoSession): MeasurementOps {
  return measurementOps.get(session) ?? session;
}

function cacheMeasurements(session: BentoSession): MeasurementOps {
  type Scalar = number | boolean | null;
  const coordinate = (n: Scalar) => (Object.is(n, -0) ? '-0' : String(n));
  const limits = (b: import('./bento.generated.ts').Bounds) => [
    b.min_width,
    b.max_width,
    b.min_height,
    b.max_height,
  ];
  function memo<I, T extends object | number>(
    operation: (input: I) => T,
    fields: (input: I) => Scalar[],
  ) {
    const cache = new Map<string, T>();
    const copy = (value: T): T => (typeof value === 'number' ? value : Object.assign({}, value));
    return (input: I) => {
      if (session.closed) throw new Error('Bento session is closed');
      const key = fields(input).map(coordinate).join('/');
      const hit = cache.get(key);
      if (hit !== undefined) return copy(hit);
      const save = (value: T) => {
        if (cache.size >= 256 && !cache.has(key)) cache.delete(cache.keys().next().value!);
        cache.set(key, copy(value));
        return value;
      };
      return save(operation(input));
    };
  }
  const widths = new Map<string, import('./bento.generated.ts').ParagraphDemand>();
  const heights = new Map<string, boolean>();
  function remember<T>(cache: Map<string, T>, key: string, value: T) {
    if (cache.size >= 512 && !cache.has(key)) cache.delete(cache.keys().next().value!);
    cache.set(key, value);
  }
  const axisKey = (min: number, max: number) => coordinate(min) + '/' + coordinate(max);
  return {
    prepareParagraph(q) {
      if (session.closed) throw new Error('Bento session is closed');
      const b = q.bounds;
      const width =
        axisKey(b.min_width, b.max_width) +
        '/' +
        q.soft_wrap +
        '/' +
        q.ellipsis +
        '/' +
        q.intrinsic;
      const height = axisKey(b.min_height, b.max_height);
      const known = widths.get(width);
      const heightRule = heights.get(height);
      if (known && heightRule !== undefined) return { ...known, accept_natural_height: heightRule };
      const save = (value: import('./bento.generated.ts').ParagraphDemand) => {
        remember(widths, width, { ...value });
        remember(heights, height, value.accept_natural_height);
        return value;
      };
      const projected = admittedParagraphDemand(session, q);
      if (projected) return save(projected);
      return save(session.prepareParagraph(q));
    },
    measuredSize: (q) => session.measuredSize(q),
    editorViewport: memo(session.editorViewport, (q) => [
      q.size.width,
      q.size.height,
      q.multiline,
      q.paragraph_height,
      q.intrinsic,
      q.cursor,
    ]),
    editorBaseline: memo(session.editorBaseline, (q) => [
      q.height,
      q.line_height,
      q.distance,
      q.center,
    ]),
    editorWidth: memo(session.editorWidth, (q) => [
      ...limits(q.bounds),
      q.force_line,
      q.intrinsic,
      q.cursor,
    ]),
    editorHeight: memo(session.editorHeight, (q) => [
      q.width,
      q.minimum,
      q.line_height,
      q.min_lines,
      q.max_lines,
      q.text,
      q.natural,
    ]),
  };
}

/** A session over engine commands that answer before they return. */
export function createBentoSession(
  commands: Commands,
  release: () => void = () => {},
): BentoSession {
  let closed = false;
  let generation = 0;
  function nextGeneration() {
    if (closed) throw new Error('Bento session is closed');
    if (generation === 0xffffffff) throw new Error('Bento session exhausted its generations');
    return ++generation;
  }
  const call = <T>(operation: (generation: number) => T): T => operation(nextGeneration());
  const session = bindSession(
    commands,
    call,
    () => closed,
    () => {
      if (closed) return;
      closed = true;
      return release();
    },
  );
  // These checks need no engine state. No transport carries them.
  const open =
    <I, O>(rule: (input: I) => O) =>
    (input: I) => {
      if (closed) throw new Error('Bento session is closed');
      return rule(input);
    };
  Object.assign(session, {
    compareBox: open(compareBox),
    compareSliver: open(compareSliver),
    delegateSize: open(delegateSize),
    measuredSize: open(measuredSize),
  });
  measurementOps.set(session, cacheMeasurements(session));
  if (
    typeof commands.scroll_frame === 'function' &&
    typeof commands.resume_scroll_frame === 'function'
  )
    frameSessions.set(session, (read) => call((g) => commands.scroll_frame(read(), g)));
  return session;
}

/** A session over an engine instance: the WASM module in the page or WebView. */
export function createEngineSession(
  engine: BentoEngine,
  options: { readonly release?: () => void } = {},
): BentoSession {
  const session = createBentoSession(engineCommands(engine), options.release);
  prepareLayoutPolicy(session);
  return session;
}
