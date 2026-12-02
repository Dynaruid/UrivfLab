// SPDX-License-Identifier: BSD-3-Clause
import type { ValueListenable } from '@urivf/core/foundation/notifier';
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import { Align, Column, ConstrainedBox, Padding, Text } from '@urivf/core/framework/widgets/basic';
import { ListenableBuilder } from '@urivf/core/framework/widgets/listenable-builder';
import { ListView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Divider, ListTile, Theme } from '@urivf/material/widgets';
import { canShareArrayBuffer, type WebApplication } from '@urivf/sdk/frontend/dom/application';

export type SettingsApplication = ValueListenable<Pick<WebApplication, 'rendering'> | undefined>;

export function settingsScreen(application: SettingsApplication) {
  const sharedMemoryAvailable = canShareArrayBuffer(window);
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
                status('CanvasKit memory (app)', rendering?.wasmMemory ?? 'Pending'),
                status('Requested mode', rendering?.requested ?? 'Pending'),
                status('Active renderer', rendering?.path ?? 'Pending'),
                status('Worker isolation', workerStatus),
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
