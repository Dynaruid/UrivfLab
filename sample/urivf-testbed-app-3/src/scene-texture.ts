// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import {
  ClipRect,
  Column,
  Padding,
  Positioned,
  SizedBox,
  Stack,
  Text,
  Transform,
} from '@urivf/core/framework/widgets/basic';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Texture, TextureRegistry } from '@urivf/core/framework/widgets/texture';
import type { TextureSource } from '@urivf/core/framework/widgets/texture';
import { BrowserTextureFrames } from '@urivf/sdk/texture';
import * as M from '@urivf/material/widgets';

declare global {
  interface Window {
    urivfTestbedTextureProbe?: (read: (() => TextureSource['statistics']) | undefined) => void;
  }
}

const clip = new URL('../assets/texture-pattern.mp4', import.meta.url).href;

export class SceneTextureScreen extends StatefulWidget {
  override createState(): State<SceneTextureScreen> {
    return new SceneTextureState();
  }
}
class SceneTextureState extends State<SceneTextureScreen> {
  private registry: TextureRegistry | undefined;
  private texture: TextureSource | undefined;
  private readonly frames = new BrowserTextureFrames(document);
  private source: 'video' | 'camera' = 'video';
  private video: HTMLVideoElement | undefined;
  private stream: MediaStream | undefined;
  private revision = 0;
  private animation = 0;
  private frozen = false;
  private paused = false;
  private large = false;
  private status = 'Select Play video or Open camera';
  override didChangeDependencies(): void {
    super.didChangeDependencies();
    this.registry = TextureRegistry.maybeOf(this.context);
  }
  private result(status: string): void {
    if (this.mounted)
      this.setState(() => {
        this.status = status;
      });
  }
  private stop(): void {
    ++this.revision;
    cancelAnimationFrame(this.animation);
    this.texture?.dispose();
    this.texture = undefined;
    window.urivfTestbedTextureProbe?.(undefined);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    const video = this.video;
    if (video) {
      video.pause();
      video.srcObject = null;
      video.removeAttribute('src');
      video.load();
    }
    this.video = undefined;
  }
  private async start(source: 'video' | 'camera'): Promise<void> {
    this.stop();
    this.source = source;
    const revision = this.revision;
    const registry = this.registry;
    if (!registry) return this.result('Scene textures are unavailable');
    this.frozen = this.paused = false;
    const video = (this.video = document.createElement('video'));
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    try {
      if (source === 'camera') {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (revision !== this.revision) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        this.stream = stream;
        video.srcObject = stream;
      } else video.src = clip;
      await video.play();
      if (revision !== this.revision) return;
      const texture = (this.texture = registry.create((error) => this.result(String(error))));
      window.urivfTestbedTextureProbe?.(() => texture.statistics);
      let previous = 0;
      let previousMediaTime = -1;
      let previousWidth = 0;
      const draw = (time: number) => {
        if (revision !== this.revision) return;
        const width = this.large ? 640 : 320;
        if (
          !this.frozen &&
          video.readyState >= 2 &&
          time - previous >= 32 &&
          (video.currentTime !== previousMediaTime || width !== previousWidth)
        ) {
          try {
            const height = (width * 9) / 16;
            if (source === 'video' && typeof VideoFrame === 'function') {
              const frame = new VideoFrame(video, {
                timestamp: Math.round(video.currentTime * 1_000_000),
              });
              this.frames.submit(texture, frame, width, height, () => frame.close());
            } else this.frames.submit(texture, video, width, height);
            previous = time;
            previousMediaTime = video.currentTime;
            previousWidth = width;
          } catch (error) {
            this.stop();
            this.result(String(error));
            return;
          }
        }
        this.animation = requestAnimationFrame(draw);
      };
      this.animation = requestAnimationFrame(draw);
      this.result('Compositing ' + source + ' in the Urivf scene');
    } catch (error) {
      if (revision === this.revision) {
        this.stop();
        this.result(String(error));
      }
    }
  }
  override build(): Widget {
    const button = (label: string, onPressed: () => void) =>
      new M.TextButton({ onPressed, child: new Text(label) });
    const texture = this.texture;
    return new M.Scaffold({
      appBar: new M.AppBar({ title: new Text('Scene texture') }),
      body: new SingleBoxScrollView({
        child: new Padding(
          EdgeInsets.all(24),
          new Column(
            [
              button('Play video', () => {
                void this.start('video');
              }),
              ...(typeof navigator.mediaDevices?.getUserMedia === 'function'
                ? [
                    button('Open camera', () => {
                      void this.start('camera');
                    }),
                  ]
                : []),
              ...(texture
                ? [
                    button(this.frozen ? 'Unfreeze' : 'Freeze', () =>
                      this.setState(() => {
                        this.frozen = !this.frozen;
                        texture.setFrozen(this.frozen);
                      }),
                    ),
                    button(this.paused ? 'Resume source' : 'Pause source', () =>
                      this.setState(() => {
                        this.paused = !this.paused;
                        if (this.paused) this.video?.pause();
                        else
                          void this.video
                            ?.play()
                            .catch((error: unknown) => this.result(String(error)));
                      }),
                    ),
                    ...(this.source === 'video'
                      ? [
                          button('Seek +1 second', () => {
                            const video = this.video;
                            if (video && Number.isFinite(video.duration) && video.duration > 0)
                              video.currentTime = (video.currentTime + 1) % video.duration;
                          }),
                        ]
                      : []),
                    button('Resize texture', () =>
                      this.setState(() => {
                        this.large = !this.large;
                      }),
                    ),
                    button('Recreate', () => {
                      void this.start(this.source);
                    }),
                    button('Stop', () => {
                      this.stop();
                      this.result('Source stopped');
                    }),
                    new Semantics({
                      identifier: 'testbed-scene-texture',
                      container: true,
                      label: 'External texture preview',
                      explicitChildNodes: true,
                      child: new ClipRect(
                        new SizedBox(
                          390,
                          190,
                          new Stack([
                            Transform.rotate(
                              new Texture(texture, {
                                width: 375,
                                height: 205,
                                fit: 'cover',
                              }),
                              -0.12,
                            ),
                            new Positioned(new M.Chip({ label: new Text('Scene overlay') }), {
                              top: 12,
                              left: 14,
                            }),
                          ]),
                        ),
                      ),
                    }),
                  ]
                : []),
              new Text(this.status),
            ],
            { crossAlign: 'start', spacing: 8, mainSize: 'min' },
          ),
        ),
      }),
    });
  }
  override dispose(): void {
    this.stop();
    super.dispose();
  }
}
