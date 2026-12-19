// SPDX-License-Identifier: BSD-3-Clause
import { CustomPainter } from '@urivf/core/framework/rendering/custom-paint';
import type { Canvas } from '@urivf/core/ui/canvas';
import type { Size } from '@urivf/core/ui/geometry';
import { Paint } from '@urivf/core/ui/paint';
import { Path } from '@urivf/core/ui/path';
import { Gradient, RuntimeShader } from '@urivf/core/ui/shader';
import sandSource from '../assets/shaders/sand.sksl?raw';
import floatSource from '../assets/shaders/float.sksl?raw';
import type { Beach } from './beach.ts';
import { floatCounterpart, sandCounterpart } from './sksl-counterparts.ts';

export class SandPainter extends CustomPainter {
  private readonly sand = new Paint({ shader: new RuntimeShader(sandSource, [], sandCounterpart) });
  override paint(canvas: Canvas, size: Size): void {
    canvas.drawRect({ x: 0, y: 0, ...size }, this.sand);
  }
  override shouldRepaint(): boolean {
    return false;
  }
}

export class GroovesPainter extends CustomPainter {
  private readonly revision: number;
  constructor(private readonly beach: Beach) {
    super();
    this.revision = beach.grooveRevision;
  }
  override paint(canvas: Canvas): void {
    // Batch disconnected segments at each erosion depth into the same stroke.
    const paths = new Map<number, Path>();
    for (const g of this.beach.grooves) {
      let path = paths.get(g.depth);
      if (!path) {
        path = new Path();
        paths.set(g.depth, path);
      }
      path.moveTo(g.x, g.y);
      path.lineTo(g.endX + 0.02, g.endY);
    }
    for (const [depth, path] of paths) {
      const stroke = (rgb: number, alpha: number, width: number) =>
        new Paint({
          color: rgb + Math.round(alpha * depth) * 0x1000000,
          style: 'stroke',
          strokeWidth: width,
          strokeCap: 'round',
          strokeJoin: 'round',
        });
      canvas.save();
      canvas.translate(1.1, 2.0);
      canvas.drawPath(path, stroke(0xffe8ae, 170, 10));
      canvas.restore();
      canvas.drawPath(path, stroke(0xa88358, 160, 9));
      canvas.drawPath(path, stroke(0x795a3c, 94, 5));
    }
  }
  override shouldRepaint(old: GroovesPainter): boolean {
    return this.revision !== old.revision;
  }
}

export class FloatShadowPainter extends CustomPainter {
  constructor(
    private readonly lampX: number,
    private readonly lampY: number,
    private readonly ringX: number,
    private readonly ringY: number,
    private readonly on: boolean,
  ) {
    super();
  }

  override paint(canvas: Canvas): void {
    const lamp = { x: this.lampX, y: this.lampY };
    const dx = this.ringX - lamp.x,
      dy = this.ringY - lamp.y;
    const throwLength = this.on ? 2400 / (3200 + dx * dx + dy * dy) : 0;
    for (const [x, y, radius] of [
      [this.ringX + 5 + dx * throwLength, this.ringY + 8 + dy * throwLength, 34],
      [lamp.x + 5, lamp.y + 8, 30],
    ]) {
      const center = { x, y };
      canvas.drawCircle(
        center,
        radius,
        new Paint({
          shader: Gradient.radial(
            center,
            radius,
            [0x67392c25, 0x50392c25, 0x00392c25],
            [0, 0.65, 1],
          ),
        }),
      );
    }
  }
  override shouldRepaint(old: FloatShadowPainter): boolean {
    return (
      this.lampX !== old.lampX ||
      this.lampY !== old.lampY ||
      this.ringX !== old.ringX ||
      this.ringY !== old.ringY ||
      this.on !== old.on
    );
  }
}

export class FloatPainter extends CustomPainter {
  constructor(
    private readonly lamp: boolean,
    private readonly angle: number,
    private readonly lit: boolean,
  ) {
    super();
  }
  override paint(canvas: Canvas, size: Size): void {
    canvas.drawRect(
      { x: 0, y: 0, ...size },
      new Paint({
        shader: new RuntimeShader(
          floatSource,
          [size.width / 2, +this.lamp, this.angle, +this.lit],
          floatCounterpart,
        ),
      }),
    );
  }
  override shouldRepaint(old: FloatPainter): boolean {
    return this.lamp !== old.lamp || this.angle !== old.angle || this.lit !== old.lit;
  }
}
