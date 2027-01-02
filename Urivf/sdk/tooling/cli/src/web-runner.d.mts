import type { ProviderCohort } from '@urivf/sdk/runtime/cohorts';
import type { BackendIdentity } from '@urivf/sdk/backends/backend-contract';
import type { ViteDevServer } from 'vite';

export interface WebRunnerOptions {
  readonly app: string;
  readonly mode?: 'debug' | 'release';
  readonly directory?: string;
  readonly host?: string;
  readonly port?: number;
  readonly base?: string;
  readonly updateLock?: boolean;
  readonly crossOriginIsolated?: boolean;
}
interface BrowserResult {
  readonly provider: 'web';
  readonly host: 'browser';
  readonly target: 'web';
  readonly os: string;
}
export interface FrontendPreparation {
  readonly schema: 'urivf.prepare/v4';
  readonly target: 'web' | 'native';
  readonly app: string;
  readonly runner: string;
  readonly cohort: ProviderCohort;
}
export type WebPreparation = FrontendPreparation &
  BrowserResult & { readonly backend: BackendIdentity };
interface WebDevEvent {
  readonly event: 'urivf.dev.ready';
  readonly format: 'web' | 'pwa' | 'native';
  readonly provider: 'web';
  readonly host: 'browser' | 'tauri';
  readonly os: string;
  readonly target: 'web' | 'native';
  readonly app: string;
  readonly runner: string;
  readonly session: string;
  readonly url: string;
}
export function doctorWeb(options: Pick<WebRunnerOptions, 'app'>): BrowserResult & {
  schema: 'urivf.doctor/v4';
  app: string;
} & (
    | { ready: true; exitCode: 0; runner: string; cohort: ProviderCohort; backend: BackendIdentity }
    | { ready: false; exitCode: 1; error: string }
  );
export function prepareFrontend(
  app: string,
  target: 'web' | 'native',
  signal: AbortSignal,
): Promise<FrontendPreparation>;
export function prepareTypes(
  options: Pick<WebRunnerOptions, 'app'>,
  signal: AbortSignal,
): Promise<{ schema: 'urivf.types/v1'; app: string }>;
export function prepareWeb(
  options: Pick<WebRunnerOptions, 'app' | 'updateLock'>,
  signal: AbortSignal,
): Promise<WebPreparation>;
export function buildWebApplication(
  options: Pick<WebRunnerOptions, 'app' | 'mode'>,
  signal: AbortSignal,
): Promise<
  BrowserResult & {
    schema: 'urivf.frontend-build/v1';
    format: 'web' | 'pwa';
    directory: string;
    buildId: string;
    entry: string;
    fileCount: number;
    bytes: number;
  }
>;
export function openVite(
  options: WebRunnerOptions & {
    advertisedHost?: string;
    target?: 'web' | 'native';
    os?: string;
    https?: boolean;
    backend: { identity: BackendIdentity; files?: ReadonlyMap<string, Uint8Array> };
  },
  signal: AbortSignal,
): Promise<{
  server: ViteDevServer;
  event: WebDevEvent;
  healthUrl: string;
  frontend: {
    updateBackend(
      backend: { identity: BackendIdentity; files?: ReadonlyMap<string, Uint8Array> },
      notify?: boolean,
    ): void;
  };
}>;
export function devWeb(
  options: WebRunnerOptions & { https?: boolean },
  signal: AbortSignal,
): Promise<WebDevEvent & { exitCode: 0 }>;
export function runWeb(
  options: WebRunnerOptions,
  signal: AbortSignal,
): Promise<
  BrowserResult & {
    schema: 'urivf.run/v4';
    format: 'web' | 'pwa';
    url: string;
    directory: string;
    buildId: string;
    exitCode: 0;
  }
>;
export function webDirectory(app: string, mode?: WebRunnerOptions['mode']): string;
export function hostOs(): string;
