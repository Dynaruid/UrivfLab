// SPDX-License-Identifier: BSD-3-Clause
import type { Offset, Size } from '@urivf/core/ui/geometry';
import type { Rect } from '@urivf/core/ui/types';

const tileCells = 32;
const nodesPerSide = tileCells + 1;
const slopeRange = 0.48;
const maxCells = 48_000;

export interface WaterPatch {
  bounds: Rect;
  parameters: Uint8Array;
}

// Heights are in logical pixels, vertical velocities in pixels per second.
// Every pointer excites the same damped wave equation.
export class PointerWater {
  private spacing = 6;
  private columns = 0;
  private rows = 0;
  private height = new Float32Array(0);
  private velocity = new Float32Array(0);
  private speedSquared = new Float32Array(0);
  private age = Infinity;
  private nextDepthUpdate = -Infinity;
  private size: Size = { width: 0, height: 0 };

  get active(): boolean {
    return Number.isFinite(this.age);
  }

  resize(size: Size): void {
    if (size.width === this.size.width && size.height === this.size.height) return;
    const cell = Math.max(6, Math.ceil(Math.sqrt((size.width * size.height) / maxCells)));
    const columns = Math.ceil(size.width / cell) + 1,
      rows = Math.ceil(size.height / cell) + 1;
    const height = new Float32Array(columns * rows),
      velocity = new Float32Array(columns * rows);
    if (Number.isFinite(this.age) && size.width > 0 && size.height > 0) {
      for (let y = 1; y < rows - 1; y++)
        for (let x = 1; x < columns - 1; x++) {
          const ox = (x * cell * this.size.width) / size.width,
            oy = (y * cell * this.size.height) / size.height;
          height[y * columns + x] = this.sample(this.height, ox, oy);
          velocity[y * columns + x] = this.sample(this.velocity, ox, oy);
        }
    }
    this.size = size;
    this.spacing = cell;
    this.columns = columns;
    this.rows = rows;
    this.height = height;
    this.velocity = velocity;
    this.speedSquared = new Float32Array(height.length);
    this.nextDepthUpdate = -Infinity;
  }

  private sample(values: Float32Array, x: number, y: number): number {
    const u = Math.max(0, Math.min(this.columns - 1, x / this.spacing));
    const v = Math.max(0, Math.min(this.rows - 1, y / this.spacing));
    const ix = Math.floor(u),
      iy = Math.floor(v),
      base = iy * this.columns + ix;
    const right = Math.min(ix + 1, this.columns - 1) - ix;
    const down = (Math.min(iy + 1, this.rows - 1) - iy) * this.columns;
    const fx = u - ix,
      fy = v - iy;
    const top = values[base]! * (1 - fx) + values[base + right]! * fx;
    const bottom = values[base + down]! * (1 - fx) + values[base + down + right]! * fx;
    return top * (1 - fy) + bottom * fy;
  }

  disturb(p: Offset, direction: Offset, radius: number, impulse: number): void {
    this.age = 0;
    radius = Math.max(radius, 1.8 * this.spacing);
    const margin = 2.6 * radius;
    const x0 = Math.max(1, Math.ceil((p.x - margin) / this.spacing)),
      x1 = Math.min(this.columns - 2, Math.floor((p.x + margin) / this.spacing));
    const y0 = Math.max(1, Math.ceil((p.y - margin) / this.spacing)),
      y1 = Math.min(this.rows - 2, Math.floor((p.y + margin) / this.spacing));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const dx = (x * this.spacing - p.x) / radius,
          dy = (y * this.spacing - p.y) / radius;
        const a = dx * direction.x + dy * direction.y,
          b = dy * direction.x - dx * direction.y;
        // A single splash from a float or seabed control displaces equal
        // volumes on the two sides of the local swell.
        const width = Math.exp(-1.4 * (b + 0.06) ** 2);
        const bow = Math.sqrt(2.2 / 1.3) * Math.exp(-2.2 * (a - 0.56) ** 2);
        const heel = Math.exp(-1.3 * (a + 0.27) ** 2);
        const kick = impulse * width * (bow - heel),
          i = y * this.columns + x;
        this.velocity[i] = Math.max(-42, Math.min(42, this.velocity[i]! + kick));
        this.height[i] = Math.max(-3, Math.min(3, this.height[i]! + 0.038 * kick));
      }
  }

  // A moving contact applies pressure to the surface. Its gradient drives flow
  // through the grid faces; the wave solver turns convergence into height.
  press(p: Offset, direction: Offset, radius: number, pressureTime: number): void {
    this.age = 0;
    const cell = this.spacing;
    const along = Math.max(radius * 2.2, 2.5 * cell);
    const across = Math.max(radius * 1.55, 2 * cell);
    const long = 1 / (along * along),
      short = 1 / (across * across);
    const xx = short + (long - short) * direction.x ** 2,
      xy = (long - short) * direction.x * direction.y,
      yy = short + (long - short) * direction.y ** 2;
    const x0 = Math.max(1, Math.floor((p.x - along) / cell)),
      x1 = Math.min(this.columns - 2, Math.ceil((p.x + along) / cell));
    const y0 = Math.max(1, Math.floor((p.y - along) / cell)),
      y1 = Math.min(this.rows - 2, Math.ceil((p.y + along) / cell));
    const scale = 6 * cell * pressureTime;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = y * this.columns + x;
        const dx = x * cell - p.x,
          dy = y * cell - p.y;
        const east = dx + 0.5 * cell,
          south = dy + 0.5 * cell;
        // P = (1 - r²)³ inside an ellipse. Evaluate -grad(P) on each
        // shared face once. A dry neighbour has zero flux.
        const eastWeight = Math.max(0, 1 - xx * east * east - 2 * xy * east * dy - yy * dy * dy);
        const southWeight = Math.max(
          0,
          1 - xx * dx * dx - 2 * xy * dx * south - yy * south * south,
        );
        const speed = this.speedSquared[i]!;
        const fluxX =
          scale *
          Math.min(speed, this.speedSquared[i + 1]!) *
          (xx * east + xy * dy) *
          eastWeight ** 2;
        const fluxY =
          scale *
          Math.min(speed, this.speedSquared[i + this.columns]!) *
          (xy * dx + yy * south) *
          southWeight ** 2;
        this.velocity[i] -= fluxX + fluxY;
        this.velocity[i + 1] += fluxX;
        this.velocity[i + this.columns] += fluxY;
      }
  }

  updateDepth(time: number, distance: (x: number, y: number) => number, force = false): void {
    if (!force && (!this.active || time < this.nextDepthUpdate)) return;
    this.nextDepthUpdate = time + 0.12;
    for (let y = 0; y < this.rows; y++)
      for (let x = 0; x < this.columns; x++) {
        const i = y * this.columns + x,
          shore = distance(x * this.spacing, y * this.spacing);
        if (shore <= 1.5 || x === 0 || y === 0 || x === this.columns - 1 || y === this.rows - 1) {
          this.speedSquared[i] = 0;
          this.height[i] = this.velocity[i] = 0;
        } else {
          const speed = 44 + 48 * Math.min(1, shore / 110);
          this.speedSquared[i] = (speed / this.spacing) ** 2;
        }
      }
  }

  step(dt: number): void {
    if (!Number.isFinite(this.age) || dt <= 0) return;
    this.age += dt;
    const h = this.height,
      v = this.velocity,
      w = this.columns;
    const damping = Math.exp(-3.0 * dt);
    let energy = 0;
    // Nine-point Laplacian avoids the diamond-shaped fronts of a coarse
    // cardinal stencil. Beach supplies dt <= 1/90 s; c*dt/spacing stays < 0.18.
    for (let y = 1; y < this.rows - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x,
          speed = this.speedSquared[i]!;
        if (!speed) {
          h[i] = v[i] = 0;
          continue;
        }
        const cross = h[i - 1]! + h[i + 1]! + h[i - w]! + h[i + w]!;
        const corners = h[i - w - 1]! + h[i - w + 1]! + h[i + w - 1]! + h[i + w + 1]!;
        const lap = (4 * cross + corners - 20 * h[i]!) / 6;
        v[i] = (v[i]! + dt * (speed * lap - 1.2 * h[i]!)) * damping;
      }
    for (let y = 1; y < this.rows - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        h[i] = h[i]! + v[i]! * dt;
        energy = Math.max(energy, Math.abs(h[i]!) + 0.05 * Math.abs(v[i]!));
      }
    if (this.age > 0.25 && energy < 0.014) {
      this.age = Infinity;
      h.fill(0);
      v.fill(0);
      this.nextDepthUpdate = -Infinity;
    }
  }

  slopeAt(x: number, y: number, out: { x: number; y: number }): void {
    if (!Number.isFinite(this.age)) return;
    const s = this.spacing;
    out.x += (this.sample(this.height, x + s, y) - this.sample(this.height, x - s, y)) / (2 * s);
    out.y += (this.sample(this.height, x, y + s) - this.sample(this.height, x, y - s)) / (2 * s);
  }

  // Fit the optical readback to the disturbed part of the grid. Two nearby
  // fingers share a capture; a long or disconnected stroke can use a second.
  // The simulation always runs on the original grid, independent of this fit.
  patches(shoreOffset: number): WaterPatch[] {
    if (!this.active) return [];
    const w = this.columns,
      h = this.rows,
      cell = this.spacing;
    type Region = { left: number; right: number; top: number; bottom: number };
    const occupied = (region: Region): Region | undefined => {
      let left = w,
        right = -1,
        top = h,
        bottom = -1;
      for (let y = region.top; y <= region.bottom; y++)
        for (let x = region.left; x <= region.right; x++) {
          const i = y * w + x;
          const gx = this.height[i + (x < w - 1 ? 1 : 0)]! - this.height[i - (x > 0 ? 1 : 0)]!;
          const gy = this.height[i + (y < h - 1 ? w : 0)]! - this.height[i - (y > 0 ? w : 0)]!;
          if (Math.max(Math.abs(gx), Math.abs(gy)) < (cell * slopeRange) / 127) continue;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      if (right < left) return;
      return {
        left: Math.max(region.left, left - 1),
        right: Math.min(region.right, right + 1),
        top: Math.max(region.top, top - 1),
        bottom: Math.min(region.bottom, bottom + 1),
      };
    };
    const bounds = occupied({ left: 0, right: w - 1, top: 0, bottom: h - 1 });
    if (!bounds) return [];
    const width = bounds.right - bounds.left,
      height = bounds.bottom - bounds.top;
    const ranges: Region[] = [];
    if (Math.max(width, height) <= tileCells) ranges.push(bounds);
    else {
      const splitX = width >= height;
      const mid = splitX
        ? Math.floor((bounds.left + bounds.right) / 2)
        : Math.floor((bounds.top + bounds.bottom) / 2);
      const a = occupied(splitX ? { ...bounds, right: mid } : { ...bounds, bottom: mid });
      const b = occupied(splitX ? { ...bounds, left: mid } : { ...bounds, top: mid });
      if (a) ranges.push(a);
      if (b) ranges.push(b);
    }
    const patches: WaterPatch[] = [];
    for (const r of ranges) {
      const x = r.left * cell,
        y = r.top * cell;
      const width = Math.min(this.size.width, r.right * cell) - x,
        height = Math.min(this.size.height, r.bottom * cell) - y;
      if (width <= 0 || height <= 0) continue;
      const sx = width / tileCells,
        sy = height / tileCells;
      const bytes = new Int8Array(32 + 16 * Math.ceil((nodesPerSide * nodesPerSide) / 8));
      new Float32Array(bytes.buffer, 0, 8).set([
        x,
        y,
        sx,
        sy,
        this.size.width,
        this.size.height,
        shoreOffset,
        slopeRange,
      ]);
      for (let j = 0; j < nodesPerSide; j++)
        for (let i = 0; i < nodesPerSide; i++) {
          const px = x + i * sx,
            py = y + j * sy;
          const gx =
            (this.sample(this.height, px + cell, py) - this.sample(this.height, px - cell, py)) /
            (2 * cell);
          const gy =
            (this.sample(this.height, px, py + cell) - this.sample(this.height, px, py - cell)) /
            (2 * cell);
          const slot = 32 + 2 * (j * nodesPerSide + i);
          bytes[slot] = Math.round(127 * Math.max(-1, Math.min(1, gx / slopeRange)));
          bytes[slot + 1] = Math.round(127 * Math.max(-1, Math.min(1, gy / slopeRange)));
        }
      patches.push({ bounds: { x, y, width, height }, parameters: new Uint8Array(bytes.buffer) });
    }
    return patches;
  }
}
