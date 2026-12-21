// SPDX-License-Identifier: BSD-3-Clause
import type { WebBackendService } from '../render-backend.ts';

/**
 * The services a Vello view takes from CanvasKit: none. The display, pictures, images,
 * captures, path queries, text and fonts are all Vello's own. The backend no longer loads this
 * module, so a Vello view requests neither it nor CanvasKit, whether the build supplies
 * CanvasKit or not. The file goes with the profile packages.
 */
export const borrowed: readonly WebBackendService[] = Object.freeze([]);
