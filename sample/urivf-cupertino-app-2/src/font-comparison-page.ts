// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { Expanded, Row, SizedBox, Text } from '@urivf/core/framework/widgets/basic';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { FocusNode } from '@urivf/core/framework/widgets/focus';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { FontVariation, FontWeight } from '@urivf/core/ui/typography';
import { CupertinoButton, CupertinoSlider, CupertinoTextField } from '@urivf/cupertino/widgets';
import { scrollPage } from './layout.ts';

const families = ['Roboto', 'Galmuri11', 'SUITE Variable'] as const;
const weights = [
  FontWeight.w300,
  FontWeight.w400,
  FontWeight.w500,
  FontWeight.w700,
  FontWeight.w900,
];

export class FontComparisonPage extends StatefulWidget {
  override createState(): State<FontComparisonPage> {
    return new FontComparisonState();
  }
}

class FontComparisonState extends State<FontComparisonPage> {
  private family: (typeof families)[number] = 'SUITE Variable';
  private weight = 450;
  private readonly controller = new TextEditingController('한글 입력과 선택 · Hello 0123456789');
  private readonly focus = new FocusNode();

  override build(context: BuildContext): Widget {
    const font = {
      fontFamily: this.family,
      fontFamilyFallback:
        this.family === 'SUITE Variable' ? ['Galmuri11', 'Roboto'] : ['SUITE Variable'],
    };
    const selected = new TextStyle({
      ...font,
      fontSize: 28,
      fontWeight: FontWeight.values[Math.round(this.weight / 100) - 1]!,
      fontVariations: [FontVariation.weight(this.weight)],
    });
    return scrollPage(
      context,
      'Fonts',
      [
        new Text('서체와 굵기 비교', {
          style: new TextStyle({ fontSize: 26, fontWeight: FontWeight.bold }),
        }),
        new Row(
          families.map(
            (family) =>
              new Expanded(
                new CupertinoButton({
                  padding: EdgeInsets.symmetric({ horizontal: 4, vertical: 12 }),
                  child: new Text(family, { textAlign: 'center' }),
                  onPressed: () =>
                    this.setState(() => {
                      this.family = family;
                    }),
                }),
              ),
          ),
        ),
        new Text(this.family + ' · wght ' + Math.round(this.weight), {
          style: new TextStyle({ fontSize: 18 }),
        }),
        new Semantics({
          label: 'Font weight',
          child: new CupertinoSlider({
            value: this.weight,
            min: 300,
            max: 900,
            onChanged: (value) =>
              this.setState(() => {
                this.weight = value;
              }),
          }),
        }),
        new Text('가변 글꼴 ABC abc 0123456789\n폭에 맞춰 줄바꿈되는 한글과 English text.', {
          style: selected,
        }),
        new SizedBox(undefined, 16),
        new CupertinoTextField({
          id: 'font-comparison-input',
          controller: this.controller,
          focusNode: this.focus,
          onTapOutside: () => this.focus.unfocus(),
          maxLines: 3,
          style: selected.copyWith({ fontSize: 24 }),
          padding: EdgeInsets.all(12),
        }),
        new SizedBox(undefined, 20),
        ...weights.map(
          (weight) =>
            new SizedBox(
              undefined,
              39,
              new Text(weight.value + '  다람쥐 헌 쳇바퀴 ABC 0123', {
                style: new TextStyle({ ...font, fontWeight: weight, fontSize: 25 }),
              }),
            ),
        ),
      ],
      EdgeInsets.all(20),
    );
  }

  override dispose(): void {
    this.focus.dispose();
    this.controller.dispose();
    super.dispose();
  }
}
