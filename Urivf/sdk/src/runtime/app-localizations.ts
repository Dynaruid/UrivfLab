// SPDX-License-Identifier: BSD-3-Clause
import { IntlProvider } from '@urivf/core/framework/widgets/intl-provider';

export type MessagePart =
  | string
  | readonly ['argument', string]
  | readonly ['pound']
  | readonly ['plural' | 'select', string, Readonly<Record<string, readonly MessagePart[]>>];
export interface MessageParameter {
  readonly type: 'String' | 'int' | 'num' | 'double' | 'DateTime';
  readonly number?: Intl.NumberFormatOptions;
  readonly date?: Intl.DateTimeFormatOptions;
}
export type AppMessageValues = Record<string, string | number | Date>;

export class AppLocalizationCatalog {
  private readonly intl: IntlProvider;
  constructor(
    readonly locale: string,
    private readonly messages: Readonly<Record<string, readonly MessagePart[]>>,
  ) {
    this.intl = IntlProvider.forLocale(locale);
  }
  format(
    key: string,
    parameters: Readonly<Record<string, MessageParameter>>,
    values: AppMessageValues = {},
  ): string {
    if (!Object.hasOwn(this.messages, key)) throw new Error('Unknown app message ' + key);
    if (Object.keys(values).length !== Object.keys(parameters).length)
      throw new TypeError('Invalid arguments for app message ' + key);
    for (const [name, definition] of Object.entries(parameters)) {
      const value = values[name];
      const valid =
        definition.type === 'String'
          ? typeof value === 'string'
          : definition.type === 'DateTime'
            ? value instanceof Date && Number.isFinite(value.getTime())
            : typeof value === 'number' &&
              (definition.type === 'int' ? Number.isSafeInteger(value) : Number.isFinite(value));
      if (!Object.hasOwn(values, name) || !valid)
        throw new TypeError(`App message ${key} requires ${name} of type ${definition.type}`);
    }
    const number = (value: number, options?: Intl.NumberFormatOptions) =>
      this.intl.numberFormat(options)?.format(value) ?? String(value);
    const render = (parts: readonly MessagePart[], count?: number): string =>
      parts
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part[0] === 'pound') return count === undefined ? '#' : number(count);
          const value = values[part[1]]!;
          if (part[0] === 'argument') {
            const options = parameters[part[1]]!;
            if (typeof value === 'string') return value;
            if (typeof value === 'number') return number(value, options.number);
            return this.intl.dateTimeFormat(options.date)?.format(value) ?? value.toISOString();
          }
          const branches = part[2];
          const selector =
            part[0] === 'select'
              ? String(value)
              : Object.hasOwn(branches, '=' + value)
                ? '=' + value
                : (this.intl.pluralRules()?.select(value as number) ?? 'other');
          const branch = Object.hasOwn(branches, selector) ? branches[selector]! : branches.other!;
          return render(branch, part[0] === 'plural' ? (value as number) : count);
        })
        .join('');
    return render(this.messages[key]!);
  }
}
