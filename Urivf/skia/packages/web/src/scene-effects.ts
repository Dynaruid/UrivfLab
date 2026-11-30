// SPDX-License-Identifier: BSD-3-Clause
import type { Canvas, CanvasKit, Image, Paint, RuntimeEffect, Surface } from 'canvaskit-wasm';
import { boundedBlur } from '@urivf/core/ui/image-filter';
import type { PaintFrame, Rect } from '@urivf/core/ui/types';
import type { ImageFilterSnapshot, RuntimeFilterSnapshot } from '@urivf/core/ui/paint-effects-data';
import type { RuntimeProgramCache } from '@urivf/core/hosting/runtime-program-cache';
import { createVariableBlurShader } from './variable-blur.ts';

type Command = PaintFrame['commands'][number];
const backdropMix = `
uniform shader original;
uniform shader filtered;
uniform float opacity;
half4 main(float2 point) {
  return mix(original.eval(point), filtered.eval(point), half(opacity));
}`;
export function isSceneEffect(filter: ImageFilterSnapshot | null | undefined): boolean {
  return (
    filter?.kind === 'runtimeFilter' ||
    filter?.kind === 'variableBlur' ||
    (filter?.kind === 'blur' && filter.bounds !== null)
  );
}

export function needsSceneSurface(
  commands: readonly Command[],
  hasScenePicture: (command: Extract<Command, { op: 'drawPicture' }>) => boolean,
): boolean {
  return commands.some((command) =>
    command.op === 'drawPicture'
      ? hasScenePicture(command)
      : 'paint' in command && isSceneEffect(command.paint.imageFilter),
  );
}

function extent(ck: CanvasKit, matrix: number[], rect: Rect, padding: number) {
  const x = rect.x - padding,
    y = rect.y - padding;
  const right = rect.x + rect.width + padding,
    bottom = rect.y + rect.height + padding;
  const points = ck.Matrix.mapPoints(matrix, [x, y, right, y, right, bottom, x, bottom]);
  return [
    Math.floor(Math.min(points[0]!, points[2]!, points[4]!, points[6]!)),
    Math.floor(Math.min(points[1]!, points[3]!, points[5]!, points[7]!)),
    Math.ceil(Math.max(points[0]!, points[2]!, points[4]!, points[6]!)),
    Math.ceil(Math.max(points[1]!, points[3]!, points[5]!, points[7]!)),
  ] as const;
}

/** Scene sampling shares the CanvasKit context of the target surface. */
export function drawSceneEffect(
  ck: CanvasKit,
  programs: RuntimeProgramCache<RuntimeEffect>,
  filter: ImageFilterSnapshot,
  styled: Paint,
  canvas: Canvas,
  surface: Surface,
  paintChild?: (canvas: Canvas, surface: Surface) => void,
): boolean {
  const program = (
    filter.kind === 'blur' && filter.bounds
      ? boundedBlur(filter.bounds, filter.sigmaX, filter.sigmaY).snapshot()
      : filter
  ) as RuntimeFilterSnapshot | Extract<ImageFilterSnapshot, { kind: 'variableBlur' }>;
  const matrix = canvas.getTotalMatrix();
  const inverse = ck.Matrix.invert(matrix);
  if (!inverse) return false;
  const visible = extent(ck, matrix, program.bounds, 0);
  const clip = canvas.getDeviceClipBounds();
  if (
    visible[2] <= clip[0]! ||
    visible[0] >= clip[2]! ||
    visible[3] <= clip[1]! ||
    visible[1] >= clip[3]!
  )
    return true;
  const padding =
    program.kind === 'variableBlur'
      ? 3 * Math.max(program.startSigma, program.endSigma)
      : program.samplingRadius;
  const expanded = extent(ck, matrix, program.bounds, padding);
  const left = Math.max(0, expanded[0]),
    top = Math.max(0, expanded[1]),
    right = Math.min(surface.width(), expanded[2]),
    bottom = Math.min(surface.height(), expanded[3]);
  const width = right - left,
    height = bottom - top;
  if (
    !Number.isFinite(width * height) ||
    width <= 0 ||
    height <= 0 ||
    width * height > 4 * 1024 * 1024
  )
    return false;
  let child: Surface | undefined;
  let image: Image | undefined;
  try {
    if (paintChild) {
      child = surface.makeSurface({
        width,
        height,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Premul,
        colorSpace: ck.ColorSpace.SRGB,
      });
      if (!child) return false;
      const childCanvas = child.getCanvas();
      childCanvas.clear(ck.TRANSPARENT);
      childCanvas.concat(ck.Matrix.multiply(ck.Matrix.translated(-left, -top), matrix));
      paintChild(childCanvas, child);
      image = child.makeImageSnapshot();
    } else {
      image = surface.makeImageSnapshot(Int32Array.of(left, top, right, bottom));
    }
    if (!image) return false;
    const local = ck.Matrix.multiply(inverse, ck.Matrix.translated(left, top));
    const input = image.makeShaderOptions(
      ck.TileMode.Decal,
      ck.TileMode.Decal,
      ck.FilterMode.Linear,
      ck.MipmapMode.None,
      local,
    );
    if (!input) return false;
    try {
      let shader;
      if (program.kind === 'variableBlur') {
        shader = createVariableBlurShader(ck, programs, surface, image, local, program);
      } else {
        const effect = programs.get(program.source);
        if (effect.getUniformFloatCount() !== program.uniforms.length)
          throw new Error(
            `Runtime image filter expects ${effect.getUniformFloatCount()} float values, received ${program.uniforms.length}`,
          );
        shader = effect.makeShaderWithChildren([...program.uniforms], [input]);
      }
      if (!shader) throw new Error('CanvasKit could not bind the runtime filter input');
      try {
        const paint = styled.copy();
        let blended: ReturnType<RuntimeEffect['makeShaderWithChildren']> | undefined;
        try {
          if (!paintChild) {
            const opacity = styled.getColor()[3]!;
            if (opacity < 1) {
              blended = programs
                .get(backdropMix)
                .makeShaderWithChildren([opacity], [input, shader]);
              if (!blended) throw new Error('CanvasKit could not blend the backdrop opacity');
            }
            paint.setAlphaf(1);
            paint.setBlendMode(ck.BlendMode.Src);
          }
          paint.setShader(blended ?? shader);
          const bounds = program.bounds;
          canvas.drawRect(ck.XYWHRect(bounds.x, bounds.y, bounds.width, bounds.height), paint);
        } finally {
          paint.delete();
          blended?.delete();
        }
      } finally {
        shader.delete();
      }
    } finally {
      input.delete();
    }
    return true;
  } finally {
    image?.delete();
    child?.delete();
  }
}
