// SPDX-License-Identifier: BSD-3-Clause
import './style.css';
import { useState } from 'react';
import { describeError } from '@urivf/core/foundation/errors';
import { defineApp } from '@urivf/sdk/app';
import { ApplicationSurface } from '@urivf/sdk/frontend/dom/surface';
import type { FrontendProps } from '@urivf/vite/client';
import { CupertinoSample } from './app.ts';

const definition = defineApp({
  id: 'urivf.cupertino-app-2',
  accessibilityEnabled: true,
  createRoot: () => new CupertinoSample(),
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
        onError={(failure) => {
          const message = describeError(failure);
          console.error(message, failure);
          setError(message);
        }}
      />
    </>
  );
}
