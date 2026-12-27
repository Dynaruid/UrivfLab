// SPDX-License-Identifier: BSD-3-Clause
import type { ValueListenable } from '@urivf/core/foundation/notifier';
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { FutureBuilder } from '@urivf/core/framework/widgets/async';
import { Align, Column, ConstrainedBox, Padding, Text } from '@urivf/core/framework/widgets/basic';
import { ListenableBuilder } from '@urivf/core/framework/widgets/listenable-builder';
import { ListView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Divider, ListTile, Theme } from '@urivf/material/widgets';
import { canShareArrayBuffer, type WebApplication } from '@urivf/sdk/frontend/dom/application';
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';
import { readHostInfo } from './host-info.ts';

export type SettingsApplication = ValueListenable<Pick<WebApplication, 'rendering'> | undefined>;

export function settingsScreen(application: SettingsApplication) {
  const sharedMemoryAvailable = canShareArrayBuffer(window);
  const { target, backend } = getFrontendHost();
  const native = target === 'native';
  return new ListenableBuilder(application, (context) => {
    // A worker can fall back to direct rendering while this tab is open.
    context.services.readMetrics('rendererGeneration');
    const rendering = application.value?.rendering;
    const heading = (label: string) =>
      new Padding(
        EdgeInsets.fromLTRB(16, 16, 16, 4),
        new Semantics({
          header: true,
          child: new Text(label, { style: Theme.of(context).textTheme.titleMedium ?? undefined }),
        }),
      );
    const status = (label: string, value: string) =>
      new ListTile({ title: new Text(label), subtitle: new Text(value) });
    const enabled = (value: boolean) => (value ? 'Enabled' : 'Disabled');
    const workerStatus =
      rendering?.path === 'direct'
        ? 'No active worker'
        : rendering?.workerIsolated === undefined
          ? 'Pending'
          : enabled(rendering.workerIsolated);

    return new ListView({
      padding: EdgeInsets.all(12),
      children: [
        new Align(
          new ConstrainedBox(
            new Column(
              [
                heading(native ? 'Native runtime' : 'Web runtime'),
                status('Host', native ? 'Tauri' : 'Browser'),
                new FutureBuilder({
                  future: readHostInfo(),
                  builder: (_context, { data }) =>
                    new Column(
                      [
                        status('Operating system', data?.operatingSystem ?? 'Pending'),
                        status('Web engine', data?.webEngine ?? 'Pending'),
                        status('Architecture', data?.architecture ?? 'Pending'),
                      ],
                      { mainSize: 'min', crossAlign: 'stretch' },
                    ),
                }),
                status(
                  'Urivf backend',
                  backend ? backend.kind + ' ' + backend.backendVersion : 'Unavailable',
                ),
                new Divider(),
                heading('Isolation'),
                status('Cross-origin isolation', enabled(window.crossOriginIsolated === true)),
                status('Secure context', enabled(window.isSecureContext)),
                status(
                  'SharedArrayBuffer',
                  rendering?.path === 'worker-shared' || sharedMemoryAvailable
                    ? 'Available'
                    : 'Unavailable',
                ),
                new Divider(),
                heading('Rendering'),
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
              ],
              { mainSize: 'min', crossAlign: 'stretch' },
            ),
            new BoxConstraints(0, 560),
          ),
          { alignment: Alignment.topLeft },
        ),
      ],
    });
  });
}
