// SPDX-License-Identifier: BSD-3-Clause
import './style.css';
import { useState } from 'react';
import { describeError } from '@urivf/core/foundation/errors';
import { ValueNotifier } from '@urivf/core/foundation/notifier';
import { defineApp } from '@urivf/sdk/app';
import type { WebApplication } from '@urivf/sdk/frontend/dom/application';
import { ApplicationSurface } from '@urivf/sdk/frontend/dom/surface';
import type { FrontendProps } from '@urivf/vite/client';
import { CupertinoSample } from './app.ts';
import { watchApplication } from './scroll-lab.ts';

declare global {
  interface Window {
    /** A test reads the view's metrics and what its renderer counted through this. */
    urivfTestbedMetricsProbe?: (
      read: () => WebApplication['view']['currentMetrics'],
      rendering: () => WebApplication['rendering'],
    ) => void;
  }
}

const activeApplication = new ValueNotifier<WebApplication | undefined>(undefined);
const definition = defineApp({
  id: 'urivf.cupertino-app-2',
  accessibilityEnabled: true,
  createRoot: () => new CupertinoSample(activeApplication),
});

export function App({ options }: FrontendProps) {
  const [error, setError] = useState('');
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <ApplicationSurface
        definition={definition}
        options={options}
        style={{ flex: 1, minHeight: 0, width: '100%' }}
        onReady={(application) => {
          activeApplication.value = application;
          watchApplication(application);
          window.urivfTestbedMetricsProbe?.(
            () => application.view.currentMetrics,
            () => application.rendering,
          );
        }}
        onError={(failure) => {
          const message = describeError(failure);
          console.error(message, failure);
          setError(message);
        }}
      />
    </>
  );
}
