// SPDX-License-Identifier: BSD-3-Clause
import { CircleBorder } from '@urivf/core/framework/painting/circle-border';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import { Positioned, SizedBox } from '@urivf/core/framework/widgets/basic';
import { CustomPaint } from '@urivf/core/framework/widgets/custom-paint';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { IgnorePointer } from '@urivf/core/framework/widgets/pointer-blocking';
import type { Canvas } from '@urivf/core/ui/canvas';
import type { Offset, Size } from '@urivf/core/ui/geometry';
import { Paint } from '@urivf/core/ui/paint';
import { RuntimeShader } from '@urivf/core/ui/shader';
import { TextButton } from '@urivf/material/widgets';
import source from '../assets/shaders/seabed.sksl?raw';
import type { Beach } from './beach.ts';
import { seabedCounterpart } from './sksl-counterparts.ts';

type SeabedItem = 'oyster' | 'valve';
const buttonStyle = TextButton.styleFrom({ padding: EdgeInsets.zero, shape: new CircleBorder() });
const diameterOf = { oyster: 78, valve: 60 };

class SeabedPainter extends CustomPainter {
  constructor(
    private readonly item: SeabedItem,
    private readonly open: boolean,
  ) {
    super();
  }
  override paint(canvas: Canvas, size: Size): void {
    canvas.drawRect(
      { x: 0, y: 0, ...size },
      new Paint({
        shader: new RuntimeShader(
          source,
          [size.width, +(this.item === 'valve'), +this.open],
          seabedCounterpart,
        ),
      }),
    );
  }
  override shouldRepaint(old: SeabedPainter): boolean {
    return this.item !== old.item || this.open !== old.open;
  }
}

export function seabedControl(item: SeabedItem, open: boolean, activate: () => void): Widget {
  const diameter = diameterOf[item];
  const label =
    item === 'oyster'
      ? open
        ? 'Close oyster'
        : 'Open oyster'
      : open
        ? 'Close bubble valve'
        : 'Open bubble valve';
  return new SizedBox(
    diameter,
    diameter,
    new TextButton({
      id: 'seabed-' + item,
      style: buttonStyle,
      tooltip: label,
      semanticsLabel: label,
      onPressed: activate,
      child: new SizedBox(
        diameter,
        diameter,
        new CustomPaint(undefined, { painter: new SeabedPainter(item, open) }),
      ),
    }),
  );
}

export function seabedPosition(item: SeabedItem, size: Size): Offset {
  return item === 'oyster'
    ? { x: size.width * 0.64, y: size.height * 0.7 }
    : { x: Math.min(size.width - 30, size.width * 0.86), y: size.height * 0.61 };
}

export function placeSeabedControl(item: SeabedItem, size: Size, control: Widget): Widget {
  const p = seabedPosition(item, size),
    radius = diameterOf[item] / 2;
  return new Positioned(control, { left: p.x - radius, top: p.y - radius });
}

class BubblePainter extends CustomPainter {
  private readonly time: number;
  private readonly waterline: number;
  constructor(
    private readonly outlet: Offset,
    private readonly beach: Beach,
  ) {
    super();
    this.time = beach.time;
    this.waterline = beach.shoreOffset;
  }
  override paint(canvas: Canvas): void {
    // The current carries ascending bubbles away from the outlet, spreading the plume.
    for (let i = 0; i < 8; i++) {
      const phase = (this.time * 0.56 + i * 0.375 + i * i * 0.017) % 1;
      const sway = Math.sin(i * 2.4 + phase * 7.0);
      const p = {
        x: 43 - phase * (17 + 8 * sway) + 4 * Math.sin(i * 13) * phase,
        y: 68 - phase * (50 + 6 * Math.cos(i * 1.72)),
      };
      if (!this.beach.wet(this.outlet.x + p.x - 43, this.outlet.y + p.y - 68)) continue;
      const radius = 1.1 + phase * (2.0 + (i % 3) * 0.4);
      const fade = Math.min(1, phase * 9, (1 - phase) * 7);
      const tint = (alpha: number, rgb: number) => Math.round(alpha * fade) * 0x1000000 + rgb;
      canvas.drawCircle(
        p,
        radius,
        new Paint({ color: tint(175, 0xcbf4ef), style: 'stroke', strokeWidth: 0.85 }),
      );
      canvas.drawCircle(
        { x: p.x - radius * 0.38, y: p.y - radius * 0.44 },
        radius * 0.32,
        new Paint({ color: tint(235, 0xffffff) }),
      );
    }
  }
  override shouldRepaint(old: BubblePainter): boolean {
    return (
      this.time !== old.time ||
      this.waterline !== old.waterline ||
      this.outlet.x !== old.outlet.x ||
      this.outlet.y !== old.outlet.y
    );
  }
}

export function bubblePlume(p: Offset, beach: Beach): Widget {
  return new Positioned(
    new IgnorePointer(new CustomPaint(undefined, { painter: new BubblePainter(p, beach) })),
    { left: p.x - 43, top: p.y - 68, width: 60, height: 76 },
  );
}
