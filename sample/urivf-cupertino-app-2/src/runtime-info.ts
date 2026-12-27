// SPDX-License-Identifier: BSD-3-Clause
import type { ValueListenable } from '@urivf/core/foundation/notifier';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { Column, Text } from '@urivf/core/framework/widgets/basic';
import { FutureBuilder } from '@urivf/core/framework/widgets/async';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { ListenableBuilder } from '@urivf/core/framework/widgets/listenable-builder';
import { CupertinoListTile } from '@urivf/cupertino/widgets';
import { canShareArrayBuffer, type WebApplication } from '@urivf/sdk/frontend/dom/application';
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';
import { readHostInfo } from './host-info.ts';
import { section } from './layout.ts';

export type RuntimeApplication = ValueListenable<Pick<WebApplication, 'rendering'> | undefined>;

const enabled = (value: boolean) => (value ? 'Enabled' : 'Disabled');

// Values go under the label and may wrap: some are too long to sit beside it on a phone.
const status = (label: string, value: string) =>
  new CupertinoListTile({
    padding: EdgeInsets.directional({ start: 20, top: 8, end: 14, bottom: 8 }),
    title: new Text(label),
    subtitle: new Text(value, { maxLines: 3 }),
  });

function hostSection(): Widget {
  const { target, backend } = getFrontendHost();
  const native = target === 'native';
  return new FutureBuilder({
    future: readHostInfo(),
    builder: (_context, { data }) =>
      section(
        native ? 'NATIVE RUNTIME' : 'WEB RUNTIME',
        status('Host', native ? 'Tauri' : 'Browser'),
        status('Operating system', data?.operatingSystem ?? 'Pending'),
        status('Web engine', data?.webEngine ?? 'Pending'),
        status('Architecture', data?.architecture ?? 'Pending'),
        status(
          'Urivf backend',
          backend ? backend.kind + ' ' + backend.backendVersion : 'Unavailable',
        ),
      ),
  });
}

/** Settings sections that describe the environment the app is running in. */
export function runtimeInfo(application: RuntimeApplication): Widget {
  const sharedMemoryAvailable = canShareArrayBuffer(window);
  return new ListenableBuilder(application, (context) => {
    // A worker can fall back to direct rendering while this tab is open.
    context.services.readMetrics('rendererGeneration');
    const rendering = application.value?.rendering;
    const workerStatus =
      rendering?.path === 'direct'
        ? 'No active worker'
        : rendering?.workerIsolated === undefined
          ? 'Pending'
          : enabled(rendering.workerIsolated);
    return new Column(
      [
        hostSection(),
        section(
          'ISOLATION',
          status('Cross-origin isolation', enabled(window.crossOriginIsolated === true)),
          status('Secure context', enabled(window.isSecureContext)),
          status(
            'SharedArrayBuffer',
            rendering?.path === 'worker-shared' || sharedMemoryAvailable
              ? 'Available'
              : 'Unavailable',
          ),
        ),
        section(
          'RENDERING',
          status(
            'Requested renderer',
            rendering ? (rendering.requestedProfile ?? 'App default') : 'Pending',
          ),
          status('Active renderer', rendering?.profile ?? 'Pending'),
          ...(rendering?.gpu ? [status('GPU', rendering.gpu)] : []),
          status('Requested mode', rendering?.requested ?? 'Pending'),
          status('Active mode', rendering?.path ?? 'Pending'),
          status('Worker isolation', workerStatus),
          status('CanvasKit memory (app)', rendering?.wasmMemory ?? 'Pending'),
        ),
      ],
      { crossAlign: 'stretch' },
    );
  });
}
