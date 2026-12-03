import type { FrontendPreparation } from './web-runner.mjs';
export function configureRunner(options: {
  app: string;
  target?: 'web' | 'windows' | 'linux' | 'macos' | 'ios' | 'android';
}): Promise<FrontendPreparation>;
