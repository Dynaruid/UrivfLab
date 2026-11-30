// SPDX-License-Identifier: BSD-3-Clause
import { Text } from '@urivf/core/framework/widgets/basic';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import { AppBar } from '@urivf/material/app-bar';
import { DateTime, InputDatePickerFormField, showDatePicker } from '@urivf/material/date-picker';
import { DateTimeRange, showDateRangePicker } from '@urivf/material/date-range-picker';
import { InputDecoration } from '@urivf/material/input-decoration';
import { MaterialLocalizations } from '@urivf/material/material-localizations';
import { Scaffold } from '@urivf/material/scaffold';
import { TextButton } from '@urivf/material/text-button';
import { TextField } from '@urivf/material/text-field';
import { column, flow } from './layout.ts';
import { AppLocalizations } from './localizations.generated.ts';

export type DemoLocale = 'en-US' | 'ko-KR' | 'ar' | undefined;

const firstDate = new DateTime(2023, 1, 1);
const lastDate = new DateTime(2025, 12, 31);
const leapDay = new DateTime(2024, 2, 29);
const end = new DateTime(2024, 3, 2);

export class LocalizationScreen extends StatefulWidget {
  constructor(readonly onLocaleChanged: (locale: DemoLocale) => void) {
    super();
  }
  override createState(): State<LocalizationScreen> {
    return new LocalizationScreenState();
  }
}

class LocalizationScreenState extends State<LocalizationScreen> {
  private selected = leapDay;
  private range = new DateTimeRange({ start: leapDay, end });
  private readonly editor = new TextEditingController('Urivf 한글 العربية');

  private async openDate(locale: string | null = null): Promise<void> {
    const date = await showDatePicker({
      context: this.context,
      locale,
      firstDate,
      lastDate,
      initialDate: this.selected,
    });
    if (this.mounted && date)
      this.setState(() => {
        this.selected = date;
      });
  }

  private async openRange(locale: string | null = null): Promise<void> {
    const range = await showDateRangePicker({
      context: this.context,
      locale,
      firstDate,
      lastDate,
      initialDateRange: this.range,
    });
    if (this.mounted && range)
      this.setState(() => {
        this.range = range;
      });
  }

  override build(): Widget {
    const localization = AppLocalizations.of(this.context);
    const dates = MaterialLocalizations.of(this.context);
    const button = (label: string, onPressed: () => void) =>
      new TextButton({ child: new Text(label), onPressed });
    return new Scaffold({
      appBar: new AppBar({ title: new Text(localization.localeTitle()) }),
      body: new SingleBoxScrollView({
        padding: EdgeInsets.all(20),
        child: column(
          flow(
            button('English (US)', () => this.widget.onLocaleChanged('en-US')),
            button('한국어', () => this.widget.onLocaleChanged('ko-KR')),
            button('العربية', () => this.widget.onLocaleChanged('ar')),
            button('System', () => this.widget.onLocaleChanged(undefined)),
          ),
          new Text(localization.locale),
          new TextField({
            id: 'localization-editor',
            controller: this.editor,
            decoration: new InputDecoration({ labelText: 'Sample text' }),
            style: new TextStyle({
              fontFamilyFallback: ['UrivfArabic', 'UrivfThai', 'UrivfKhmer'],
            }),
          }),
          new Text('ภาษาไทยทดสอบ · ភាសាខ្មែរល្អ', {
            style: new TextStyle({ fontFamilyFallback: ['UrivfThai', 'UrivfKhmer'] }),
          }),
          new InputDatePickerFormField({
            firstDate,
            lastDate,
            initialDate: this.selected,
            onDateSubmitted: (date) =>
              this.setState(() => {
                this.selected = date;
              }),
          }),
          new Text(dates.formatFullDate(this.selected)),
          new Text(
            localization.bookingSummary({
              count: 3,
              date: new Date(this.selected.year, this.selected.month - 1, this.selected.day),
            }),
          ),
          flow(
            button(localization.chooseDate(), () => this.openDate()),
            button(localization.chooseRange(), () => this.openRange()),
          ),
          flow(
            button(localization.englishDialog(), () => this.openDate('en-US')),
            button(localization.portugueseDialog(), () => this.openDate('pt-PT')),
            button(localization.arabicDialog(), () => this.openRange('ar-EG')),
          ),
        ),
      }),
    });
  }

  override dispose(): void {
    this.editor.dispose();
    super.dispose();
  }
}
