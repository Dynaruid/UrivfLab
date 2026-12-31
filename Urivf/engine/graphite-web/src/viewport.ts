// SPDX-License-Identifier: BSD-3-Clause
// Viewports that reach outside their attachment, for a browser that refuses them.
//
// Skia draws a part of a target that needs multisampling on a multisampled texture of the size
// of that part. It fills the texture from the target with one triangle, draws with a viewport
// of the size of the target, set off so that the part lies on the texture, and draws the
// texture back onto the target with one more triangle. That viewport begins before the texture
// and ends after it. WebGPU allows it; WebKit keeps the earlier rule that a viewport lies
// within its attachment and fails the command buffer of the whole frame, so the canvas shows
// the frame its buffer held before (iOS 18.7, Safari 27.2). skia-wasm 0.3.0 offers no way to
// make Skia size the texture otherwise.
//
// On such a browser the passes on a multisampled texture are kept until they end. One whose
// viewports stay inside is encoded as it was called. One with a viewport outside is encoded on
// a texture large enough for all its viewports, everything in it set off by the same amount,
// and the triangle that draws the texture back reads from that texture, as far off.
import type { GpuBindGroup, GpuCommandEncoder, GpuDevice, GpuTexture } from './gpu.ts';

type View = object;
type Call = readonly [name: string, args: unknown[]];
interface Texture extends GpuTexture {
  readonly sampleCount: number;
  readonly usage: number;
}
interface Attachment {
  readonly view: View;
  readonly resolveTarget?: View;
}
interface PassDescriptor {
  readonly colorAttachments?: Iterable<Attachment | null>;
  readonly depthStencilAttachment?: Attachment;
}
interface Entry {
  readonly resource: object;
}
interface GroupDescriptor {
  readonly layout: object;
  readonly entries: Iterable<Entry>;
}
/** A pass as the browser gives it, called by name. */
type Pass = Record<string, (...args: unknown[]) => unknown>;
type Begin = (descriptor: object) => Pass;

/** A view of a multisampled texture and what it was made with. */
interface Viewed {
  readonly texture: Texture;
  readonly descriptor: object | undefined;
}
/** A texture passes are encoded on in place of others like it. */
interface Spare {
  readonly texture: Texture;
  /** Command encoders that name it and were not submitted yet. */
  uses: number;
  /** A larger one took its place: it goes when nothing names it. */
  retired: boolean;
}
/** Where the pixels of a texture are now: on `spare`, set off by `x` and `y`. */
interface Place {
  readonly spare: Spare;
  readonly x: number;
  readonly y: number;
}

/**
 * Where a triangle of Skia that copies a texture reads from, as its instance index says it:
 * two signed 16-bit numbers, the offset the fragment's position is less than what it reads.
 */
export function unpackOffset(value: number): [x: number, y: number] {
  return [(value << 16) >> 16, value >> 16];
}
export function packOffset(x: number, y: number): number {
  return (((y & 0xffff) << 16) | (x & 0xffff)) >>> 0;
}

/** Whether the device refuses a viewport that reaches outside its attachment. */
export async function refusesOutsideViewport(device: GpuDevice): Promise<boolean> {
  const texture = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: 16 });
  device.pushErrorScope('validation');
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'discard' }],
  });
  pass.setViewport(-1, -1, 8, 8, 0, 1);
  pass.end();
  encoder.finish();
  const refused = (await device.popErrorScope()) !== null;
  texture.destroy();
  return refused;
}

/**
 * Makes the device encode a pass on a multisampled texture so that no viewport of it reaches
 * outside its attachment. Only for a device that refuses such viewports: every other device
 * draws them as they are.
 */
export function legalizeViewports(device: GpuDevice): void {
  const views = new WeakMap<View, Viewed>();
  /** Bind groups that name a view of a multisampled texture, to be made again on a spare. */
  const groups = new WeakMap<GpuBindGroup, { layout: object; entries: Entry[] }>();
  const replaced = new WeakMap<GpuBindGroup, { spare: Spare; group: GpuBindGroup }>();
  /** Textures whose pixels a pass left on a spare, until they are drawn back. */
  const moved = new Map<Texture, Place>();
  const spares = new Map<string, Spare>();
  const encoded = new WeakMap<object, Set<Spare>>();
  const createTexture = device.createTexture as (descriptor: object) => Texture;
  const { createBindGroup, createCommandEncoder, queue } = device;
  const submit = queue.submit;
  const limit = device.limits.maxTextureDimension2D;

  const own = (target: object, name: string, value: unknown): void => {
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
  };
  own(device, 'createTexture', (descriptor: object): Texture => {
    const texture = createTexture.call(device, descriptor);
    if (texture.sampleCount > 1) {
      const createView = texture.createView;
      own(texture, 'createView', (descriptor?: object): View => {
        const view = createView.call(texture, descriptor);
        views.set(view, { texture, descriptor: descriptor && { ...descriptor } });
        return view;
      });
    }
    return texture;
  });
  own(device, 'createBindGroup', (descriptor: GroupDescriptor): GpuBindGroup => {
    const group = createBindGroup.call(device, descriptor);
    const entries = [...descriptor.entries];
    if (entries.some((entry) => views.has(entry.resource)))
      groups.set(group, {
        layout: descriptor.layout,
        entries: entries.map((entry) => ({ ...entry })),
      });
    return group;
  });
  own(device, 'createCommandEncoder', (descriptor?: object): GpuCommandEncoder => {
    const encoder = createCommandEncoder.call(device, descriptor);
    const begin = encoder.beginRenderPass as unknown as Begin;
    const finish = encoder.finish as (descriptor?: object) => object;
    own(encoder, 'beginRenderPass', (pass: PassDescriptor): Pass => {
      const colors = [...(pass.colorAttachments ?? [])];
      const color = colors.length === 1 ? colors[0] : undefined;
      const target = color && !color.resolveTarget ? views.get(color.view) : undefined;
      if (color && target) return deferred(encoder, begin, pass, color, target);
      const real = begin.call(encoder, pass);
      return moved.size ? following(encoder, real) : real;
    });
    own(encoder, 'finish', (descriptor?: object): object => {
      const buffer = finish.call(encoder, descriptor);
      const used = encoded.get(encoder);
      if (used) {
        encoded.delete(encoder);
        encoded.set(buffer, used);
      }
      return buffer;
    });
    return encoder;
  });
  own(queue, 'submit', (buffers: Iterable<object>): void => {
    const list = [...buffers];
    submit.call(queue, list);
    // Submitted work keeps what it draws on: a spare nothing else names may go.
    for (const buffer of list) {
      for (const spare of encoded.get(buffer) ?? [])
        if (--spare.uses === 0 && spare.retired) spare.texture.destroy();
      encoded.delete(buffer);
    }
  });

  function use(encoder: object, spare: Spare): void {
    let used = encoded.get(encoder);
    if (!used) encoded.set(encoder, (used = new Set()));
    if (used.has(spare)) return;
    used.add(spare);
    spare.uses++;
  }

  /** A texture like `like` of at least the size. One is kept for each kind and it only grows. */
  function spareFor(like: Texture, width: number, height: number): Spare {
    const key = `${like.format} ${like.sampleCount} ${like.usage}`;
    const known = spares.get(key);
    if (known && known.texture.width >= width && known.texture.height >= height) return known;
    const spare = {
      texture: createTexture.call(device, {
        label: 'Urivf viewport ' + key,
        size: [
          Math.max(width, known?.texture.width ?? 0),
          Math.max(height, known?.texture.height ?? 0),
        ],
        format: like.format,
        sampleCount: like.sampleCount,
        usage: like.usage,
      }),
      uses: 0,
      retired: false,
    };
    spares.set(key, spare);
    if (known) {
      known.retired = true;
      if (!known.uses) known.texture.destroy();
    }
    return spare;
  }

  /** A pass that keeps its calls until it ends, when all its viewports are known. */
  function deferred(
    encoder: GpuCommandEncoder,
    begin: Begin,
    descriptor: PassDescriptor,
    color: Attachment,
    target: Viewed,
  ): Pass {
    const calls: Call[] = [];
    return new Proxy<Pass>(
      {},
      {
        get(_, name) {
          if (typeof name !== 'string' || name === 'then') return undefined;
          if (name === 'end') return () => replay(encoder, begin, descriptor, color, target, calls);
          return (...args: unknown[]) => {
            // Dynamic offsets are a window on the module's memory, which moves on.
            if (name === 'setBindGroup' && args.length > 3) {
              const [index, group, offsets, start, length] = args as [
                number,
                GpuBindGroup,
                Uint32Array,
                number,
                number,
              ];
              args = [index, group, offsets.slice(start, start + length)];
            }
            calls.push([name, args]);
          };
        },
        set(_, name, value) {
          if (typeof name === 'string') calls.push(['=' + name, [value]]);
          return true;
        },
      },
    );
  }

  function run(pass: Pass, calls: readonly Call[]): void {
    for (const [name, args] of calls) {
      const offsets = name === 'setBindGroup' ? args[2] : undefined;
      if (name.startsWith('=')) (pass as Record<string, unknown>)[name.slice(1)] = args[0];
      else if (offsets instanceof Uint32Array)
        pass.setBindGroup!(args[0], args[1], offsets, 0, offsets.length);
      else pass[name]!(...args);
    }
    pass.end!();
  }

  function replay(
    encoder: GpuCommandEncoder,
    begin: Begin,
    descriptor: PassDescriptor,
    color: Attachment,
    target: Viewed,
    calls: readonly Call[],
  ): void {
    // The pass renews what the texture holds.
    moved.delete(target.texture);
    const asCalled = (): void => run(begin.call(encoder, descriptor), calls);
    const { width, height } = target.texture;
    let left = 0,
      top = 0,
      right = width,
      bottom = height,
      first = -1;
    calls.forEach(([name, args], index) => {
      if (name !== 'setViewport') return;
      const [x, y, w, h] = args as [number, number, number, number];
      if (x >= 0 && y >= 0 && x + w <= width && y + h <= height) return;
      if (first < 0) first = index;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + w);
      bottom = Math.max(bottom, y + h);
    });
    if (first < 0) return asCalled();
    const x = -left,
      y = -top,
      w = right + x,
      h = bottom + y;
    // What follows holds for a pass as Skia encodes it. Any other is left as it was called.
    if (![x, y, w, h].every(Number.isInteger) || w > limit || h > limit) return asCalled();
    // The triangle that fills the texture from the target, before anything else is drawn: its
    // instance index says where the target's pixels are, and on the spare they are in place.
    const fill = calls.findIndex(([name]) => name.startsWith('draw'));
    const [vertices, instances, firstVertex, firstInstance] = (calls[fill]?.[1] ?? []) as number[];
    const from = unpackOffset(firstInstance ?? 0);
    if (
      fill < 0 ||
      fill > first ||
      calls[fill]![0] !== 'draw' ||
      vertices !== 3 ||
      (instances ?? 1) !== 1 ||
      from[0] + x !== 0 ||
      from[1] + y !== 0
    )
      return asCalled();
    const depth = descriptor.depthStencilAttachment;
    const depthTarget = depth && views.get(depth.view);
    if (depth && !depthTarget) return asCalled();
    const spare = spareFor(target.texture, w, h);
    use(encoder, spare);
    let depthView: View | undefined;
    if (depth && depthTarget) {
      const depthSpare = spareFor(depthTarget.texture, w, h);
      use(encoder, depthSpare);
      depthView = depthSpare.texture.createView(depthTarget.descriptor);
    }
    const pass = begin.call(encoder, {
      ...descriptor,
      colorAttachments: [{ ...color, view: spare.texture.createView(target.descriptor) }],
      ...(depth ? { depthStencilAttachment: { ...depth, view: depthView } } : {}),
    });
    run(
      pass,
      calls.map(([name, args], index): Call => {
        if (name === 'setViewport' || name === 'setScissorRect') {
          const [left, top, ...rest] = args as number[];
          return [name, [left! + x, top! + y, ...rest]];
        }
        return index === fill ? [name, [3, 1, firstVertex ?? 0, 0]] : [name, args];
      }),
    );
    moved.set(target.texture, { spare, x, y });
  }

  /** The bind group that reads the spares in place of the textures moved onto them. */
  function standIn(
    encoder: object,
    group: GpuBindGroup,
  ): { group: GpuBindGroup; source: Texture; place: Place } | undefined {
    const made = groups.get(group);
    if (!made) return undefined;
    let source: Texture | undefined, place: Place | undefined;
    const entries = made.entries.map((entry) => {
      const view = views.get(entry.resource);
      const at = view && moved.get(view.texture);
      if (!view || !at) return entry;
      source = view.texture;
      place = at;
      return { ...entry, resource: at.spare.texture.createView(view.descriptor) };
    });
    if (!source || !place) return undefined;
    use(encoder, place.spare);
    const known = replaced.get(group);
    if (known?.spare === place.spare) return { group: known.group, source, place };
    const other = createBindGroup.call(device, { layout: made.layout, entries });
    replaced.set(group, { spare: place.spare, group: other });
    return { group: other, source, place };
  }

  /** A pass that may draw a moved texture back: it reads the spare, as far off as that is. */
  function following(encoder: object, pass: Pass): Pass {
    let reading: { source: Texture; place: Place } | undefined, slot: unknown;
    return new Proxy(pass, {
      get(real, name) {
        const member = (real as Record<string | symbol, unknown>)[name];
        if (typeof member !== 'function') return member;
        if (name === 'setBindGroup')
          return (index: unknown, group: GpuBindGroup | null, ...rest: unknown[]) => {
            const other = group ? standIn(encoder, group) : undefined;
            if (other) {
              reading = other;
              slot = index;
            } else if (index === slot) reading = undefined;
            return real.setBindGroup!(index, other ? other.group : group, ...rest);
          };
        if (name === 'draw')
          return (vertices: number, instances = 1, firstVertex = 0, firstInstance = 0) => {
            if (reading && vertices === 3 && instances === 1) {
              const [x, y] = unpackOffset(firstInstance);
              firstInstance = packOffset(x - reading.place.x, y - reading.place.y);
              moved.delete(reading.source);
              reading = undefined;
            }
            return real.draw!(vertices, instances, firstVertex, firstInstance);
          };
        return (member as (...args: unknown[]) => unknown).bind(real);
      },
      set(real, name, value) {
        (real as Record<string | symbol, unknown>)[name] = value;
        return true;
      },
    });
  }
}
