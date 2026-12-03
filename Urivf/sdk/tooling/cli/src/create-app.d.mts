export interface CreateAppOptions {
  readonly name?: string;
  readonly designs?: readonly ('material' | 'cupertino')[];
  readonly packages?: string;
  readonly platforms?: readonly ('web' | 'windows' | 'linux' | 'macos' | 'ios' | 'android')[];
  readonly target?: 'web' | 'windows' | 'linux' | 'macos' | 'ios' | 'android' | 'both';
  readonly staticWeb?: boolean;
  readonly noBackend?: boolean;
}
export function createApp(destination: string, options?: CreateAppOptions): string;
