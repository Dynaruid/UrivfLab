// SPDX-License-Identifier: BSD-3-Clause
import type { CSSProperties } from 'react';
import { TexturePanel } from './texture-panel.tsx';
import type { HostPlacement } from './host-slot.ts';

const cssColor = (argb: number) => `#${(argb & 0xffffff).toString(16).padStart(6, '0')}`;

export function HostPanel({ placement }: { readonly placement: HostPlacement }) {
  const { visible, left, top, width, height } = placement;
  const style = {
    left,
    top,
    width,
    height,
    visibility: visible ? 'visible' : 'hidden',
    colorScheme: placement.dark ? 'dark' : 'light',
    '--surface': cssColor(placement.surface),
    '--container': cssColor(placement.container),
    '--text': cssColor(placement.onSurface),
    '--primary': cssColor(placement.primary),
    '--on-primary': cssColor(placement.onPrimary),
    '--outline': cssColor(placement.outline),
  } as CSSProperties;
  return (
    <section className="host-panel" style={style} inert={!visible}>
      <TexturePanel />
    </section>
  );
}
