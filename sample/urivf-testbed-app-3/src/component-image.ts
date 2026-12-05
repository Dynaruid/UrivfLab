// SPDX-License-Identifier: BSD-3-Clause
// Adapted from the Image demo in DorotiTestbedApp. See LICENSE.flutter.
import { ValueKey } from '@urivf/core/foundation/key';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import {
  type AssetBundleImageKey,
  ExactAssetImage,
  type ImageDecoderCallback,
  type ImageProvider,
  NetworkImage,
  ResizeImage,
} from '@urivf/core/framework/painting/image-provider';
import { MultiFrameImageStreamCompleter } from '@urivf/core/framework/painting/image-stream';
import { MediaQuery } from '@urivf/core/framework/widgets/app-data';
import {
  Center,
  Column,
  DecoratedBox,
  Padding,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { ClipRRect } from '@urivf/core/framework/widgets/clip';
import {
  State,
  StatefulWidget,
  type BuildContext,
  type Widget,
} from '@urivf/core/framework/widgets/framework';
import { createLocalImageConfiguration, Image } from '@urivf/core/framework/widgets/image';
import { LayoutBuilder } from '@urivf/core/framework/widgets/layout-builder';
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import * as M from '@urivf/material/widgets';
import { imageColorSource, sampleImage } from './image-palette.ts';

const imageUrl = 'https://plus.unsplash.com/premium_photo-1734210255965-0a721514a34e';
const photoHeight = 240;
const localPhotoWidth = 960;

class SamplePhoto extends ExactAssetImage {
  override loadImage(key: AssetBundleImageKey, decode: ImageDecoderCallback) {
    // All display sizes and the palette share the same immutable encoded asset.
    const bytes = key.bundle.loadStructuredBinaryData(key.name, (data) => data);
    return new MultiFrameImageStreamCompleter({
      codec: bytes.then((data) => decode(data)),
      scale: key.scale,
      debugLabel: key.name,
      imageService: decode.owner,
    });
  }
}
const localPhoto = new SamplePhoto(sampleImage);

export class ComponentImage extends StatefulWidget {
  override createState() {
    return new ComponentImageState();
  }
}

class ComponentImageState extends State<ComponentImage> {
  private source = 'Local asset';
  private cover = false;
  private revision = 0;
  private reload = 0;
  private loading = false;
  private message: string | null = null;
  private palettes: readonly [M.ColorScheme, M.ColorScheme] | null = null;

  private provider() {
    return this.source === 'Image URL' ? new NetworkImage(imageUrl) : localPhoto;
  }

  private previewProvider(width: number, dpr: number): ImageProvider {
    // Both source photographs have a 2:3 aspect ratio. Cover needs the full width before cropping.
    const widthAtCardHeight = (photoHeight * 2) / 3;
    const paintedWidth = this.cover
      ? Math.max(width, widthAtCardHeight)
      : Math.min(width, widthAtCardHeight);
    const remote = this.source === 'Image URL';
    const pixels = Math.min(
      remote ? 4000 : localPhotoWidth,
      Math.max(1, Math.ceil((paintedWidth * dpr) / 32) * 32),
    );
    if (remote) return new NetworkImage(`${imageUrl}?w=${pixels}`);
    return pixels === localPhotoWidth ? localPhoto : new ResizeImage(localPhoto, { width: pixels });
  }

  private async retry(context: BuildContext, provider: ImageProvider) {
    const revision = this.revision;
    try {
      const configuration = createLocalImageConfiguration(context);
      if (this.source === 'Local asset') {
        const key = localPhoto.obtainKey(configuration);
        key.bundle.evict(key.name);
      }
      await provider.evict({ configuration });
      if (this.mounted && revision === this.revision)
        this.setState(() => {
          this.reload++;
          this.message = null;
        });
    } catch {
      if (this.mounted && revision === this.revision)
        this.setState(() => {
          this.message = 'Could not reload the image';
        });
    }
  }

  private async extract(context: BuildContext) {
    const revision = ++this.revision;
    this.setState(() => {
      this.loading = true;
      this.message = null;
      this.palettes = null;
    });
    try {
      const seedColor = await M.ColorScheme.seedColorFromImageProvider(
        imageColorSource(context, this.provider()),
      );
      if (this.mounted && revision === this.revision)
        this.setState(() => {
          this.palettes = [
            M.ColorScheme.fromSeed({ seedColor }),
            M.ColorScheme.fromSeed({ seedColor, brightness: 'dark' }),
          ];
        });
    } catch {
      if (this.mounted && revision === this.revision)
        this.setState(() => {
          this.message = 'Could not extract colors. Check the image and try again.';
        });
    } finally {
      if (this.mounted && revision === this.revision)
        this.setState(() => {
          this.loading = false;
        });
    }
  }

  override build(context: BuildContext): Widget {
    const { textTheme, colorScheme } = M.Theme.of(context);
    const local = this.source === 'Local asset';
    return new M.Card({
      child: new Padding(
        EdgeInsets.all(16),
        new Column(
          [
            new Text('Image demo', { style: textTheme.titleLarge ?? undefined }),
            new SizedBox(undefined, 12),
            new M.SegmentedButton({
              segments: ['Local asset', 'Image URL'].map(
                (value) => new M.ButtonSegment({ value, label: new Text(value) }),
              ),
              selected: new Set([this.source]),
              onSelectionChanged: (values) =>
                this.setState(() => {
                  this.source = [...values][0]!;
                  this.revision++;
                  this.palettes = this.message = null;
                  this.loading = false;
                }),
            }),
            new SizedBox(undefined, 12),
            new Text(local ? 'Mae Mu · Unsplash' : 'Unsplash · remote image'),
            new SizedBox(undefined, 8),
            new ClipRRect(
              new SizedBox(
                Infinity,
                photoHeight,
                new DecoratedBox(
                  new LayoutBuilder((ctx, constraints) =>
                    this.photo(
                      this.previewProvider(
                        constraints.maxWidth,
                        MediaQuery.devicePixelRatioOf(ctx),
                      ),
                    ),
                  ),
                  colorScheme.surfaceContainerHighest,
                ),
              ),
              { borderRadius: 12 },
            ),
            new SizedBox(undefined, 12),
            new Wrap(
              [
                new M.ChoiceChip({
                  label: new Text('Contain'),
                  selected: !this.cover,
                  onSelected: () =>
                    this.setState(() => {
                      this.cover = false;
                    }),
                }),
                new M.ChoiceChip({
                  label: new Text('Cover'),
                  selected: this.cover,
                  onSelected: () =>
                    this.setState(() => {
                      this.cover = true;
                    }),
                }),
                M.FilledButton.tonal({
                  child: new Text(this.loading ? 'Extracting…' : 'Extract colors'),
                  onPressed: this.loading
                    ? null
                    : () => {
                        void this.extract(context);
                      },
                }),
              ],
              { spacing: 8, runSpacing: 8, crossAxisAlignment: 'center' },
            ),
            ...(this.message ? [new SizedBox(undefined, 12), new Text(this.message)] : []),
            ...(this.palettes
              ? [
                  new SizedBox(undefined, 16),
                  this.preview(context, 'Light palette', this.palettes[0]),
                  new SizedBox(undefined, 12),
                  this.preview(context, 'Dark palette', this.palettes[1]),
                ]
              : []),
          ],
          { mainSize: 'min', crossAlign: 'start' },
        ),
      ),
    });
  }

  private photo(provider: ImageProvider): Widget {
    return new Image(provider, {
      key: new ValueKey(`${this.source}/${this.reload}`),
      fit: this.cover ? 'cover' : 'contain',
      semanticLabel:
        this.source === 'Local asset'
          ? 'Local Unsplash photo by Mae Mu'
          : 'Photo loaded from the Unsplash image URL',
      frameBuilder: (_context, child, frame) =>
        frame === null ? new Center(new Text('Loading image…')) : child,
      errorBuilder: (context) =>
        new Center(
          new Column(
            [
              new Text('Image could not be loaded.'),
              new M.TextButton({
                child: new Text('Retry image'),
                onPressed: () => {
                  void this.retry(context, provider);
                },
              }),
            ],
            { mainSize: 'min' },
          ),
        ),
    });
  }

  private preview(context: BuildContext, title: string, scheme: M.ColorScheme): Widget {
    return new Column(
      [
        new Text(title, { style: M.Theme.of(context).textTheme.titleSmall ?? undefined }),
        new Wrap(
          [
            ['Primary', scheme.primary, scheme.onPrimary],
            ['Secondary', scheme.secondary, scheme.onSecondary],
            ['Tertiary', scheme.tertiary, scheme.onTertiary],
          ].map(
            ([label, fill, on]) =>
              new SizedBox(
                108,
                undefined,
                new DecoratedBox(
                  new Padding(
                    EdgeInsets.all(10),
                    new Text(
                      `${label}\n#${(Number(fill) & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`,
                      { color: Number(on) },
                    ),
                  ),
                  Number(fill),
                  8,
                ),
              ),
          ),
          { spacing: 8, runSpacing: 8 },
        ),
      ],
      { mainSize: 'min', crossAlign: 'start', spacing: 8 },
    );
  }
}
