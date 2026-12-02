// SPDX-License-Identifier: BSD-3-Clause
import type {
  CanvasKit,
  Image,
  MallocObj,
  Paragraph,
  PictureRecorder,
  SkPicture,
  Surface,
} from 'canvaskit-wasm';
import type { PaintFrame } from '@urivf/core/ui/types';
import { resourceKey } from '@urivf/core/ui/frame';
import type { BlendMode, PaintSnapshot } from '@urivf/core/ui/paint';
import { applyPaintEffects } from './paint-effects.ts';
import type { createRuntimeShaderCache } from './paint-effects.ts';
import { createEnginePath } from './path.ts';
import { drawSceneEffect, drawSceneLayer, isSceneEffect } from './scene-effects.ts';
import type { RenderWebGL2Backdrop } from './scene-effects.ts';

export interface WebParagraphDrawing {
  readonly paragraph: Paragraph;
  readonly hyphens: readonly { paragraph: Paragraph; x: number; y: number }[] | undefined;
}

interface ReplayResources {
  image(key: string): Image | undefined;
  paragraph(key: string): WebParagraphDrawing | undefined;
  picture(key: string): SkPicture;
  scenePicture?(key: string): PaintFrame | undefined;
}

type Command = PaintFrame['commands'][number];
interface LayerSpan {
  readonly end: number;
  readonly readsBackdrop: boolean;
}
interface PreparedReplay {
  readonly commands: readonly Command[];
  readonly paint: import('canvaskit-wasm').Paint | undefined;
  readonly imageRefs: ReadonlyMap<Command, Image> | undefined;
  readonly paragraphRefs: ReadonlyMap<Command, WebParagraphDrawing> | undefined;
  readonly pictureRefs: ReadonlyMap<Command, SkPicture> | undefined;
  readonly scenePictures: ReadonlyMap<Command, PaintFrame> | undefined;
  readonly styles: ReadonlyMap<Command, import('canvaskit-wasm').Paint> | undefined;
  readonly backdrops: ReadonlyMap<Command, import('canvaskit-wasm').ImageFilter | null> | undefined;
  readonly readsBackdrop: boolean;
  layers?: ReadonlyMap<number, LayerSpan>;
}

function sceneLayers(
  commands: readonly Command[],
  pictures: ReadonlyMap<Command, PaintFrame> | undefined,
): ReadonlyMap<number, LayerSpan> {
  const layers = new Map<number, LayerSpan>();
  const scopes: { start: number; readsBackdrop: boolean }[] = [];
  for (let index = 0; index < commands.length; index++) {
    const command = commands[index]!;
    const parent = scopes.at(-1);
    if (
      parent &&
      ((command.op === 'saveBackdropFilter' && isSceneEffect(command.paint.imageFilter)) ||
        pictures?.has(command))
    )
      parent.readsBackdrop = true;
    switch (command.op) {
      case 'save':
      case 'saveLayer':
      case 'saveBackdropFilter':
        scopes.push({ start: index, readsBackdrop: false });
        break;
      case 'restore': {
        const scope = scopes.pop();
        if (!scope) break;
        if (commands[scope.start]!.op !== 'save')
          layers.set(scope.start, { end: index, readsBackdrop: scope.readsBackdrop });
        if (scope.readsBackdrop && scopes.length) scopes.at(-1)!.readsBackdrop = true;
        break;
      }
    }
  }
  return layers;
}

export class WebSkiaReplay {
  private fourFloats: MallocObj | undefined;
  private roundedRect: MallocObj | undefined;
  constructor(
    private readonly ck: CanvasKit,
    private readonly resources: ReplayResources,
    private readonly runtimePrograms: ReturnType<typeof createRuntimeShaderCache>,
  ) {}
  // CanvasKit consumes these arguments synchronously, including during picture recording.
  // Ask the allocation for its current view each time because Wasm memory can grow.
  private four(a: number, b: number, c: number, d: number): Float32Array {
    const values = (this.fourFloats ??= this.ck.Malloc(
      Float32Array,
      4,
    )).toTypedArray() as Float32Array;
    values[0] = a;
    values[1] = b;
    values[2] = c;
    values[3] = d;
    return values;
  }
  beginRecording(
    recorder: PictureRecorder,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ) {
    return recorder.beginRecording(this.four(left, top, right, bottom), false);
  }
  private rect(value: { x: number; y: number; width: number; height: number }) {
    return this.four(value.x, value.y, value.x + value.width, value.y + value.height);
  }
  private rrect(command: Extract<Command, { op: 'rrect' | 'drawRRect' | 'clipRRect' }>) {
    const values = (this.roundedRect ??= this.ck.Malloc(
      Float32Array,
      12,
    )).toTypedArray() as Float32Array;
    if ('rrect' in command) values.set(command.rrect.values);
    else {
      const { x, y, width, height } = command.rect;
      values[0] = x;
      values[1] = y;
      values[2] = x + width;
      values[3] = y + height;
      values.fill(command.radius, 4);
    }
    return values;
  }
  dispose(): void {
    if (this.fourFloats) this.ck.Free(this.fourFloats);
    if (this.roundedRect) this.ck.Free(this.roundedRect);
    this.fourFloats = this.roundedRect = undefined;
  }
  configurePaint(
    paint: import('canvaskit-wasm').Paint,
    value: PaintSnapshot,
    own: <T extends { delete(): void }>(value: T) => T,
  ) {
    const mode = (value.blendMode[0]!.toUpperCase() +
      value.blendMode.slice(1)) as Capitalize<BlendMode>;
    paint.setColorInt(value.color);
    paint.setAntiAlias(value.isAntiAlias);
    paint.setStyle(value.style === 'stroke' ? this.ck.PaintStyle.Stroke : this.ck.PaintStyle.Fill);
    paint.setStrokeWidth(value.strokeWidth);
    paint.setStrokeMiter(value.strokeMiterLimit);
    paint.setStrokeCap(
      this.ck.StrokeCap[
        value.strokeCap === 'butt' ? 'Butt' : value.strokeCap === 'round' ? 'Round' : 'Square'
      ],
    );
    paint.setStrokeJoin(
      this.ck.StrokeJoin[
        value.strokeJoin === 'miter' ? 'Miter' : value.strokeJoin === 'round' ? 'Round' : 'Bevel'
      ],
    );
    paint.setBlendMode(this.ck.BlendMode[mode]);
    return applyPaintEffects(
      this.ck,
      paint,
      value,
      own,
      (key) => {
        const image = this.resources.image(key);
        if (!image) throw new Error('Web shader image retired');
        return image;
      },
      this.runtimePrograms,
    );
  }
  draw(
    canvas: import('canvaskit-wasm').Canvas,
    frame: PaintFrame,
    scale = 1,
    commands = frame.commands,
    surface?: Surface,
    layerDepth = 0,
    webGL2Backdrop?: RenderWebGL2Backdrop,
  ): void {
    const errors: unknown[] = [],
      owned: { delete(): void }[] = [];
    let paint: import('canvaskit-wasm').Paint | undefined,
      imageRefs: Map<Command, Image> | undefined,
      paragraphRefs: Map<Command, WebParagraphDrawing> | undefined,
      pictureRefs: Map<Command, SkPicture> | undefined,
      scenePictures: Map<Command, PaintFrame> | undefined,
      styles: Map<Command, import('canvaskit-wasm').Paint> | undefined,
      backdrops: Map<Command, import('canvaskit-wasm').ImageFilter | null> | undefined;
    let readsBackdrop = false;
    const own = <T extends { delete(): void }>(value: T): T => {
      owned.push(value);
      return value;
    };
    try {
      // Scrolling usually replays retained pictures and transforms. Only
      // prepare temporary paints and lookup tables for commands that use them.
      for (const command of commands) {
        if (!paint && (command.op === 'rect' || command.op === 'rrect' || command.op === 'image')) {
          paint = own(new this.ck.Paint());
          paint.setAntiAlias(true);
        }
        if ('paint' in command) {
          const value = own(new this.ck.Paint());
          const filter = this.configurePaint(value, command.paint, own);
          if (command.op === 'saveBackdropFilter') {
            readsBackdrop ||= isSceneEffect(command.paint.imageFilter);
            (backdrops ??= new Map()).set(command, filter);
            value.setImageFilter(null);
          }
          (styles ??= new Map()).set(command, value);
        }
      }
      for (const command of commands)
        if ('resource' in command) {
          if (command.op === 'drawPicture') {
            const key = resourceKey(command.resource);
            const scene = this.resources.scenePicture?.(key);
            if (scene) (scenePictures ??= new Map()).set(command, scene);
            else (pictureRefs ??= new Map()).set(command, this.resources.picture(key));
          } else if (command.op === 'paragraph') {
            const value = this.resources.paragraph(resourceKey(command.resource));
            if (!value) throw new Error('Web paragraph retired');
            (paragraphRefs ??= new Map()).set(command, value);
          } else {
            const value = this.resources.image(resourceKey(command.resource));
            if (!value) throw new Error('Web image retired');
            (imageRefs ??= new Map()).set(command, value);
          }
        }
      this.drawRange(
        canvas,
        {
          commands,
          paint,
          imageRefs,
          paragraphRefs,
          pictureRefs,
          scenePictures,
          styles,
          backdrops,
          readsBackdrop,
        },
        0,
        commands.length,
        surface,
        scale,
        layerDepth,
        webGL2Backdrop,
      );
    } catch (error) {
      errors.push(error);
    } finally {
      for (let index = owned.length - 1; index >= 0; index--)
        try {
          owned[index]!.delete();
        } catch (error) {
          errors.push(error);
        }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length)
      throw new AggregateError(errors, 'Web paint replay/temporary disposal failed');
  }
  private drawRange(
    canvas: import('canvaskit-wasm').Canvas,
    replay: PreparedReplay,
    start: number,
    end: number,
    surface?: Surface,
    scale = 1,
    layerDepth = 0,
    webGL2Backdrop?: RenderWebGL2Backdrop,
  ): void {
    const {
      commands,
      paint,
      imageRefs,
      paragraphRefs,
      pictureRefs,
      scenePictures,
      styles,
      backdrops,
      readsBackdrop,
    } = replay;
    const saveCount = canvas.getSaveCount(),
      errors: unknown[] = [],
      paths: { delete(): void }[] = [];
    try {
      canvas.save();
      if (scale !== 1) canvas.scale(scale, scale);
      const saves: boolean[] = [];
      for (let index = start; index < end; index++) {
        const command = commands[index]!;
        const styled = ('paint' in command ? styles!.get(command) : undefined)!;
        switch (command.op) {
          case 'drawPicture': {
            const scene = scenePictures?.get(command);
            if (scene)
              this.draw(canvas, scene, 1, scene.commands, surface, layerDepth, webGL2Backdrop);
            else canvas.drawPicture(pictureRefs!.get(command)!);
            break;
          }
          case 'clear':
            canvas.clear(
              this.four(
                ((command.color >>> 16) & 255) / 255,
                ((command.color >>> 8) & 255) / 255,
                (command.color & 255) / 255,
                (command.color >>> 24) / 255,
              ),
            );
            break;
          case 'save':
            canvas.save();
            saves.push(false);
            break;
          case 'restore':
            canvas.restore();
            if (saves.pop()) layerDepth--;
            break;
          case 'transform': {
            if (command.matrix.length === 16)
              canvas.concat(
                command.matrix.map(
                  (_, index) => command.matrix[(index % 4) * 4 + Math.floor(index / 4)]!,
                ),
              );
            else {
              const [a, b, c, d, x, y] = command.matrix as readonly [
                number,
                number,
                number,
                number,
                number,
                number,
              ];
              if (a === 1 && b === 0 && c === 0 && d === 1) canvas.translate(x, y);
              else canvas.concat([a, c, x, b, d, y, 0, 0, 1]);
            }
            break;
          }
          case 'clip':
            canvas.clipRect(this.rect(command.rect), this.ck.ClipOp.Intersect, true);
            break;
          case 'rect':
          case 'rrect': {
            const solid = paint!;
            solid.setColorInt(command.color);
            if (command.op === 'rect') {
              const { x, y, width, height } = command.rect;
              canvas.drawRect4f(x, y, x + width, y + height, solid);
            } else canvas.drawRRect(this.rrect(command), solid);
            break;
          }
          case 'image': {
            const image = imageRefs!.get(command)!,
              solid = paint!;
            solid.setColorInt(0xff000000);
            const { x, y, width, height } = command.rect;
            canvas.drawImageRect(
              image,
              this.ck.XYWHRect(0, 0, image.width(), image.height()),
              this.ck.XYWHRect(x, y, width, height),
              solid,
            );
            break;
          }
          case 'drawImageRect':
          case 'drawImageNine': {
            const image = imageRefs!.get(command)!;
            // CanvasKit 0.42 image-rect wrappers read their own two fixed heap slots.
            const quality = command.paint.filterQuality ?? 'none';
            const src = command.op === 'drawImageRect' ? command.src : command.center;
            const source = this.ck.XYWHRect(src.x, src.y, src.width, src.height);
            const { x, y, width, height } = command.dst;
            const dst = this.ck.XYWHRect(x, y, width, height);
            if (command.op === 'drawImageNine')
              canvas.drawImageNine(
                image,
                Int32Array.from(source),
                dst,
                quality === 'none' ? this.ck.FilterMode.Nearest : this.ck.FilterMode.Linear,
                styled,
              );
            else if (quality === 'high')
              canvas.drawImageRectCubic(image, source, dst, 1 / 3, 1 / 3, styled);
            else
              canvas.drawImageRectOptions(
                image,
                source,
                dst,
                quality === 'none' ? this.ck.FilterMode.Nearest : this.ck.FilterMode.Linear,
                quality === 'medium' ? this.ck.MipmapMode.Linear : this.ck.MipmapMode.None,
                styled,
              );
            break;
          }
          case 'paragraph': {
            const drawing = paragraphRefs!.get(command)!;
            canvas.drawParagraph(drawing.paragraph, command.x, command.y);
            if (drawing.hyphens)
              for (const hyphen of drawing.hyphens)
                canvas.drawParagraph(hyphen.paragraph, command.x + hyphen.x, command.y + hyphen.y);
            break;
          }
          case 'drawRect':
          case 'drawOval':
            if (command.op === 'drawRect') {
              const { x, y, width, height } = command.rect;
              canvas.drawRect4f(x, y, x + width, y + height, styled);
            } else canvas.drawOval(this.rect(command.rect), styled);
            break;
          case 'drawRRect':
            canvas.drawRRect(this.rrect(command), styled);
            break;
          case 'drawLine':
            canvas.drawLine(command.from.x, command.from.y, command.to.x, command.to.y, styled);
            break;
          case 'saveBackdropFilter':
            if (surface && layerDepth === 0 && isSceneEffect(command.paint.imageFilter)) {
              drawSceneEffect(
                this.ck,
                this.runtimePrograms,
                command.paint.imageFilter!,
                styled,
                canvas,
                surface,
                undefined,
                webGL2Backdrop,
              );
              canvas.save();
              saves.push(false);
              break;
            }
            canvas.saveLayer(styled, null, backdrops?.get(command) ?? null);
            saves.push(true);
            layerDepth++;
            break;
          case 'saveLayer': {
            const filter = command.paint.imageFilter;
            const effect = isSceneEffect(filter);
            if (surface && (effect || readsBackdrop || scenePictures)) {
              const span = (replay.layers ??= sceneLayers(commands, scenePictures)).get(index);
              if (!span && effect) throw new Error('Runtime effect layer has no matching restore');
              if (span && (effect || (span.readsBackdrop && layerDepth === 0))) {
                const drawChild = (child: import('canvaskit-wasm').Canvas, target: Surface) =>
                  this.drawRange(child, replay, index + 1, span.end, target);
                const drawn = effect
                  ? drawSceneEffect(
                      this.ck,
                      this.runtimePrograms,
                      filter!,
                      styled,
                      canvas,
                      surface,
                      drawChild,
                    )
                  : drawSceneLayer(this.ck, styled, canvas, surface, drawChild);
                if (drawn) {
                  index = span.end;
                  break;
                }
              }
            }
            canvas.saveLayer(styled, command.bounds ? this.rect(command.bounds) : null);
            saves.push(true);
            layerDepth++;
            break;
          }
          case 'clipRect':
          case 'clipRRect': {
            const op =
              command.clipOp === 'intersect' ? this.ck.ClipOp.Intersect : this.ck.ClipOp.Difference;
            if (command.op === 'clipRect')
              canvas.clipRect(this.rect(command.rect), op, command.doAntiAlias);
            else canvas.clipRRect(this.rrect(command), op, command.doAntiAlias);
            break;
          }
          case 'drawShadow': {
            // Flutter DlSkCanvasDispatcher::DrawShadow at the pinned engine revision.
            const path = createEnginePath(this.ck, command.path),
              color = command.color,
              alpha = color >>> 24;
            paths.push(path);
            const rgb = [(color >>> 16) & 255, (color >>> 8) & 255, color & 255] as const;
            const tonal = this.ck.computeTonalColors({
              ambient: this.ck.Color(...rgb, Math.trunc(Math.fround(0.039) * alpha) / 255),
              spot: this.ck.Color(...rgb, Math.trunc(0.25 * alpha) / 255),
            });
            canvas.drawShadow(
              path,
              [
                0,
                0,
                Math.fround(Math.fround(command.devicePixelRatio) * Math.fround(command.elevation)),
              ],
              [0, -1, 1],
              Math.fround(800 / 600),
              tonal.ambient,
              tonal.spot,
              4 | (command.transparentOccluder ? 1 : 0),
            );
            break;
          }
          case 'drawPaint':
            canvas.drawPaint(styled);
            break;
          case 'drawPath':
          case 'clipPath': {
            const path = createEnginePath(this.ck, command.path);
            paths.push(path);
            if (command.op === 'drawPath') {
              canvas.drawPath(path, styled);
            } else
              canvas.clipPath(
                path,
                command.clipOp === 'intersect'
                  ? this.ck.ClipOp.Intersect
                  : this.ck.ClipOp.Difference,
                command.doAntiAlias,
              );
            break;
          }
          default:
            throw new Error(
              'Unsupported Web paint command: ' + String((command as { op: string }).op),
            );
        }
      }
    } catch (error) {
      errors.push(error);
    } finally {
      try {
        canvas.restoreToCount(saveCount);
      } catch (error) {
        errors.push(error);
      }
      for (let index = paths.length - 1; index >= 0; index--)
        try {
          paths[index]!.delete();
        } catch (error) {
          errors.push(error);
        }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length)
      throw new AggregateError(errors, 'Web paint replay/temporary disposal failed');
  }
}
