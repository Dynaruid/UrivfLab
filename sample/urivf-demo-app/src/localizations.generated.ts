// Generated from the app ARB files by Urivf.
// SPDX-License-Identifier: BSD-3-Clause
import { Localizations, LocalizationsDelegate } from '@urivf/core/framework/widgets/app-data';
import type { BuildContext } from '@urivf/core/framework/widgets/framework';
import type { Locale } from '@urivf/core/ui/locale';
import { AppLocalizationCatalog } from '@urivf/sdk/runtime/app-localizations';
import type { MessagePart, MessageParameter } from '@urivf/sdk/runtime/app-localizations';

const fallback = "en";
const catalogs: Readonly<Record<string, Readonly<Record<string, readonly MessagePart[]>>>> =
  {
  "ar": {
    "arabicDialog": [
      "منتقي النطاق بالعربية"
    ],
    "bookingSummary": [
      [
        "plural",
        "count",
        {
          "=0": [
            "لم يتم اختيار تاريخ"
          ],
          "one": [
            "تم اختيار تاريخ واحد"
          ],
          "two": [
            "تم اختيار تاريخين"
          ],
          "few": [
            "تم اختيار ",
            [
              "pound"
            ],
            " تواريخ"
          ],
          "many": [
            "تم اختيار ",
            [
              "pound"
            ],
            " تاريخًا"
          ],
          "other": [
            "تم اختيار ",
            [
              "pound"
            ],
            " تاريخ"
          ]
        }
      ],
      " · ",
      [
        "argument",
        "date"
      ]
    ],
    "chooseDate": [
      "اختيار تاريخ"
    ],
    "chooseRange": [
      "اختيار نطاق زمني"
    ],
    "englishDialog": [
      "منتقي التاريخ بالإنجليزية"
    ],
    "localeTitle": [
      "اللغة والتواريخ"
    ],
    "portugueseDialog": [
      "منتقي التاريخ بالبرتغالية"
    ]
  },
  "en": {
    "arabicDialog": [
      "Arabic range dialog"
    ],
    "bookingSummary": [
      [
        "plural",
        "count",
        {
          "=0": [
            "No dates selected"
          ],
          "one": [
            "One date selected"
          ],
          "other": [
            [
              "pound"
            ],
            " dates selected"
          ]
        }
      ],
      " · ",
      [
        "argument",
        "date"
      ]
    ],
    "chooseDate": [
      "Choose a date"
    ],
    "chooseRange": [
      "Choose a date range"
    ],
    "englishDialog": [
      "English date dialog"
    ],
    "localeTitle": [
      "Language and dates"
    ],
    "portugueseDialog": [
      "Portuguese date dialog"
    ]
  },
  "ko-KR": {
    "arabicDialog": [
      "아랍어 범위 대화상자"
    ],
    "bookingSummary": [
      [
        "plural",
        "count",
        {
          "=0": [
            "선택한 날짜 없음"
          ],
          "other": [
            "날짜 ",
            [
              "pound"
            ],
            "개 선택"
          ]
        }
      ],
      " · ",
      [
        "argument",
        "date"
      ]
    ],
    "chooseDate": [
      "날짜 선택"
    ],
    "chooseRange": [
      "날짜 범위 선택"
    ],
    "englishDialog": [
      "영어 날짜 대화상자"
    ],
    "localeTitle": [
      "언어와 날짜"
    ],
    "portugueseDialog": [
      "포르투갈어 날짜 대화상자"
    ]
  }
};
const parameters: Readonly<Record<string, Readonly<Record<string, MessageParameter>>>> =
  {
  "arabicDialog": {},
  "bookingSummary": {
    "count": {
      "type": "int"
    },
    "date": {
      "type": "DateTime",
      "date": {
        "year": "numeric",
        "month": "short",
        "day": "numeric"
      }
    }
  },
  "chooseDate": {},
  "chooseRange": {},
  "englishDialog": {},
  "localeTitle": {},
  "portugueseDialog": {}
};
export const supportedAppLocales = Object.freeze(["en","ar","ko-KR"]);

export class AppLocalizations {
  private readonly catalog: AppLocalizationCatalog;
  constructor(readonly locale: string) {
    const language = locale.split('-')[0]!;
    const messages = (Object.hasOwn(catalogs, locale) ? catalogs[locale] :
      Object.hasOwn(catalogs, language) ? catalogs[language] : catalogs[fallback])!;
    this.catalog = new AppLocalizationCatalog(locale, messages);
  }
  static of(context: BuildContext): AppLocalizations {
    const value = Localizations.of(context, AppLocalizations);
    if (!value) throw new Error('App localizations are unavailable');
    return value;
  }
  arabicDialog(): string {
    return this.catalog.format("arabicDialog", parameters["arabicDialog"]!);
  }
  bookingSummary(values: { count: number, date: Date }): string {
    return this.catalog.format("bookingSummary", parameters["bookingSummary"]!, values);
  }
  chooseDate(): string {
    return this.catalog.format("chooseDate", parameters["chooseDate"]!);
  }
  chooseRange(): string {
    return this.catalog.format("chooseRange", parameters["chooseRange"]!);
  }
  englishDialog(): string {
    return this.catalog.format("englishDialog", parameters["englishDialog"]!);
  }
  localeTitle(): string {
    return this.catalog.format("localeTitle", parameters["localeTitle"]!);
  }
  portugueseDialog(): string {
    return this.catalog.format("portugueseDialog", parameters["portugueseDialog"]!);
  }
}

export const appLocalizationsDelegate = new class extends LocalizationsDelegate<AppLocalizations> {
  readonly type = AppLocalizations;
  isSupported(_locale: Locale): boolean { return true; }
  load(locale: Locale): AppLocalizations { return new AppLocalizations(locale.toLanguageTag()); }
  shouldReload(): boolean { return false; }
}();
