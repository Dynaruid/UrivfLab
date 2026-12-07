// SPDX-License-Identifier: BSD-3-Clause
import { RuntimeProgramCache } from '@urivf/core/hosting/runtime-program-cache';
import type {
  WebGL2EffectInvocation,
  WebGL2EffectProgram,
} from '@urivf/core/ui/paint-effects-data';
import type { Image, Surface } from 'canvaskit-wasm';

export interface BackdropPixels {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

interface LinkedEffect {
  readonly program: WebGLProgram;
  readonly sampler: WebGLUniformLocation | null;
  readonly sizes: readonly [number, number];
}

function shader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const value = gl.createShader(type);
  if (!value) throw new Error('Could not allocate a WebGL2 effect shader');
  gl.shaderSource(value, source);
  gl.compileShader(value);
  if (gl.getShaderParameter(value, gl.COMPILE_STATUS)) return value;
  const reason = gl.getShaderInfoLog(value);
  gl.deleteShader(value);
  throw new Error(reason || 'Could not compile the WebGL2 effect shader');
}

function link(gl: WebGL2RenderingContext, description: WebGL2EffectProgram): LinkedEffect {
  const program = gl.createProgram();
  if (!program) throw new Error('Could not allocate a WebGL2 effect program');
  const shaders: WebGLShader[] = [];
  try {
    shaders.push(shader(gl, gl.VERTEX_SHADER, description.vertex));
    shaders.push(shader(gl, gl.FRAGMENT_SHADER, description.fragment));
    for (const stage of shaders) gl.attachShader(program, stage);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) || 'Could not link the WebGL2 effect');
    const activeSamplers = description.sampler
      ? gl.getUniformLocation(program, description.sampler)
      : null;
    if (description.sampler && activeSamplers === null)
      throw new Error('Missing WebGL2 input sampler ' + description.sampler);
    const blocks = [description.frame, description.parameters] as const;
    const sizeFor = (slot: 0 | 1) => {
      const block = blocks[slot];
      if (!block) return 0;
      const index = gl.getUniformBlockIndex(program, block.name);
      if (index === gl.INVALID_INDEX) throw new Error('Missing WebGL2 uniform block ' + block.name);
      if (
        gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_DATA_SIZE) !== block.size
      )
        throw new Error('Incorrect std140 size for ' + block.name);
      gl.uniformBlockBinding(program, index, slot);
      return block.size;
    };
    return { program, sampler: activeSamplers, sizes: [sizeFor(0), sizeFor(1)] };
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    for (const stage of shaders) gl.deleteShader(stage);
  }
}

/** Owns the raw WebGL resources tied to a single CanvasKit display context. */
export class WebGL2Backdrop {
  private readonly programs = new RuntimeProgramCache<LinkedEffect>(
    (source) => link(this.gl, JSON.parse(source) as WebGL2EffectProgram),
    ({ program }) => this.gl.deleteProgram(program),
  );
  constructor(private readonly gl: WebGL2RenderingContext) {}

  draw(surface: Surface, encoded: string, box: BackdropPixels): Image | null {
    const gl = this.gl;
    if (gl.isContextLost()) return null;
    const {
      program,
      parameterBytes,
      time,
      resolutionScale = 1,
    } = JSON.parse(encoded) as WebGL2EffectInvocation;
    if (!(resolutionScale > 0 && resolutionScale <= 1)) return null;
    const linked = this.programs.get(JSON.stringify(program));
    const { left, top, width, height, scale } = box;
    const outputWidth = Math.max(1, Math.round(width * resolutionScale));
    const outputHeight = Math.max(1, Math.round(height * resolutionScale));

    // CanvasKit wraps framebuffer zero for its display surface. Flush its
    // draws before copying the bounded source rectangle into a texture.
    surface.flush();
    if (gl.isContextLost()) return null;
    const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const previousProgram = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
    const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    const active = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const colorMask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
    const caps = [
      gl.BLEND,
      gl.CULL_FACE,
      gl.DEPTH_TEST,
      gl.DITHER,
      gl.RASTERIZER_DISCARD,
      gl.SAMPLE_ALPHA_TO_COVERAGE,
      gl.SAMPLE_COVERAGE,
      gl.SCISSOR_TEST,
      gl.STENCIL_TEST,
    ].filter((cap) => gl.isEnabled(cap));
    const uniform = gl.getParameter(gl.UNIFORM_BUFFER_BINDING) as WebGLBuffer | null;
    const boundUniforms = linked.sizes.flatMap((size, slot) =>
      size
        ? [
            {
              slot,
              buffer: gl.getIndexedParameter(gl.UNIFORM_BUFFER_BINDING, slot) as WebGLBuffer | null,
              offset: gl.getIndexedParameter(gl.UNIFORM_BUFFER_START, slot) as number,
              size: gl.getIndexedParameter(gl.UNIFORM_BUFFER_SIZE, slot) as number,
            },
          ]
        : [],
    );
    gl.activeTexture(gl.TEXTURE0);
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const sampler = gl.getParameter(gl.SAMPLER_BINDING) as WebGLSampler | null;
    const input = linked.sampler ? gl.createTexture() : null;
    const output = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    const vertices = gl.createVertexArray();
    const buffers: WebGLBuffer[] = [];
    let rendered = false;
    let image: Image | null = null;
    try {
      if ((linked.sampler && !input) || !output || !framebuffer || !vertices) return null;
      if (input) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, input);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
        gl.copyTexSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          left,
          surface.height() - top - height,
          width,
          height,
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      gl.bindTexture(gl.TEXTURE_2D, output);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, outputWidth, outputHeight);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0);
      if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
      gl.bindTexture(gl.TEXTURE_2D, input);
      gl.bindSampler(0, null);
      gl.useProgram(linked.program);
      if (linked.sampler) gl.uniform1i(linked.sampler, 0);

      for (const { slot } of boundUniforms) {
        const block = gl.createBuffer();
        if (!block) return null;
        buffers.push(block);
        let source: Uint8Array<ArrayBuffer>;
        if (slot === 0) {
          source = new Uint8Array(32);
          const data = new DataView(source.buffer);
          data.setUint32(0, width, true);
          data.setUint32(4, height, true);
          data.setUint32(8, outputWidth, true);
          data.setUint32(12, outputHeight, true);
          data.setFloat32(16, left / scale, true);
          data.setFloat32(20, top / scale, true);
          data.setFloat32(24, scale, true);
          data.setFloat32(28, time, true);
        } else {
          source = Uint8Array.from(parameterBytes);
          if (source.byteLength !== linked.sizes[slot])
            throw new Error('Incorrect std140 parameter bytes');
        }
        gl.bindBuffer(gl.UNIFORM_BUFFER, block);
        gl.bufferData(gl.UNIFORM_BUFFER, source, gl.STREAM_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, slot, block);
      }
      gl.bindVertexArray(vertices);
      gl.viewport(0, 0, outputWidth, outputHeight);
      gl.colorMask(true, true, true, true);
      for (const cap of caps) gl.disable(cap);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      rendered = true;
    } finally {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
      gl.useProgram(previousProgram);
      gl.bindVertexArray(vao);
      gl.viewport(viewport[0]!, viewport[1]!, viewport[2]!, viewport[3]!);
      gl.colorMask(colorMask[0]!, colorMask[1]!, colorMask[2]!, colorMask[3]!);
      for (const cap of caps) gl.enable(cap);
      for (const { slot, buffer, offset, size } of boundUniforms)
        if (buffer && size > 0) gl.bindBufferRange(gl.UNIFORM_BUFFER, slot, buffer, offset, size);
        else gl.bindBufferBase(gl.UNIFORM_BUFFER, slot, buffer);
      gl.bindBuffer(gl.UNIFORM_BUFFER, uniform);
      gl.bindSampler(0, sampler);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.activeTexture(active);
      for (const value of buffers) gl.deleteBuffer(value);
      gl.deleteTexture(input);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteVertexArray(vertices);
      try {
        if (rendered && output && !gl.isContextLost())
          image = surface.makeImageFromTexture(output, {
            ...surface.imageInfo(),
            width: outputWidth,
            height: outputHeight,
          });
      } finally {
        if (!image) gl.deleteTexture(output);
      }
    }
    return image;
  }

  dispose(): void {
    this.programs.dispose();
  }
}
