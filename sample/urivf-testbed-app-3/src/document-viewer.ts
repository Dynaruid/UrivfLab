// SPDX-License-Identifier: BSD-3-Clause
// A document viewer whose long paragraphs are taller than one raster may be: a renderer that
// rasterizes text draws only the part on screen and adds the rest as it scrolls into view.
import { Alignment } from '@urivf/core/framework/painting/alignment';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { BoxConstraints } from '@urivf/core/framework/rendering/constraints';
import {
  Align,
  ConstrainedBox,
  Padding,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { StatelessWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { ListView } from '@urivf/core/framework/widgets/scroll-view';
import * as M from '@urivf/material/widgets';

const sentences = [
  '문서 뷰어는 긴 문단을 한 번에 그리지 않고 화면에 보이는 부분부터 그립니다.',
  'Each sentence mixes scripts so that line breaking, shaping and fallback fonts take part.',
  '스크롤하면 새로 보이는 줄만 래스터되고, 지나간 줄은 예산이 차면 먼저 회수됩니다.',
  'Numbers such as 1,234.56 and dates like 2026-12-20 keep their digits together on a line.',
  '한 문단의 높이가 수천 픽셀을 넘어도 Ganesh와 같은 줄바꿈과 글자 위치를 유지해야 합니다.',
];

/**
 * A paragraph of numbered sentences, so every line differs from the others, stopping before
 * `limit` characters: one span holds at most 4,096.
 */
function paragraph(seed: number, limit: number): string {
  let text = '';
  for (let index = 0; ; index++) {
    const next = `(${seed}.${index + 1}) ${sentences[(seed + index) % sentences.length]}`;
    if (text.length + next.length + 1 > limit) return text;
    text = text ? `${text} ${next}` : next;
  }
}

const document: readonly (readonly ['heading' | 'body', string])[] = [
  ['heading', 'Long paragraphs'],
  ['body', paragraph(1, 400)],
  ['heading', 'A paragraph taller than one raster'],
  // About 2,300 logical pixels in the column below: some 4,600 raster rows at DPR 2.
  ['body', paragraph(2, 4000)],
  ['heading', 'Short paragraphs between long ones'],
  ['body', paragraph(3, 250)],
  ['body', paragraph(4, 160)],
  ['heading', 'Another long paragraph'],
  ['body', paragraph(5, 3000)],
  ['body', paragraph(6, 320)],
];

export class DocumentViewerScreen extends StatelessWidget {
  override build(context: BuildContext): Widget {
    const { textTheme, colorScheme } = M.Theme.of(context);
    return new ListView({
      padding: EdgeInsets.symmetric({ horizontal: 24, vertical: 16 }),
      children: [
        ...document.map(
          ([kind, text]) =>
            new Align(
              new ConstrainedBox(
                new Padding(
                  EdgeInsets.only({ bottom: kind === 'heading' ? 8 : 16 }),
                  new Text(text, {
                    style: (kind === 'heading'
                      ? textTheme.titleLarge
                      : textTheme.bodyLarge
                    )?.copyWith({ color: colorScheme.onSurface }),
                  }),
                ),
                new BoxConstraints(0, 420),
              ),
              { alignment: Alignment.topLeft },
            ),
        ),
        new SizedBox(undefined, 24),
      ],
    });
  }
}
