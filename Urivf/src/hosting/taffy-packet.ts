// SPDX-License-Identifier: BSD-3-Clause
const limit = 64 * 1024 * 1024;

export class PacketWriter {
  private bytes = new Uint8Array(128);
  private view = new DataView(this.bytes.buffer);
  private length = 0;

  constructor(version: number, generation: number) {
    this.u32(version);
    this.u32(0);
    this.u32(generation);
  }

  private reserve(count: number): number {
    const offset = this.length;
    const needed = offset + count;
    if (needed > limit) throw new RangeError('Taffy packet exceeds limit');
    if (needed > this.bytes.length) {
      const next = new Uint8Array(Math.max(needed, this.bytes.length * 2));
      next.set(this.bytes);
      this.bytes = next;
      this.view = new DataView(next.buffer);
    }
    this.length = needed;
    return offset;
  }

  u32(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
      throw new RangeError('Invalid Taffy u32');
    const offset = this.reserve(4);
    this.view.setUint32(offset, value, true);
  }

  f64(value: number): void {
    if (typeof value !== 'number' || Number.isNaN(value)) throw new RangeError('Invalid Taffy f64');
    const offset = this.reserve(8);
    this.view.setFloat64(offset, value, true);
  }

  bool(value: boolean): void {
    if (typeof value !== 'boolean') throw new TypeError('Invalid Taffy boolean');
    this.u32(Number(value));
  }

  list<T>(items: readonly T[], encode: (writer: PacketWriter, item: T) => void): void {
    this.u32(items.length);
    for (const item of items) encode(this, item);
  }

  optional<T>(item: T | null, encode: (writer: PacketWriter, item: T) => void): void {
    this.bool(item !== null);
    if (item !== null) encode(this, item);
  }

  finish(): Uint8Array {
    this.view.setUint32(4, this.length, true);
    return this.bytes.subarray(0, this.length);
  }
}

export function expandFramePacket(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || bytes.length > limit || view.getUint32(4, true) !== bytes.length)
    throw Error('Invalid packed scroll frame');
  const length = view.getUint32(12, true);
  if (length < 12 || length > limit || length % 4 || (length - 12) / 4 > bytes.length - 16)
    throw Error('Invalid scroll frame length');
  const output = new Uint8Array(length),
    dest = new DataView(output.buffer),
    words = new Uint32Array(255);
  output.set(bytes.subarray(0, 12));
  dest.setUint32(4, length, true);
  let index = 16,
    count = 0;
  for (let pos = 12; pos < length; pos += 4) {
    const tag = view.getUint8(index++);
    let word;
    if (tag === 255) {
      word = view.getUint32(index, true);
      index += 4;
      if (count < 255) words[count++] = word;
    } else {
      if (tag >= count) throw Error('Invalid scroll frame word');
      word = words[tag]!;
    }
    dest.setUint32(pos, word, true);
  }
  if (index !== bytes.length) throw Error('Trailing scroll frame data');
  return output;
}

export class PacketReader {
  private offset = 0;
  private readonly view: DataView;

  constructor(bytes: Uint8Array, version: number, generation: number) {
    if (bytes.length > limit) throw new RangeError('Taffy response exceeds limit');
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (this.u32() !== version || this.u32() !== bytes.length || this.u32() !== generation)
      throw new Error('Taffy response header mismatch');
  }

  u32(): number {
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }

  f64(): number {
    const value = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    if (Number.isNaN(value)) throw new Error('Invalid Taffy f64');
    return value;
  }

  bool(): boolean {
    const value = this.u32();
    if (value > 1) throw new Error('Invalid Taffy boolean');
    return value === 1;
  }

  enumeration<T>(values: readonly T[]): T {
    const value = values[this.u32()];
    if (value === undefined) throw new Error('Invalid Taffy enum');
    return value;
  }

  list<T>(minimum: number, decode: (reader: PacketReader) => T): T[] {
    const count = this.u32();
    if (count > (this.view.byteLength - this.offset) / minimum)
      throw new Error('Invalid Taffy vector length');
    const items = new Array<T>(count);
    for (let i = 0; i < count; i++) items[i] = decode(this);
    return items;
  }

  optional<T>(decode: (reader: PacketReader) => T): T | null {
    return this.bool() ? decode(this) : null;
  }

  finish(): void {
    if (this.offset !== this.view.byteLength) throw new Error('Trailing Taffy response data');
  }
}

type DecodeReply<T> = (bytes: Uint8Array, generation: number) => T;
/** A pure reply belongs to this view. Each caller receives a freshly decoded result. */
export class PurePacketCache {
  private entries = new Map<string, { bytes: Uint8Array; generation: number }>();
  private weight = 0;
  constructor(
    private readonly maxRequest: number,
    private readonly budget: number,
  ) {}
  execute<T>(
    command: string,
    packet: Uint8Array,
    generation: number,
    decode: DecodeReply<T>,
    fetch: () => Uint8Array,
  ): T;
  execute<T>(
    command: string,
    packet: Uint8Array,
    generation: number,
    decode: DecodeReply<T>,
    fetch: () => Promise<Uint8Array>,
  ): T | Promise<T>;
  execute<T>(
    command: string,
    packet: Uint8Array,
    generation: number,
    decode: DecodeReply<T>,
    fetch: () => Uint8Array | Promise<Uint8Array>,
  ): T | Promise<T> {
    const key =
      packet.length <= this.maxRequest
        ? command + '\0' + String.fromCharCode(...packet.subarray(12))
        : undefined;
    const old = key === undefined ? undefined : this.entries.get(key);
    if (old) return decode(old.bytes, old.generation);
    const save = (bytes: Uint8Array) => {
      const value = decode(bytes, generation);
      if (key === undefined || this.entries.has(key)) return value;
      const cost = key.length * 2 + bytes.length;
      if (cost > this.budget / 8) return value;
      while (this.entries.size && (this.weight + cost > this.budget || this.entries.size >= 2048)) {
        const oldest = this.entries.keys().next().value!;
        this.weight -= oldest.length * 2 + this.entries.get(oldest)!.bytes.length;
        this.entries.delete(oldest);
      }
      this.entries.set(key, { bytes: bytes.slice(), generation });
      this.weight += cost;
      return value;
    };
    const result = fetch();
    return result instanceof Promise ? result.then(save) : save(result);
  }
}
