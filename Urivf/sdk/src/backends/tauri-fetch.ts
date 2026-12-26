// SPDX-License-Identifier: BSD-3-Clause
/** `@urivf/sdk/fetch` in a native app. The Rust side is `Urivf/platform/tauri/fetch.rs`. */
import { invoke } from '@tauri-apps/api/core';
import type { FetchInit } from '../fetch.ts';
import { browserBody, isDeviceFile, nativePath } from '../runtime/device-file.ts';

interface Head {
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly redirected: boolean;
  readonly headers: [string, string][];
  readonly body: boolean;
}

const command = 'plugin:urivf-platform|fetch_';
/** The connection writes these itself. */
const connectionHeaders = [
  'connection',
  'content-length',
  'expect',
  'host',
  'http2-settings',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];
// A page that was loaded again must not reuse the names of its earlier requests.
const session = globalThis.crypto.getRandomValues(new Uint32Array(4)).join('-');
let count = 0;

const cancel = (id: string) => void invoke(command + 'cancel', { id }).catch(() => {});
/** Responses that the app dropped without reading them still hold a connection. */
const dropped = new FinalizationRegistry<Exchange>((exchange) => exchange.stop());

/** Fails like the browser's `fetch`. The cause tells what went wrong. */
function networkError(error: unknown): TypeError {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const cause = Object.assign(new Error(typeof message === 'string' ? message : String(error)), {
    code: typeof code === 'string' ? code : 'network',
  });
  return new TypeError('Failed to fetch: ' + cause.message, { cause });
}

class Exchange {
  /** Why the body ended early. The browser reports every such reason as "Failed to fetch". */
  failure: unknown;
  private open = true;
  private interrupt: ((reason: unknown) => void) | undefined;

  constructor(
    private readonly id: string,
    private readonly signal: AbortSignal | null | undefined,
  ) {
    signal?.addEventListener('abort', this.abort, { once: true });
  }

  private readonly abort = () => {
    this.failure = this.signal!.reason;
    this.stop();
    this.interrupt?.(this.failure);
  };

  /** One command at a time. An abort answers at once and leaves the rest to Rust. */
  call<T>(name: 'send' | 'read', payload: Record<string, unknown> | Uint8Array): Promise<T> {
    return new Promise((resolve, reject) => {
      const fail = (reason: unknown) => {
        this.failure ??= reason;
        reject(this.failure);
      };
      if (this.failure !== undefined) return reject(this.failure);
      this.interrupt = fail;
      invoke<T>(command + name, payload).then(resolve, (error: unknown) => {
        this.end();
        fail(networkError(error));
      });
    });
  }

  /** Rust has nothing left for this request. */
  end(): void {
    this.open = false;
    this.signal?.removeEventListener('abort', this.abort);
    dropped.unregister(this);
  }

  stop(): void {
    if (!this.open) return;
    this.end();
    cancel(this.id);
  }

  /** Each read of the app asks Rust once, so a body the app leaves alone stays on the server. */
  body(): ReadableStream<Uint8Array<ArrayBuffer>> {
    const source: UnderlyingDefaultSource<Uint8Array<ArrayBuffer>> = {
      pull: async (controller) => {
        const data = await this.call<ArrayBuffer | number[]>('read', { id: this.id });
        const bytes = Array.isArray(data) ? Uint8Array.from(data) : new Uint8Array(data);
        if (bytes.length) controller.enqueue(bytes);
        else {
          this.end();
          controller.close();
        }
      },
      cancel: () => this.stop(),
    };
    dropped.register(source, this, this);
    return new ReadableStream(source, { highWaterMark: 0 });
  }
}

/** A script cannot give a `Response` its address or its `Set-Cookie` headers. */
class NativeResponse extends Response {
  private readonly head: Head;
  private readonly exchange: Exchange;
  private readonly received: Headers;

  constructor(body: ReadableStream | null, head: Head, exchange: Exchange) {
    const { status, statusText, headers } = head;
    super(body, { status, statusText, headers });
    this.head = head;
    this.exchange = exchange;
    this.received = new Headers(headers);
  }

  override get url(): string {
    return this.head.url;
  }
  override get redirected(): boolean {
    return this.head.redirected;
  }
  override get headers(): Headers {
    return this.received;
  }
  override clone(): Response {
    return new NativeResponse(super.clone().body, this.head, this.exchange);
  }

  private read<T>(result: Promise<T>): Promise<T> {
    return result.catch((error: unknown) => {
      throw this.exchange.failure ?? error;
    });
  }
  override arrayBuffer(): Promise<ArrayBuffer> {
    return this.read(super.arrayBuffer());
  }
  override blob(): Promise<Blob> {
    return this.read(super.blob());
  }
  override async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await this.arrayBuffer());
  }
  override formData(): Promise<FormData> {
    return this.read(super.formData());
  }
  override json(): Promise<any> {
    return this.read(super.json());
  }
  override text(): Promise<string> {
    return this.read(super.text());
  }
}

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(text);
}

/**
 * Android delivers messages as text, and the page stands still while a body passes. Larger bodies
 * would also need more memory than an app has there.
 */
const androidBodyLimit = 16 * 1024 * 1024;

/** One binary message carries the input and the body, except on Android. */
function message(input: Record<string, unknown>, body: Uint8Array) {
  if (/\bAndroid\b/.test(navigator.userAgent)) {
    if (body.length > androidBodyLimit)
      throw new TypeError(
        'Native fetch: a body on Android is limited to 16 MiB. A picked file has no limit',
      );
    return { ...input, body: base64(body) };
  }
  const json = new TextEncoder().encode(JSON.stringify(input));
  const bytes = new Uint8Array(4 + json.length + body.length);
  new DataView(bytes.buffer).setUint32(0, json.length, true);
  bytes.set(json, 4);
  bytes.set(body, 4 + json.length);
  return bytes;
}

/** An option that cannot be honored fails instead of being ignored. */
function checkOptions(request: Request, headers: Headers): void {
  const refuse = (reason: string) => {
    throw new TypeError('Native fetch: ' + reason);
  };
  if (request.credentials === 'include')
    refuse("cookies are not stored. Read Set-Cookie and send Cookie instead of 'include'");
  if (request.integrity) refuse('integrity is not supported');
  if (request.keepalive) refuse('keepalive is not supported. The request ends with its page');
  if (!['', 'about:client'].includes(request.referrer))
    refuse('referrer is not supported. Set the Referer header');
  for (const name of connectionHeaders)
    if (headers.has(name)) refuse(`the connection sets the ${name} header itself`);
}

export async function fetch(input: RequestInfo | URL, init?: FetchInit): Promise<Response> {
  const source = input instanceof Request ? input : undefined;
  const page = globalThis.document;
  const url = new URL(source?.url ?? String(input), page?.baseURI ?? location.href);
  const file = isDeviceFile(init?.body) ? init.body : undefined;
  // The app's own files and the blob: and data: addresses exist only in the WebView.
  const external = /^https?:$/.test(url.protocol) && url.origin !== location.origin;
  const path = file && external ? nativePath(file) : undefined;
  const options = file
    ? { ...init, body: path === undefined ? await browserBody(file) : new Uint8Array() }
    : (init as RequestInit | undefined);
  if (!external) return globalThis.fetch(input, options);
  if (!page)
    throw new TypeError('Native fetch: only the page can call other servers, not a worker');

  const signal = options?.signal === undefined ? source?.signal : options.signal;
  signal?.throwIfAborted();
  // The browser checks the options and encodes the body. It also drops the headers that a page
  // may not set, so those come from the app.
  const request = new Request(input, options);
  const headers = new Headers(options?.headers ?? source?.headers);
  checkOptions(request, headers);
  const type = request.headers.get('content-type');
  if (type && !headers.has('content-type')) headers.set('content-type', type);
  if (!headers.has('user-agent')) headers.set('user-agent', navigator.userAgent);
  const { method, redirect } = request;
  const bodyless = path !== undefined || method === 'GET' || method === 'HEAD';
  const body = bodyless ? new Uint8Array() : new Uint8Array(await request.arrayBuffer());
  signal?.throwIfAborted();

  const id = session + '-' + count++;
  const parts = { id, method, url: url.href, headers: [...headers], redirect, file: path };
  const payload = message(parts, body);
  const exchange = new Exchange(id, signal);
  const head = await exchange.call<Head>('send', payload);
  if (!head.body) exchange.end();
  if (head.status > 599) {
    exchange.stop();
    throw networkError({ message: 'The server answered with status ' + head.status });
  }
  return new NativeResponse(
    head.body ? exchange.body() : null,
    { ...head, url: head.url.split('#')[0]! },
    exchange,
  );
}
