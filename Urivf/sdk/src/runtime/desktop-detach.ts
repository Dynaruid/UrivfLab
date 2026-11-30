// SPDX-License-Identifier: BSD-3-Clause
import type { DesktopWindows } from '../devices.ts';

export const desktopDetach = new WeakMap<DesktopWindows, () => Promise<void>>();
