// SPDX-License-Identifier: BSD-3-Clause
import './style.css';
import { useEffect, useMemo, useState } from 'react';
import { describeError } from '@urivf/core/foundation/errors';
import { ValueNotifier } from '@urivf/core/foundation/notifier';
import type { ViewMetrics } from '@urivf/core/ui/types';
import { defineApp } from '@urivf/sdk/app';
import type { WebApplication } from '@urivf/sdk/frontend/dom/application';
import { windowAcrylicFor } from '@urivf/sdk/frontend/dom/environment';
import { ApplicationSurface } from '@urivf/sdk/frontend/dom/surface';
import type { FrontendProps } from '@urivf/vite/client';
import { Testbed } from './app.ts';
import { HostServicesScreen } from './host-services.ts';
import { HostPanel } from './host-panel.tsx';
import type { HostPlacement } from './host-slot.ts';
import { koreanWebFallbackFont } from './web-fallback-font.ts';
import {
  nativeEditorDemos,
  nativeEditorHost,
  platformViewFactories,
  PlatformViewsScreen,
} from './platform-views.ts';
import { MaterialApp } from '@urivf/material/widgets';
import { webViewFactory, webViewType } from './webview-platform.ts';

declare global {
  interface Window {
    urivfTestbedMetricsProbe?: (
      read: () => ViewMetrics,
      rendering: () => WebApplication['rendering'],
    ) => void;
    urivfTestbedFrameProbe?: (
      drain: WebApplication['drainFrameDiagnostics'],
      startup: WebApplication['startupDiagnostics'],
    ) => void;
    urivfTestbedCheckpointProbe?: (id: string) => string;
  }
}

function reportMetrics(application: WebApplication) {
  window.urivfTestbedMetricsProbe?.(
    () => application.view.currentMetrics,
    () => application.rendering,
  );
  window.urivfTestbedFrameProbe?.(
    application.drainFrameDiagnostics,
    application.startupDiagnostics,
  );
}

export function App({ options }: FrontendProps) {
  const [placement, setPlacement] = useState<HostPlacement | null>(null);
  const [error, setError] = useState('');
  const [acrylic] = useState(() => windowAcrylicFor());
  const [transparent, setTransparent] = useState(acrylic?.enabled ?? false);
  const host = options.backend?.host;
  const webTarget = host?.target === 'web';
  const managedWindow =
    host?.target === 'native' && new URL(location.href).searchParams.has('urivfWindow');
  const nativeHost = host?.target === 'native' ? nativeEditorHost(host.os) : undefined;
  const nativeEditor =
    nativeHost && new URL(location.href).searchParams.has(nativeEditorDemos[nativeHost].query)
      ? nativeHost
      : undefined;
  // The framework clears and redraws the gallery on every frame.
  const surfaceOptions = useMemo(
    () => ({
      ...options,
      ...(window.urivfTestbedFrameProbe ? { frameDiagnostics: true } : {}),
      ...(webTarget ? { fallbackFont: koreanWebFallbackFont } : {}),
      enableDialogWindows: webTarget && new URL(location.href).searchParams.has('dialogWindows'),
      preserveDrawingBuffer: false,
      platformViews: { ...platformViewFactories, [webViewType]: webViewFactory },
      ...(nativeEditor === 'windows'
        ? { windowsPlatformViews: [nativeEditorDemos.windows.type, 'urivf.win32.button'] as const }
        : nativeHost === 'windows' && !managedWindow
          ? {
              windowsPlatformViews: [
                'urivf.win32.webview',
                'urivf.win32.edit',
                'urivf.win32.button',
              ] as const,
            }
          : {}),
      ...(!managedWindow && nativeHost === 'android' ? { androidPlatformViews: true } : {}),
      ...(!managedWindow && nativeHost === 'linux' ? { linuxPlatformViews: true } : {}),
      ...(!managedWindow && (nativeHost === 'iOS' || nativeHost === 'macOS')
        ? { applePlatformViews: true }
        : {}),
    }),
    [options, webTarget, nativeEditor, nativeHost, managedWindow],
  );
  useEffect(() => {
    document.documentElement.toggleAttribute('data-window-acrylic', transparent);
    return () => document.documentElement.removeAttribute('data-window-acrylic');
  }, [transparent]);
  const activeApplication = useMemo(
    () => new ValueNotifier<WebApplication | undefined>(undefined),
    [surfaceOptions],
  );
  const definition = useMemo(
    () =>
      defineApp({
        id: 'urivf.testbed-3',
        // Images are resolved on demand by the gallery's image providers.
        assets: options.manifest.filter(({ kind }) => kind === 'font'),
        restoration: {
          id: window.urivfTestbedCheckpointProbe?.('testbed-3') ?? 'testbed-3',
          scope: host?.target === 'native' ? 'window' : 'application',
        },
        defaultFont: 'roboto-regular',
        accessibilityEnabled: true,
        // Geometry-only updates can share a snapshot while the window moves.
        semanticsUpdateInterval: 100,
        ...(acrylic ? { background: 0 } : {}),
        createRoot: () =>
          nativeEditor
            ? new MaterialApp({
                title: 'Urivf Testbed 3',
                debugShowCheckedModeBanner: false,
                restorationScopeId: 'testbed',
                home: new PlatformViewsScreen(nativeEditor),
              })
            : managedWindow
              ? new MaterialApp({
                  title: 'Urivf Testbed 3',
                  debugShowCheckedModeBanner: false,
                  restorationScopeId: 'testbed',
                  home: new HostServicesScreen(),
                })
              : new Testbed(
                  setPlacement,
                  acrylic,
                  setTransparent,
                  nativeHost,
                  webTarget,
                  activeApplication,
                ),
      }),
    [
      acrylic,
      host?.target,
      managedWindow,
      nativeEditor,
      nativeHost,
      webTarget,
      activeApplication,
      options.manifest,
    ],
  );

  return (
    <main className="testbed-surface">
      {error && <p role="alert">{error}</p>}
      <ApplicationSurface
        definition={definition}
        options={surfaceOptions}
        style={{ flex: 1, width: '100%', height: '100%' }}
        onReady={(application) => {
          activeApplication.value = application;
          reportMetrics(application);
        }}
        onError={(error) => {
          const message = describeError(error);
          console.error(message, error);
          setError(message);
        }}
      />
      {placement && <HostPanel placement={placement} />}
    </main>
  );
}
