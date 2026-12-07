// SPDX-License-Identifier: BSD-3-Clause
// Four wave trains shared by the surface shader and the orbital flow at each float.
// Each row holds horizontal direction, wavenumber, amplitude, angular frequency,
// phase offset, and the slower frequency of the passing wave group.
const trains = [
  [0.57, 0.822, 0.014, 18.5, 0.68, 0.4, 0.17],
  [0.69, 0.724, 0.025, 8.0, 0.9, 2.2, 0.22],
  [0.43, 0.903, 0.042, 2.25, 1.16, 0.9, 0.3],
  [0.19, 0.982, 0.067, 0.8, 1.46, 3.6, 0.37],
] as const;

export const defaultWaveSpacing = 260; // primary wavelength in logical pixels

// Equal thumb travel changes wavelength by equal ratios on either side of 260 px.
export function waveSpacingAt(position: number): number {
  return Math.round(defaultWaveSpacing * (480 / defaultWaveSpacing) ** (2 * position - 1));
}

export class Swell {
  // Five std140 vec4s: direction X, direction Y, k, amplitude, phase.
  readonly spectrum = new Float32Array(20);
  private time = 0;
  private amplitudeScale = 1;

  constructor() {
    trains.forEach(([dx, dy], i) => {
      this.spectrum[i] = dx;
      this.spectrum[4 + i] = dy;
    });
    this.setSpacing(defaultWaveSpacing);
  }

  setSpacing(wavelength: number): void {
    const scale = (2 * Math.PI) / (wavelength * trains[0][2]);
    trains.forEach((train, i) => {
      this.spectrum[8 + i] = train[2] * scale;
    });
    this.amplitudeScale = Math.min(1, wavelength / defaultWaveSpacing);
    this.update(this.time);
  }

  update(time: number): void {
    this.time = time;
    trains.forEach((train, i) => {
      this.spectrum[12 + i] =
        this.amplitudeScale * train[3] * (0.82 + 0.18 * Math.cos(train[6] * time));
      this.spectrum[16 + i] = (train[4] * time + train[5]) % (2 * Math.PI);
    });
  }

  private bendPhase(x: number, y: number): number {
    return (0.8 * x - 0.6 * y) * 0.014 - 0.28 * this.time;
  }

  crestTangent(x: number, y: number): { x: number; y: number } {
    const [dx, dy] = trains[0];
    const bendSlope = 0.014 * 17 * Math.cos(this.bendPhase(x, y)) * (0.6 * dx + 0.8 * dy);
    const nx = dx + 0.8 * bendSlope,
      ny = dy - 0.6 * bendSlope;
    const length = Math.hypot(nx, ny);
    return { x: ny / length, y: -nx / length };
  }

  velocityAt(x: number, y: number, radius: number): { x: number; y: number } {
    const bend = 17 * Math.sin(this.bendPhase(x, y));
    const px = x + 0.6 * bend,
      py = y + 0.8 * bend;
    let vx = 0,
      vy = 0;
    trains.forEach(([dx, dy, , , omega], i) => {
      const k = this.spectrum[8 + i]!;
      const phase = k * (dx * px + dy * py) + this.spectrum[16 + i]!;
      // Small ripples mostly cancel across the footprint of a wide float.
      const amplitude = this.spectrum[12 + i]!;
      const speed =
        (-amplitude * omega * (Math.cos(phase) + k * amplitude * Math.cos(2 * phase))) /
        (1 + 0.15 * (k * radius) ** 2);
      vx += speed * dx;
      vy += speed * dy;
    });
    return { x: vx, y: vy };
  }
}
