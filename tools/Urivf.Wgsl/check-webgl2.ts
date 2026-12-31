// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { capture } from '../../Urivf/sdk/tooling/cli/src/commands.mjs';
import { removeDirectory, withSignals } from '../../Urivf/sdk/tooling/cli/src/publication.mjs';
import type { Webgl2Bindings } from './webgl2.ts';

const timeout = 1_200_000;
const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
const shader = fileURLToPath(new URL('./examples/tint.wgsl', import.meta.url));
const definition = fileURLToPath(new URL('./examples/tint.effect.json', import.meta.url));

await withSignals(async (interrupt: AbortSignal) => {
  const signal = AbortSignal.any([interrupt, AbortSignal.timeout(timeout)]);
  const parent = fs.realpathSync(os.tmpdir());
  const scratch = fs.mkdtempSync(path.join(parent, 'urivf-wgsl-test-'));
  let browser: Browser | undefined;
  const closeBrowser = () => void browser?.close().catch(() => {});
  signal.addEventListener('abort', closeBrowser, { once: true });
  try {
    const output = path.join(scratch, 'Tint');
    const invoke = (...args: string[]) => capture(process.execPath, [cli, ...args], { timeout });
    assert.match(invoke('validate', shader, definition), /Validated Tint/);
    invoke('compile', shader, definition, output);
    const read = (file: string) => fs.readFileSync(path.join(output, file), 'utf8');
    const manifest = read('manifest.json');
    invoke('compile', shader, definition, output);
    assert.equal(read('manifest.json'), manifest);

    const invalid = path.join(scratch, 'invalid.wgsl');
    fs.writeFileSync(invalid, '@fragment fn \n');
    assert.throws(() => invoke('compile', invalid, definition, output), /invalid\.wgsl:2:1/);
    assert.equal(read('manifest.json'), manifest);

    const bindings: Webgl2Bindings = JSON.parse(read('webgl2-bindings.json'));
    const params = bindings.uniforms.find((block) => block.binding.group === 1);
    assert.ok(params);
    assert.deepEqual(
      params.layout.members.map(({ name, offset, wgslOffset }) => [name, offset, wgslOffset]),
      [
        ['channels', 0, 0],
        ['gain', 32, 16],
      ],
    );
    const channels = params.layout.members[0]?.layout;
    assert.ok(channels?.kind === 'matrix');
    assert.equal(channels.wgslStride, 8);
    assert.equal(channels.stride, 16);
    assert.deepEqual(bindings.samplers[0]?.sampler, { group: 0, binding: 1 });

    browser = await chromium.launch({ channel: 'chrome', timeout });
    signal.throwIfAborted();
    const page = await browser.newPage();
    const draw = (fragment: string) =>
      page.evaluate(
        ({ vertex, fragment, bindings }) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 2;
          const gl = canvas.getContext('webgl2', { antialias: false });
          if (!gl) throw new Error('WebGL2 context unavailable');
          const program = gl.createProgram();
          if (!program) throw new Error('Could not allocate a WebGL2 program');
          for (const [type, source] of [
            [gl.VERTEX_SHADER, vertex],
            [gl.FRAGMENT_SHADER, fragment],
          ] as const) {
            const stage = gl.createShader(type);
            if (!stage) throw new Error('Could not allocate a WebGL2 shader');
            gl.shaderSource(stage, source);
            gl.compileShader(stage);
            if (!gl.getShaderParameter(stage, gl.COMPILE_STATUS)) {
              throw new Error(gl.getShaderInfoLog(stage) ?? 'WebGL2 shader compilation failed');
            }
            gl.attachShader(program, stage);
          }
          gl.linkProgram(program);
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(gl.getProgramInfoLog(program) ?? 'WebGL2 program link failed');
          }
          gl.useProgram(program);
          gl.bindVertexArray(gl.createVertexArray());
          gl.disable(gl.DITHER);

          const [sampler] = bindings.samplers;
          if (!sampler) throw new Error('Sampler metadata missing');
          const location = gl.getUniformLocation(program, sampler.name);
          if (location === null) throw new Error('Missing sampler ' + sampler.name);
          gl.activeTexture(gl.TEXTURE0 + sampler.textureUnit);
          gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          const pixels = new Uint8Array([
            200, 100, 80, 255, 40, 160, 120, 128, 120, 60, 40, 192, 240, 200, 160, 64,
          ]);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          gl.uniform1i(location, sampler.textureUnit);

          for (const block of bindings.uniforms) {
            const index = gl.getUniformBlockIndex(program, block.name);
            const size: unknown = gl.getActiveUniformBlockParameter(
              program,
              index,
              gl.UNIFORM_BLOCK_DATA_SIZE,
            );
            if (index === gl.INVALID_INDEX || size !== block.layout.size) {
              throw new Error('Uniform block size or name differs from metadata for ' + block.name);
            }
            const data = new DataView(new ArrayBuffer(size));
            const members = new Map(block.layout.members.map((member) => [member.name, member]));
            if (block.binding.group === 0) {
              const scale = members.get('scale');
              if (!scale) throw new Error('Frame scale metadata missing');
              data.setFloat32(scale.offset, 0.5, true);
            } else {
              const channels = members.get('channels');
              const gain = members.get('gain');
              if (channels?.layout.kind !== 'matrix' || !gain) {
                throw new Error('Tint uniform metadata missing');
              }
              const { offset, layout } = channels;
              data.setFloat32(offset + 4, 1, true);
              data.setFloat32(offset + layout.stride, 0.5, true);
              data.setFloat32(gain.offset, 0.5, true);
            }
            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
            gl.bufferData(gl.UNIFORM_BUFFER, data, gl.STATIC_DRAW);
            gl.uniformBlockBinding(program, index, block.slot);
            gl.bindBufferBase(gl.UNIFORM_BUFFER, block.slot, buffer);
          }
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          pixels.fill(0);
          gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return {
            error: gl.getError(),
            pixels: [...pixels],
            version: gl.getParameter(gl.VERSION),
          };
        },
        { vertex: read('vertex.glsl'), fragment, bindings },
      );
    const result = await draw(read('fragment.glsl'));
    assert.equal(result.error, 0);
    assert.deepEqual(
      result.pixels,
      [50, 200, 20, 255, 80, 40, 30, 128, 30, 120, 10, 192, 100, 240, 40, 64],
    );

    // Schema 2 shortens the translation. Chrome must compile it to the same program.
    const short = path.join(scratch, 'Short');
    fs.copyFileSync(shader, path.join(scratch, 'tint.wgsl'));
    fs.writeFileSync(
      path.join(scratch, 'tint.effect.json'),
      JSON.stringify({
        schema: 2,
        source: 'tint.wgsl',
        assetId: 'Tint',
        entryPoint: 'shade',
        requiredBackends: ['webgl2-fragment', 'webgpu-fragment'],
      }),
    );
    invoke(
      'compile',
      path.join(scratch, 'tint.wgsl'),
      path.join(scratch, 'tint.effect.json'),
      short,
    );
    const compact = fs.readFileSync(path.join(short, 'fragment.glsl'), 'utf8');
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(short, 'webgl2-bindings.json'), 'utf8')),
      bindings,
    );
    assert.ok(compact.length < read('fragment.glsl').length);
    assert.deepEqual(await draw(compact), result);
    console.log(
      'Chrome ' +
        browser.version() +
        ' · ' +
        result.version +
        ' · 4 pixels matched, also from the ' +
        compact.length +
        ' characters of schema 2',
    );
  } finally {
    signal.removeEventListener('abort', closeBrowser);
    try {
      await browser?.close();
    } finally {
      removeDirectory(scratch, parent);
    }
  }
});
