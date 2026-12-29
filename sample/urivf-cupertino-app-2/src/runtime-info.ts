// SPDX-License-Identifier: BSD-3-Clause
import type { ValueListenable } from '@urivf/core/foundation/notifier';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { Column, Text } from '@urivf/core/framework/widgets/basic';
import { FutureBuilder } from '@urivf/core/framework/widgets/async';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { ListenableBuilder } from '@urivf/core/framework/widgets/listenable-builder';
import { Color } from '@urivf/core/ui/color';
import {
  CupertinoColors,
  CupertinoIcons,
  CupertinoListTile,
  CupertinoMenuAnchor,
  CupertinoMenuItem,
  Icon,
} from '@urivf/cupertino/widgets';
import {
  canShareArrayBuffer,
  type WebApplication,
  type WebRenderMode,
} from '@urivf/sdk/frontend/dom/application';
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';
import { readHostInfo } from './host-info.ts';
import { color, section } from './layout.ts';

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

/**
 * Open the page again with another render profile or render mode. The page URL alone holds the
 * choice, so the app returns to its defaults when it is opened anew, also after a profile that
 * could not open its GPU surface.
 */
function reopen(change: (query: URLSearchParams) => void): void {
  const url = new URL(location.href);
  change(url.searchParams);
  location.assign(url);
}

/** Put a choice into the query, or take it out where it is what the app does without one. */
function choose(query: URLSearchParams, name: string, value: string, isDefault: boolean): void {
  if (isDefault) query.delete(name);
  else query.set(name, value);
}

/** One option of a pull-down menu. Its note says why it stands out or cannot be chosen. */
interface Option {
  readonly value: string;
  readonly note: string | null;
  /** Absent for an option that is refused. */
  readonly choose: (() => void) | null;
}

/** A row that shows the option in use and opens a pull-down menu of all of them. */
function dropdown(
  context: BuildContext,
  title: string,
  current: string,
  options: readonly Option[],
): Widget {
  return new CupertinoMenuAnchor({
    menuChildren: options.map(
      ({ value, note, choose }) =>
        new CupertinoMenuItem({
          leading: value === current ? new Icon(CupertinoIcons.check_mark) : null,
          subtitle: note === null ? null : new Text(note),
          // The option in use only closes the menu.
          onPressed: value === current ? () => {} : choose,
          child: new Text(value),
        }),
    ),
    builder: (_context, controller) =>
      new CupertinoListTile({
        title: new Text(title),
        additionalInfo: new Text(current),
        trailing: new Icon(CupertinoIcons.chevron_up_chevron_down, {
          size: 18,
          color: new Color(color(context, CupertinoColors.secondaryLabel)),
        }),
        onTap: () => (controller.isOpen ? controller.close() : controller.open()),
      }),
  });
}

const renderModes: readonly (readonly [WebRenderMode, string])[] = [
  ['auto', 'The default: main thread'],
  ['direct', 'Main thread'],
  ['worker-shared', 'A worker on shared memory, else the main thread'],
];
const isWorkerMode = (mode: string | null) => mode === 'worker-shared';

/**
 * The render profiles `urivf.renderProfiles` put into this build and the render modes, to
 * compare them.
 */
function renderChoices(
  context: BuildContext,
  rendering: WebApplication['rendering'] | undefined,
): Widget[] {
  if (!rendering) return [];
  // Only Ganesh runs the render worker, and the other renderers refuse a worker mode.
  const drawsInWorker = rendering.renderer === 'skia-ganesh';
  const profiles = rendering.suppliedProfiles.map((profile, index) => {
    const unavailable = profile.endsWith('-webgpu') && !('gpu' in navigator);
    return {
      value: profile,
      note: unavailable ? 'This web engine has no WebGPU' : index === 0 ? 'App default' : null,
      choose: unavailable
        ? null
        : () =>
            reopen((query) => {
              choose(query, 'profile', profile, index === 0);
              if (!profile.startsWith('ganesh-') && isWorkerMode(query.get('renderMode')))
                query.delete('renderMode');
            }),
    };
  });
  const modes = renderModes.map(([mode, description]) => {
    const refused = !drawsInWorker && isWorkerMode(mode);
    return {
      value: mode,
      note: refused ? 'Only Ganesh draws in a worker' : description,
      choose: refused
        ? null
        : () => reopen((query) => choose(query, 'renderMode', mode, mode === 'auto')),
    };
  });
  return [
    section(
      'RENDERER (RELOADS THE APP)',
      dropdown(context, 'Renderer', rendering.profile, profiles),
      dropdown(context, 'Render mode', rendering.requestedMode, modes),
    ),
  ];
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
        ...renderChoices(context, rendering),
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
