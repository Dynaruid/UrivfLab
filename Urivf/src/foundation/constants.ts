// SPDX-License-Identifier: BSD-3-Clause
// Copyright 2014 The Flutter Authors. All rights reserved.
/** Source foundation/constants.dart numerical tolerance, not a display DPR. */
export const precisionErrorTolerance = 1e-10;
/** Explicit host configuration for source debug/profile/release diagnostic policies. */
export type BuildMode = 'debug' | 'profile' | 'release';
declare const __URIVF_BUILD_MODE__: BuildMode;
const compiledMode = typeof __URIVF_BUILD_MODE__ === 'undefined' ? undefined : __URIVF_BUILD_MODE__;
/** Immutable build flags for tree-shakable application and package code. */
export const kDebugMode = compiledMode === 'debug';
export const kProfileMode = compiledMode === 'profile';
export const kReleaseMode = !kDebugMode && !kProfileMode;

export class FoundationBuildMode {
  private static current: BuildMode = compiledMode ?? 'release';
  static get mode(): BuildMode {
    return this.current;
  }
  static set mode(mode: BuildMode) {
    if (mode !== 'debug' && mode !== 'profile' && mode !== 'release')
      throw new TypeError('Unknown foundation build mode');
    if (compiledMode !== 'release') this.current = mode;
  }
  static get debug(): boolean {
    return this.current === 'debug';
  }
  static get profile(): boolean {
    return this.current === 'profile';
  }
  static get release(): boolean {
    return this.current === 'release';
  }
}
