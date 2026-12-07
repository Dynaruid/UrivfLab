// SPDX-License-Identifier: BSD-3-Clause
import type { Offset } from '@urivf/core/ui/geometry';

export const wakeCapacity = 16;
const propagationSpeed = 105; // logical pixels per second
export const wakeLifetime = 1.6;

// A float radiates most strongly from its shoulders, with a bearing that depends on speed.
export class WavePacket {
  front: number;
  amplitude: number;
  inverseWidth: number;
  private constructor(
    public x: number,
    public y: number,
    readonly born: number,
    readonly strength: number,
    readonly radius: number,
    readonly dirX: number,
    readonly dirY: number,
    readonly bearing: number,
  ) {
    this.front = radius;
    this.amplitude = strength;
    this.inverseWidth = 1 / (11 + radius * 0.23);
  }

  readonly lifetime = wakeLifetime;

  propagate(time: number): void {
    const age = Math.max(0, time - this.born);
    this.front = this.radius + age * propagationSpeed;
    this.inverseWidth = 1 / (11 + this.radius * 0.23 + 5 * age);
    const tail = Math.max(0, Math.min(1, (this.lifetime - age) / 0.32));
    this.amplitude = this.strength * Math.exp(-1.12 * age) * tail * tail * (3 - 2 * tail);
  }

  slopeAt(x: number, y: number, result: { x: number; y: number }): void {
    const dx = x - this.x,
      dy = y - this.y;
    const r = Math.max(1, Math.hypot(dx, dy)),
      q = (r - this.front) * this.inverseWidth;
    if (Math.abs(q) > 3) return;
    const ux = dx / r,
      uy = dy / r,
      dot = ux * this.dirX + uy * this.dirY;
    const side = dot - this.bearing,
      env = this.amplitude * Math.exp(-q * q - side * side);
    const crest = Math.cos(3.2 * q);
    const radial = -this.inverseWidth * env * (2 * q * crest + 3.2 * Math.sin(3.2 * q));
    const angular = (-2 * side * env * crest) / r;
    result.x += radial * ux + angular * (this.dirX - dot * ux);
    result.y += radial * uy + angular * (this.dirY - dot * uy);
  }

  static fromMotion(
    p: Offset,
    dx: number,
    dy: number,
    speed: number,
    radius: number,
    born: number,
  ): WavePacket {
    const reach = radius * 0.76;
    const intensity = speed / (speed + 85);
    // At low speed the shoulders wrap around the bow. Faster displacement
    // sends most energy out to the flanks; successive fronts form a trailing V.
    const concentration = 1.4 + 1.8 * intensity;
    const bearing = concentration * Math.min(0.92, propagationSpeed / Math.max(speed, 1));
    return new WavePacket(
      p.x,
      p.y,
      born,
      radius * 0.14 * intensity,
      reach,
      dx * concentration,
      dy * concentration,
      bearing,
    );
  }
}

export function advancePackets(packets: WavePacket[], time: number): void {
  for (let i = packets.length - 1; i >= 0; i--) {
    const packet = packets[i]!;
    if (time - packet.born >= packet.lifetime) packets.splice(i, 1);
    else packet.propagate(time);
  }
}
