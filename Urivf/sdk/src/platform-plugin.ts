// SPDX-License-Identifier: BSD-3-Clause
import type { BinaryMessenger } from '@urivf/core/services/binary-messenger';
import { MethodChannel, EventChannel } from '@urivf/core/services/platform-channel';
import { StandardMethodCodec } from '@urivf/core/services/message-codecs';
import { PlatformException } from '@urivf/core/services/message-codec';
import type {
  BroadcastStream,
  StreamObserver,
  StreamSubscription,
} from '@urivf/core/services/event-stream';
import type { Disposable } from '@urivf/core/foundation/disposable';
import type { ApplicationDefinition } from '@urivf/core/hosting/runtime';
import type { PluginPlatformMessagePort } from './runtime/plugin-port.ts';

type Target = 'web' | 'native';
export interface PluginEnvironment {
  readonly target: Target;
  readonly document?: Document;
  invokeBackend(command: string, input: unknown): Promise<unknown>;
  invokeNative(command: string, input: unknown): Promise<unknown>;
}
export interface PluginMethod<A, R> {
  readonly arguments: A;
  readonly result: R;
}
type Methods = Record<string, PluginMethod<unknown, unknown>>;
export interface PluginManifest {
  readonly id: string;
  readonly version: string;
  readonly targets: readonly Target[];
}
export interface PluginAdapter<M extends Methods, E> {
  readonly methods: {
    readonly [K in keyof M]: (
      input: M[K]['arguments'],
      signal: AbortSignal,
    ) => M[K]['result'] | PromiseLike<M[K]['result']>;
  };
  watch?(emit: (event: E) => void, signal: AbortSignal): Disposable | PromiseLike<Disposable>;
  dispose?(): void | Promise<void>;
}
export interface PluginClient<M extends Methods, E> {
  invoke<K extends keyof M & string>(method: K, input: M[K]['arguments']): Promise<M[K]['result']>;
  listen(observer: StreamObserver<E>): StreamSubscription<E>;
}
export interface AppPlugin {
  readonly manifest: PluginManifest;
  install(port: PluginPlatformMessagePort, environment: PluginEnvironment): void;
}
const codec = new StandardMethodCodec();
function unavailable(code: string, message: string): never {
  throw new PlatformException({ code, message });
}

/** A published package can use one typed facade with a separate adapter for each target. */
export function definePlatformPlugin<M extends Methods, E>(
  declaration: PluginManifest,
  adapters: Partial<Record<Target, (environment: PluginEnvironment) => PluginAdapter<M, E>>>,
): AppPlugin & {
  connect(context: { readonly binaryMessenger?: BinaryMessenger }): PluginClient<M, E>;
} {
  const { id, version, targets } = declaration;
  if (
    !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*){1,5}$/.test(id) ||
    id.length > 120 ||
    !/^[1-9]\d{0,5}\.\d{1,6}\.\d{1,6}$/.test(version) ||
    !targets.length ||
    new Set(targets).size !== targets.length ||
    targets.some(
      (target) =>
        (target !== 'web' && target !== 'native') || typeof adapters[target] !== 'function',
    )
  )
    throw new Error('Invalid application plugin declaration');
  const manifest = Object.freeze({ id, version, targets: Object.freeze([...targets]) });
  const methods = 'urivf/plugins/' + id + '/methods';
  const events = 'urivf/plugins/' + id + '/events';

  const plugin: AppPlugin & {
    connect(context: { readonly binaryMessenger?: BinaryMessenger }): PluginClient<M, E>;
  } = {
    manifest,
    install(port, environment) {
      if (!manifest.targets.includes(environment.target))
        unavailable('plugin-unsupported-target', id + ' does not support ' + environment.target);
      const adapter = adapters[environment.target]!(environment);
      const check = (received: unknown) => {
        if (received !== version)
          unavailable('plugin-version-mismatch', id + ' requires plugin version ' + version);
      };
      port.registerMethod(methods, codec, (call, { signal }) => {
        const argumentsValue = call.arguments;
        if (!Array.isArray(argumentsValue) || argumentsValue.length !== 2)
          unavailable('plugin-invalid-arguments', 'Expected version and method arguments');
        check(argumentsValue[0]);
        const method = call.method;
        if (!Object.hasOwn(adapter.methods, method))
          unavailable('plugin-unknown-method', 'Unknown method on ' + id + ': ' + method);
        return adapter.methods[method]!(argumentsValue[1], signal);
      });
      let active: { controller: AbortController; connection: Promise<Disposable> } | undefined;
      const stop = async () => {
        const previous = active;
        if (!previous) return;
        active = undefined;
        previous.controller.abort();
        await previous.connection.then(
          (connection) => connection.dispose(),
          () => {},
        );
      };
      port.registerMethod(events, codec, async (call, { signal }) => {
        check(call.arguments);
        if (call.method === 'cancel') {
          await stop();
          return null;
        }
        if (call.method !== 'listen' || !adapter.watch)
          unavailable('plugin-unsupported-method', id + ' has no event source');
        if (active) unavailable('plugin-busy', id + ' already has an event subscription');
        const controller = new AbortController();
        const subscription = {
          controller,
          connection: Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return adapter.watch!((event) => {
              if (controller.signal.aborted || signal.aborted) return;
              void port.emit(events, codec.encodeSuccessEnvelope(event)).catch(() => {});
            }, controller.signal);
          }),
        };
        active = subscription;
        try {
          await subscription.connection;
        } catch (error) {
          if (active === subscription) active = undefined;
          throw error;
        }
        return null;
      });
      port.onStop(() => active?.controller.abort());
      port.own({
        async dispose() {
          try {
            await stop();
          } finally {
            await adapter.dispose?.();
          }
        },
      });
    },
    ...createPlatformPluginClient<M, E>({ id, version }),
  };
  return Object.freeze(plugin);
}

export function createPlatformPluginClient<M extends Methods, E>({
  id,
  version,
}: Pick<PluginManifest, 'id' | 'version'>): {
  connect(context: { readonly binaryMessenger?: BinaryMessenger }): PluginClient<M, E>;
} {
  const methods = 'urivf/plugins/' + id + '/methods';
  const events = 'urivf/plugins/' + id + '/events';
  const clients = new WeakMap<BinaryMessenger, PluginClient<M, E>>();
  return {
    connect(context) {
      const messenger = context.binaryMessenger;
      if (!messenger)
        return unavailable('plugin-unavailable', 'Platform messenger unavailable for ' + id);
      const existing = clients.get(messenger);
      if (existing) return existing;
      const channel = new MethodChannel(methods, codec, messenger);
      let stream: BroadcastStream<E> | undefined;
      const client: PluginClient<M, E> = {
        async invoke<K extends keyof M & string>(method: K, input: M[K]['arguments']) {
          return (await channel.invokeMethod(method, [version, input])) as M[K]['result'];
        },
        listen(observer) {
          stream ??= new EventChannel(events, codec, messenger, {
            controlBinaryMessenger: messenger,
          }).receiveBroadcastStream(version) as BroadcastStream<E>;
          return stream.listen(observer);
        },
      };
      clients.set(messenger, client);
      return client;
    },
  };
}

const appPlugins = new WeakMap<ApplicationDefinition, readonly AppPlugin[]>();
export function bindAppPlugins(
  definition: ApplicationDefinition,
  plugins: readonly AppPlugin[],
): void {
  if (
    plugins.length > 64 ||
    new Set(plugins.map((plugin) => plugin.manifest.id)).size !== plugins.length
  )
    throw new Error('Duplicate application plugins or plugin limit exceeded');
  appPlugins.set(definition, Object.freeze([...plugins]));
}
export function installAppPlugins(
  definition: ApplicationDefinition,
  port: PluginPlatformMessagePort,
  environment: PluginEnvironment,
  features: readonly AppPlugin[] = [],
): void {
  const all = [...(appPlugins.get(definition) ?? []), ...features];
  if (new Set(all.map((plugin) => plugin.manifest.id)).size !== all.length)
    throw new Error('Duplicate application plugin ID');
  for (const plugin of all) plugin.install(port, environment);
}
