// SPDX-License-Identifier: BSD-3-Clause
import type { Offset, Size } from '@urivf/core/ui/geometry';
import { Swell } from './swell.ts';
import { PointerWater } from './pointer-water.ts';
import type { GLEffects } from './gl-quality.ts';
import { advancePackets, wakeCapacity, wakeLifetime, WavePacket } from './wave-packets.ts';

const grooveLimit = 480;
const wakeFadeTime = 0.075;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

// WebGL's unpackUnorm2x16 reads the low component first.
function packPair(low: number, high: number): number {
  return Math.round(65535 * clamp(low, 0, 1)) + 65536 * Math.round(65535 * clamp(high, 0, 1));
}

// Keep the material boundary in the same logical coordinates as the water shader.
function shoreline(x: number, y: number, size: Size, time: number, offset: number): number {
  const dx = x - size.width / 2,
    dy = y - size.height / 2;
  const along = 0.8 * dx - 0.6 * dy;
  return (
    0.6 * dx +
    0.8 * dy +
    offset +
    11 * Math.sin(along * 0.013 - time * 0.38) +
    7 * Math.sin(along * 0.038 - time) +
    3.5 * Math.sin(along * 0.087 + 0.72 * time)
  );
}

export interface Groove {
  x: number;
  y: number;
  endX: number;
  endY: number;
  depth: number;
}
interface Brush {
  last: Offset;
  timestamp: number;
  vx: number;
  vy: number;
  readonly wake: FloatBody;
  released: boolean;
}

export class FloatBody {
  vx = 0;
  vy = 0;
  target: Offset | null = null;
  dragTimestamp: number | null = null;
  lastWake = -wakeLifetime;
  wakeTravel = 0;
  constructor(
    public x: number,
    public y: number,
    readonly radius: number,
  ) {}
}

export class Beach {
  time = 0;
  lampOn = true;
  private level = 0.5;
  get waterLevel(): number {
    return this.level;
  }
  set waterLevel(value: number) {
    if (this.level === value) return;
    this.level = value;
    if (this.waterOn && this.pointerWater.active) this.refreshPointerDepth(true);
    if (!this.waterOn) {
      for (const [id, brush] of this.brushes) {
        if (brush.released) this.brushes.delete(id);
        else {
          this.stopSwipe(brush.wake, brush.last);
          brush.wake.wakeTravel = 0;
        }
      }
    }
  }
  get waterOn(): boolean {
    return this.waterLevel > 0;
  }
  get shoreOffset(): number {
    // The extra runout carries the tide and its wet-sand fringe beyond both corners.
    const reach = this.size.width * 0.3 + this.size.height * 0.4 + 175;
    const tide =
      Math.min(38, 0.1 * Math.min(this.size.width, this.size.height)) * Math.sin(this.time * 0.52);
    // The thin swash runs farther up the sand on the incoming tide.
    const runup = 11 + 7 * Math.cos(this.time * 0.52);
    return (2 * this.waterLevel - 1) * reach + tide + runup;
  }
  readonly ring = new FloatBody(0, 0, 31);
  readonly lamp = new FloatBody(0, 0, 27);
  readonly swell = new Swell();
  readonly floats = [this.ring, this.lamp];
  readonly pointerWater = new PointerWater();
  readonly wakes: WavePacket[] = [];
  readonly grooves: Groove[] = [];
  grooveRevision = 0;
  private readonly brushes = new Map<number, Brush>();
  private readonly visibleWakes = new Map<WavePacket, number>();
  private wakeRenderTime = 0;
  private wakeRenderLimit = -1;
  private lastRenderedWake: WavePacket | undefined;
  private lastPreviewTime = -Infinity;
  private erosionTime = 0;

  constructor(
    public size: Size,
    floatPlacement: Size = size,
  ) {
    this.pointerWater.resize(size);
    this.ring.x = floatPlacement.width * 0.37;
    this.ring.y = floatPlacement.height * 0.68;
    this.lamp.x = floatPlacement.width * 0.76;
    this.lamp.y = floatPlacement.height * 0.48;
    this.floats.forEach((body) => this.confine(body));
  }

  resize(size: Size): void {
    if (size.width === this.size.width && size.height === this.size.height) return;
    const sx = size.width / Math.max(1, this.size.width),
      sy = size.height / Math.max(1, this.size.height);
    this.size = size;
    this.pointerWater.resize(size);
    for (const body of this.floats) {
      body.x *= sx;
      body.y *= sy;
      body.target = null;
      body.wakeTravel = 0;
      this.confine(body);
    }
    for (const ripple of this.wakes) {
      ripple.x *= sx;
      ripple.y *= sy;
    }
    for (const mark of this.grooves) {
      mark.x *= sx;
      mark.y *= sy;
      mark.endX *= sx;
      mark.endY *= sy;
    }
    this.grooveRevision++;
    this.brushes.clear();
    this.visibleWakes.clear();
    this.wakeRenderLimit = -1;
  }

  wet(x: number, y: number): boolean {
    return this.waterOn && shoreline(x, y, this.size, this.time, this.shoreOffset) > 1.5;
  }

  resetSand(): void {
    this.grooves.length = 0;
    this.grooveRevision++;
    // A sand drag held by another finger must not redraw the cleared stroke on release.
    for (const [id, brush] of this.brushes) {
      if (!this.wet(brush.last.x, brush.last.y)) this.brushes.delete(id);
    }
  }

  disturbSeabed(p: Offset): void {
    if (this.wet(p.x, p.y)) this.ripple(p.x, p.y, 0.72);
  }

  private ripple(x: number, y: number, strength: number): void {
    const p = { x, y };
    this.pointerWater.disturb(p, this.swell.crestTangent(x, y), 14, 22 * strength);
  }

  private refreshPointerDepth(force = false): void {
    if (!this.pointerWater.active && !force) return;
    const time = this.time,
      size = this.size,
      offset = this.shoreOffset;
    this.pointerWater.updateDepth(time, (x, y) => shoreline(x, y, size, time, offset), force);
  }

  private groove(a: Offset, b: Offset): void {
    if (this.grooves.length === grooveLimit) this.grooves.shift();
    this.grooves.push({ x: a.x, y: a.y, endX: b.x, endY: b.y, depth: 1 });
    this.grooveRevision++;
  }

  beginStroke(id: number, p: Offset, timestamp: number, playing = true): void {
    const wet = this.wet(p.x, p.y);
    this.brushes.set(id, {
      last: p,
      timestamp,
      vx: 0,
      vy: 0,
      wake: new FloatBody(p.x, p.y, this.ring.radius),
      released: false,
    });
    if (wet) {
      this.refreshPointerDepth(!this.pointerWater.active);
      this.pointerWater.press(p, this.swell.crestTangent(p.x, p.y), 13, 0.16);
      if (!playing) this.previewPointerWater(timestamp, 1 / 60);
    } else this.groove(p, p);
  }

  // With the sea paused, scrub only the contact waves while a gesture advances.
  // A shared timestamp keeps two simultaneous touches on one simulation clock.
  private previewPointerWater(timestamp: number, maxDt: number): void {
    const dt = clamp((timestamp - this.lastPreviewTime) / 1000, 0, maxDt);
    this.lastPreviewTime = Math.max(timestamp, this.lastPreviewTime);
    const steps = Math.ceil(dt * 90);
    for (let i = 0; i < steps; i++) this.pointerWater.step(dt / steps);
  }

  moveStroke(id: number, point: Offset, timestamp: number, playing = true): void {
    const brush = this.brushes.get(id);
    if (!brush || brush.released) return;
    const end = { x: clamp(point.x, 0, this.size.width), y: clamp(point.y, 0, this.size.height) };
    const dx = end.x - brush.last.x,
      dy = end.y - brush.last.y;
    const length = Math.hypot(dx, dy);
    if (length < 2) return;
    const dt = clamp((timestamp - brush.timestamp) / 1000, 1 / 240, 0.25);
    const blend = 1 - Math.exp(-dt / 0.032);
    brush.vx += (dx / dt - brush.vx) * blend;
    brush.vy += (dy / dt - brush.vy) * blend;
    brush.timestamp = timestamp;
    const speed = Math.hypot(brush.vx, brush.vy);
    const direction =
      speed < 1 ? { x: dx / length, y: dy / length } : { x: brush.vx / speed, y: brush.vy / speed };
    const energy = speed / (speed + 180);
    const contactRadius = 13 + 4 * energy;
    const steps = Math.ceil(length / (0.5 * contactRadius));
    const segment = length / steps;
    // Pressure head approaches 16 px at high speed. Integrate it over the
    // time spent on this segment using distance = speed * duration.
    const pressureTime = (16 * segment) / (1000 + speed);
    let stirred = false;
    let prev = brush.last;
    for (let i = 1; i <= steps; i++) {
      const p = { x: brush.last.x + (dx * i) / steps, y: brush.last.y + (dy * i) / steps };
      const centre = { x: (prev.x + p.x) / 2, y: (prev.y + p.y) / 2 };
      if (this.wet(centre.x, centre.y)) {
        if (!stirred) this.refreshPointerDepth(!this.pointerWater.active);
        stirred = true;
        this.pointerWater.press(centre, direction, contactRadius, pressureTime);
      } else this.groove(prev, p);
      prev = p;
    }
    const wake = brush.wake;
    if (playing && this.waterOn) {
      wake.target = end;
    } else {
      const oldX = wake.x,
        oldY = wake.y;
      this.stopSwipe(wake, end);
      if (this.waterOn) this.leaveWake(wake, oldX, oldY, dt);
      if (stirred) this.previewPointerWater(timestamp, Math.min(dt, 0.08));
    }
    brush.last = end;
  }

  endStroke(id: number, finishWake = true): void {
    const brush = this.brushes.get(id);
    if (finishWake && this.waterOn && brush?.wake.target) brush.released = true;
    else this.brushes.delete(id);
  }

  splashRing(): void {
    const { x, y } = this.ring;
    if (this.wet(x, y)) this.ripple(x, y, 1.65);
    else this.groove({ x: x - 9, y: y + 8 }, { x: x + 9, y: y + 8 });
  }

  grab(body: FloatBody, timestamp: number | null = null): void {
    body.target = { x: body.x, y: body.y };
    body.dragTimestamp = timestamp;
    body.vx = body.vy = 0;
  }

  drag(body: FloatBody, delta: Offset, playing: boolean, timestamp: number | null = null): void {
    if (!body.target) return;
    body.target = {
      x: clamp(body.target.x + delta.x, 0, this.size.width),
      y: clamp(body.target.y + delta.y, 0, this.size.height),
    };
    if (!playing) {
      const oldX = body.x,
        oldY = body.y;
      const dt =
        timestamp !== null && body.dragTimestamp !== null
          ? clamp((timestamp - body.dragTimestamp) / 1000, 1 / 240, 0.25)
          : 1 / 60;
      body.x = body.target.x;
      body.y = body.target.y;
      this.confine(body);
      this.collide();
      this.leaveWake(body, oldX, oldY, dt);
    }
    body.dragTimestamp = timestamp;
  }

  release(body: FloatBody, velocity?: Offset): void {
    if (!body.target) return;
    body.target = null;
    // Some drag recognizers report zero for a release below their fling threshold.
    // Carry the spring's velocity in that case. A held, settled spring is already at rest.
    if (!velocity) {
      body.vx = body.vy = 0;
      return;
    }
    const measured = velocity.x !== 0 || velocity.y !== 0;
    const vx = measured ? velocity.x : body.vx;
    const vy = measured ? velocity.y : body.vy;
    const limit = Math.min(1, 740 / Math.max(1, Math.hypot(vx, vy)));
    body.vx = vx * limit;
    body.vy = vy * limit;
  }

  get moving(): boolean {
    return this.floats.some((body) => body.target !== null || Math.hypot(body.vx, body.vy) > 0.5);
  }

  private confine(body: FloatBody): void {
    const rx = Math.min(body.radius, this.size.width / 2),
      ry = Math.min(body.radius, this.size.height / 2);
    const x = clamp(body.x, rx, this.size.width - rx),
      y = clamp(body.y, ry, this.size.height - ry);
    if (body.x !== x) body.vx *= -0.48;
    if (body.y !== y) body.vy *= -0.48;
    body.x = x;
    body.y = y;
  }

  private collide(): void {
    const a = this.ring,
      b = this.lamp;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const distance = Math.hypot(dx, dy),
      overlap = a.radius + b.radius - distance;
    if (overlap <= 0) return;
    const nx = distance ? dx / distance : 1,
      ny = distance ? dy / distance : 0;
    const share = a.target && !b.target ? 0 : b.target && !a.target ? 1 : 0.5;
    const impulse = Math.min(0, (b.vx - a.vx) * nx + (b.vy - a.vy) * ny) * 1.46;
    a.x -= nx * overlap * share;
    a.y -= ny * overlap * share;
    b.x += nx * overlap * (1 - share);
    b.y += ny * overlap * (1 - share);
    a.vx += nx * impulse * share;
    a.vy += ny * impulse * share;
    b.vx -= nx * impulse * (1 - share);
    b.vy -= ny * impulse * (1 - share);
    this.confine(a);
    this.confine(b);
  }

  private leaveWake(body: FloatBody, oldX: number, oldY: number, dt: number): void {
    const dx = body.x - oldX,
      dy = body.y - oldY,
      distance = Math.hypot(dx, dy);
    if (distance === 0) return;
    const speed = distance / dt;
    const spacing = body.radius * 0.85;
    const steps = Math.ceil(distance / spacing);
    const segment = distance / steps;
    for (let i = 1; i <= steps; i++) {
      const x = oldX + (dx * i) / steps,
        y = oldY + (dy * i) / steps;
      if (!this.wet(x, y)) {
        body.wakeTravel = 0;
        continue;
      }
      body.wakeTravel += segment;
      // Sample slow motion by elapsed time and fast motion by distance.
      if (
        body.wakeTravel < body.radius * 0.22 ||
        (this.time - body.lastWake < (2 * wakeLifetime) / wakeCapacity && body.wakeTravel < spacing)
      )
        continue;
      if (this.wakes.length === wakeCapacity) this.wakes.shift();
      this.wakes.push(
        WavePacket.fromMotion(
          { x, y },
          dx / distance,
          dy / distance,
          speed,
          body.radius,
          this.time,
        ),
      );
      body.wakeTravel = 0;
      body.lastWake = this.time;
    }
  }

  private advanceMotion(body: FloatBody, dt: number): void {
    const wet = !body.target && this.wet(body.x, body.y);
    let ax = 0,
      ay = 0;
    if (body.target) {
      ax = (body.target.x - body.x) * 220;
      ay = (body.target.y - body.y) * 220;
    } else if (wet) {
      const flow = this.swell.velocityAt(body.x, body.y, body.radius);
      const slope = { x: 0, y: 0 };
      this.pointerWater.slopeAt(body.x, body.y, slope);
      for (const packet of this.wakes) packet.slopeAt(body.x, body.y, slope);
      ax = 1.15 * flow.x - 115 * slope.x;
      ay = 1.15 * flow.y - 115 * slope.y;
    }
    const damping = Math.exp(-dt * (body.target ? 21 : wet ? 1.15 : 8));
    body.vx = (body.vx + ax * dt) * damping;
    body.vy = (body.vy + ay * dt) * damping;
    body.x += body.vx * dt;
    body.y += body.vy * dt;
  }

  private stopSwipe(wake: FloatBody, at: Offset): void {
    wake.x = at.x;
    wake.y = at.y;
    wake.vx = wake.vy = 0;
    wake.target = null;
  }

  private advanceSwipes(dt: number): void {
    for (const [id, brush] of this.brushes) {
      const wake = brush.wake;
      const target = wake.target;
      if (!target) continue;
      const oldX = wake.x,
        oldY = wake.y;
      // Follow the latest input at the same simulation cadence as a dragged float.
      this.advanceMotion(wake, dt);
      wake.x = clamp(wake.x, 0, this.size.width);
      wake.y = clamp(wake.y, 0, this.size.height);
      if (
        Math.hypot(target.x - wake.x, target.y - wake.y) < 0.5 &&
        Math.hypot(wake.vx, wake.vy) < 5
      ) {
        this.stopSwipe(wake, target);
        if (brush.released) this.brushes.delete(id);
      }
      this.leaveWake(wake, oldX, oldY, dt);
    }
  }

  private step(dt: number): void {
    if (this.waterOn) {
      this.time += dt;
      this.swell.update(this.time);
      this.refreshPointerDepth();
      this.pointerWater.step(dt);
    }
    advancePackets(this.wakes, this.time);
    if (this.waterOn) this.advanceSwipes(dt);
    const ringX = this.ring.x,
      ringY = this.ring.y,
      lampX = this.lamp.x,
      lampY = this.lamp.y;
    for (const body of this.floats) {
      this.advanceMotion(body, dt);
      this.confine(body);
    }
    this.collide();
    this.leaveWake(this.ring, ringX, ringY, dt);
    this.leaveWake(this.lamp, lampX, lampY, dt);
  }

  advance(seconds: number): void {
    // Avoid a large spring impulse on the first frame after a background tab resumes.
    const elapsed = clamp(seconds, 0, 0.08),
      steps = Math.ceil(elapsed * 90);
    for (let i = 0; i < steps; i++) this.step(elapsed / steps);
    if (this.waterOn && this.time - this.erosionTime >= 0.2) {
      this.erosionTime = this.time;
      for (let i = this.grooves.length - 1; i >= 0; i--) {
        const g = this.grooves[i]!;
        if (!this.wet((g.x + g.endX) / 2, (g.y + g.endY) / 2)) continue;
        g.depth -= 0.25;
        if (g.depth <= 0) this.grooves.splice(i, 1);
        this.grooveRevision++;
      }
    }
  }

  private updateVisibleWakes(limit: number, playing: boolean): void {
    const first = Math.max(0, this.wakes.length - limit);
    const latest = this.wakes.at(-1);
    const change = clamp((this.time - this.wakeRenderTime) / wakeFadeTime, 0, 1);
    const newPausedWake = !playing && latest !== this.lastRenderedWake;
    this.wakeRenderTime = this.time;
    this.lastRenderedWake = latest;
    if (newPausedWake || limit !== this.wakeRenderLimit) {
      this.wakeRenderLimit = limit;
      this.visibleWakes.clear();
      for (let i = first; i < this.wakes.length; i++) this.visibleWakes.set(this.wakes[i]!, 1);
      return;
    }
    if (!playing) return;
    // Retire a visible crest before reusing its shader slot.
    for (const [packet, weight] of this.visibleWakes) {
      const wanted = this.wakes.indexOf(packet) >= first;
      const next = clamp(weight + (wanted ? change : -change), 0, 1);
      if (!wanted && (next === 0 || this.time - packet.born >= packet.lifetime))
        this.visibleWakes.delete(packet);
      else this.visibleWakes.set(packet, next);
    }
    for (let i = this.wakes.length - 1; i >= first && this.visibleWakes.size < limit; i--) {
      const packet = this.wakes[i]!;
      if (!this.visibleWakes.has(packet)) this.visibleWakes.set(packet, 0);
    }
  }

  parameters(sandLight: number, effects: GLEffects, playing = true): Uint8Array {
    // Swipes and floats share the analytic wakes. Contact gradients travel in local patches.
    const spectrumOffset = 8 + 4 * wakeCapacity;
    const effectsOffset = spectrumOffset + this.swell.spectrum.length;
    const data = new Float32Array(effectsOffset + 4); // final std140 slot
    const packed = new Uint32Array(data.buffer);
    packed[effectsOffset] = +effects.detailedFoam;
    packed[effectsOffset + 1] = +effects.detailedReflections;
    packed[effectsOffset + 2] = +effects.refractedSandLight;
    data.set(this.swell.spectrum, spectrumOffset);
    this.updateVisibleWakes(effects.wakeLimit, playing);
    data.set([
      this.size.width,
      this.size.height,
      this.visibleWakes.size,
      this.shoreOffset,
      this.lamp.x,
      this.lamp.y,
      +this.lampOn,
      sandLight,
    ]);
    let slot = 8;
    for (const [p, weight] of this.visibleWakes) {
      if (!this.wakes.includes(p)) p.propagate(this.time);
      const amplitude = p.amplitude * weight * weight * (3 - 2 * weight);
      packed[slot] = packPair(
        p.x / Math.max(1, this.size.width),
        p.y / Math.max(1, this.size.height),
      );
      packed[slot + 1] = packPair(p.front / 256, amplitude / 8);
      packed[slot + 2] = packPair(0.5 + p.dirX / 8, 0.5 + p.dirY / 8);
      packed[slot + 3] = packPair(p.bearing / 4, p.inverseWidth * 4);
      slot += 4;
    }
    return new Uint8Array(data.buffer);
  }
}
