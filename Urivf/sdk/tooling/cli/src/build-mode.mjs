// SPDX-License-Identifier: BSD-3-Clause
import path from 'node:path';

export const buildModes = ['debug', 'release'];

export function buildOutput(app, platform, architecture, mode, apkOnly = false) {
  if (platform === 'web') return path.join(app, '.urivf', mode === 'debug' ? 'web-debug' : 'web');
  const suffix = apkOnly ? '-' + (mode ?? 'debug') : mode === 'debug' ? '-debug' : '';
  return path.join(app, '.urivf', 'tauri', platform + '-' + architecture + suffix);
}
