// SPDX-License-Identifier: BSD-3-Clause
import './style.css';
import { useMemo, useState } from 'react';
import { describeError } from '@urivf/core/foundation/errors';
import { MaterialApp, ThemeData } from '@urivf/material/widgets';
import { defineApp } from '@urivf/sdk/app';
import { ApplicationSurface } from '@urivf/sdk/frontend/dom/surface';
import type { FrontendProps } from '@urivf/vite/client';
import { BackdropOpacityScreen } from './backdrop-opacity.ts';

export function App({ options }: FrontendProps) {
  const [error, setError] = useState('');
  const definition = useMemo(
    () =>
      defineApp({
        id: 'urivf.backdrop-opacity',
        assets: options.manifest,
        defaultFont: 'roboto-regular',
        accessibilityEnabled: true,
        createRoot: () =>
          new MaterialApp({
            title: 'Backdrop opacity',
            theme: new ThemeData({ fontFamily: 'Roboto' }),
            debugShowCheckedModeBanner: false,
            home: new BackdropOpacityScreen(),
          }),
      }),
    [options.manifest],
  );
  if (error) return <p role="alert">{error}</p>;
  return (
    <ApplicationSurface
      definition={definition}
      options={options}
      style={{ width: '100%', height: '100%' }}
      onError={(cause) => setError(describeError(cause))}
    />
  );
}
