// SPDX-License-Identifier: BSD-3-Clause
// Adapted from the Image demo in DorotiTestbedApp. See LICENSE.flutter.
import { ValueKey } from '@urivf/core/foundation/key';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { AssetImage, NetworkImage } from '@urivf/core/framework/painting/image-provider';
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
import { Wrap } from '@urivf/core/framework/widgets/wrap';
import * as M from '@urivf/material/widgets';
import { imageColorSource, sampleImage } from './image-palette.ts';

const imageUrl = 'https://plus.unsplash.com/premium_photo-1734210255965-0a721514a34e';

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
    return this.source === 'Image URL' ? new NetworkImage(imageUrl) : new AssetImage(sampleImage);
  }

  private async retry(context: BuildContext) {
    const revision = this.revision;
    try {
      await this.provider().evict({ configuration: createLocalImageConfiguration(context) });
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
                240,
                new DecoratedBox(
                  new Image(this.provider(), {
                    key: new ValueKey(`${this.source}/${this.reload}`),
                    fit: this.cover ? 'cover' : 'contain',
                    semanticLabel: local
                      ? 'Local Unsplash photo by Mae Mu'
                      : 'Photo loaded from the Unsplash image URL',
                    frameBuilder: (_context, child, frame) =>
                      frame === null ? new Center(new Text('Loading image…')) : child,
                    errorBuilder: (errorContext) =>
                      new Center(
                        new Column(
                          [
                            new Text('Image could not be loaded.'),
                            new M.TextButton({
                              child: new Text('Retry image'),
                              onPressed: () => {
                                void this.retry(errorContext);
                              },
                            }),
                          ],
                          { mainSize: 'min' },
                        ),
                      ),
                  }),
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
