// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import path from 'node:path';
import { localFile } from '@urivf/tooling-contracts/node-files';

const identifier = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const pluralCategory = /^(?:zero|one|two|few|many|other|=-?\d+)$/;
const numberFormats = {
  decimalPattern: {},
  percentPattern: { style: 'percent' },
  compact: { notation: 'compact' },
  scientificPattern: { notation: 'scientific' },
};
const dateFormats = {
  yMd: { year: 'numeric', month: 'numeric', day: 'numeric' },
  yMMMd: { year: 'numeric', month: 'short', day: 'numeric' },
  yMMMMd: { year: 'numeric', month: 'long', day: 'numeric' },
  yMMMMEEEEd: { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' },
  Hm: { hour: 'numeric', minute: 'numeric', hourCycle: 'h23' },
};
const esKeywords = new Set([
  'await',
  'class',
  'const',
  'constructor',
  'default',
  'delete',
  'export',
  'extends',
  'for',
  'function',
  'if',
  'import',
  'in',
  'let',
  'locale',
  'new',
  'of',
  'private',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'catalog',
  'delegate',
]);

function parsePattern(source, parameters, fail) {
  let at = 0;
  const seen = new Set();
  const error = (message) => fail(message, at);
  const token = () => {
    const start = at;
    while (at < source.length && !/[\s,{}]/.test(source[at])) at++;
    return source.slice(start, at);
  };
  const spaces = () => {
    while (at < source.length && /\s/.test(source[at])) at++;
  };
  const requireCharacter = (character) => {
    spaces();
    if (source[at] !== character) error('Expected ' + character);
    at++;
  };
  const parts = (nested, plural, depth) => {
    if (depth > 24) error('Message nesting exceeds 24 levels');
    const result = [];
    let literal = '';
    const flush = () => {
      if (literal) result.push(literal);
      literal = '';
    };
    while (at < source.length) {
      const char = source[at++];
      if (char === '}') {
        if (!nested) error('Unexpected }');
        flush();
        return result;
      }
      if (char === "'" && source[at] === "'") {
        literal += "'";
        at++;
      } else if (char === "'" && ['{', '}', '#'].includes(source[at])) {
        let closed = false;
        while (at < source.length) {
          if (source[at] === "'") {
            if (source[at + 1] !== "'") {
              at++;
              closed = true;
              break;
            }
            at++;
          }
          literal += source[at++];
        }
        if (!closed) error('Unclosed quoted text');
      } else if (char === '#' && plural) {
        flush();
        result.push(['pound']);
      } else if (char === '{') {
        flush();
        spaces();
        const name = token();
        const parameter = parameters[name];
        if (!Object.hasOwn(parameters, name)) error('Unknown placeholder ' + name);
        seen.add(name);
        spaces();
        if (source[at] === '}') {
          at++;
          result.push(['argument', name]);
          continue;
        }
        requireCharacter(',');
        spaces();
        const type = token();
        if (type !== 'plural' && type !== 'select') error('Expected plural or select');
        if (type === 'plural' && ['String', 'DateTime'].includes(parameter.type))
          error('Plural requires a numeric placeholder');
        if (type === 'select' && parameter.type !== 'String')
          error('Select requires a String placeholder');
        requireCharacter(',');
        const cases = Object.create(null);
        spaces();
        while (at < source.length && source[at] !== '}') {
          const selector = token();
          if (
            !(type === 'plural' ? pluralCategory : identifier).test(selector) ||
            Object.hasOwn(cases, selector)
          )
            error('Invalid or duplicate ' + type + ' branch ' + selector);
          requireCharacter('{');
          cases[selector] = parts(true, plural || type === 'plural', depth + 1);
          spaces();
        }
        if (!Object.hasOwn(cases, 'other')) error(type + ' requires an other branch');
        requireCharacter('}');
        result.push([type, name, cases]);
      } else {
        literal += char;
      }
    }
    if (nested) error('Unclosed argument branch');
    flush();
    return result;
  };
  const result = parts(false, false, 0);
  for (const parameter of Object.keys(parameters))
    if (!seen.has(parameter)) error('Missing placeholder ' + parameter);
  return result;
}

function readCatalog(file) {
  const source = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  function fail(key, message, offset) {
    const position = key ? source.indexOf(JSON.stringify(key)) : 0;
    const line = source.slice(0, Math.max(0, position)).split('\n').length;
    throw new Error(
      `${file}:${line}${key ? ' [' + key + ']' : ''}${offset === undefined ? '' : ' at message column ' + (offset + 1)}: ${message}`,
    );
  }
  let values;
  try {
    values = JSON.parse(source);
  } catch (error) {
    fail(null, error.message);
  }
  if (!values || typeof values !== 'object' || Array.isArray(values))
    fail(null, 'Expected an ARB object');
  let locale;
  try {
    if (typeof values['@@locale'] !== 'string') throw new Error();
    [locale] = Intl.getCanonicalLocales(values['@@locale'].replaceAll('_', '-'));
  } catch {
    fail('@@locale', 'Expected a BCP 47 locale');
  }
  return { file, values, locale, fail };
}

function messageParameters(catalog, key) {
  const metadata = catalog.values['@' + key]?.placeholders ?? {};
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
    catalog.fail('@' + key, 'Expected an object of placeholder declarations');
  const result = Object.create(null);
  for (const [name, definition] of Object.entries(metadata)) {
    const type = definition?.type ?? 'String';
    if (
      !identifier.test(name) ||
      !definition ||
      !['String', 'int', 'num', 'double', 'DateTime'].includes(type)
    )
      catalog.fail('@' + key, 'Invalid placeholder ' + name);
    const { format } = definition;
    if (format === undefined) result[name] = { type };
    else if (type === 'DateTime' && Object.hasOwn(dateFormats, format))
      result[name] = { type, date: dateFormats[format] };
    else if (!['String', 'DateTime'].includes(type) && Object.hasOwn(numberFormats, format))
      result[name] = { type, number: numberFormats[format] };
    else catalog.fail('@' + key, 'Unsupported format for ' + name + ': ' + format);
  }
  return result;
}

export function generateAppLocalizations(app, config) {
  if (!config) return;
  const directory = localFile(app, config.directory.slice(2));
  const catalogs = fs
    .readdirSync(directory)
    .filter((name) => name.endsWith('.arb'))
    .sort()
    .map((name) => readCatalog(localFile(directory, name)));
  const template = catalogs.find((catalog) => path.basename(catalog.file) === config.template);
  if (!template) throw new Error('Missing template ARB ' + config.template);
  const keys = Object.keys(template.values)
    .filter((key) => !key.startsWith('@'))
    .sort();
  const parameters = Object.create(null);
  for (const key of keys) {
    if (!identifier.test(key) || esKeywords.has(key))
      template.fail(key, 'Invalid message method name');
    parameters[key] = messageParameters(template, key);
  }
  const catalogData = Object.create(null);
  for (const { values, locale, fail } of catalogs) {
    if (Object.hasOwn(catalogData, locale)) fail('@@locale', 'Duplicate locale ' + locale);
    for (const key of Object.keys(values))
      if (!key.startsWith('@') && !Object.hasOwn(parameters, key))
        fail(key, 'Message is absent from the template ARB');
    const messages = Object.create(null);
    for (const key of keys) {
      if (!Object.hasOwn(values, key) || typeof values[key] !== 'string')
        fail(key, 'Missing message or non-string message');
      messages[key] = parsePattern(values[key], parameters[key], (message, offset) =>
        fail(key, message, offset),
      );
    }
    catalogData[locale] = messages;
  }
  const binding = keys
    .map((key) => {
      const args = Object.entries(parameters[key]).map(
        ([name, definition]) =>
          name +
          ': ' +
          (definition.type === 'String'
            ? 'string'
            : definition.type === 'DateTime'
              ? 'Date'
              : 'number'),
      );
      return (
        '  ' +
        key +
        '(' +
        (args.length ? 'values: { ' + args.join(', ') + ' }' : '') +
        '): string {\n' +
        '    return this.catalog.format(' +
        JSON.stringify(key) +
        ', parameters[' +
        JSON.stringify(key) +
        ']!' +
        (args.length ? ', values' : '') +
        ');\n  }'
      );
    })
    .join('\n');
  const output = `// Generated from the app ARB files by Urivf.
// SPDX-License-Identifier: BSD-3-Clause
import { Localizations, LocalizationsDelegate } from '@urivf/core/framework/widgets/app-data';
import type { BuildContext } from '@urivf/core/framework/widgets/framework';
import type { Locale } from '@urivf/core/ui/locale';
import { AppLocalizationCatalog } from '@urivf/sdk/runtime/app-localizations';
import type { MessagePart, MessageParameter } from '@urivf/sdk/runtime/app-localizations';

const fallback = ${JSON.stringify(template.locale)};
const catalogs: Readonly<Record<string, Readonly<Record<string, readonly MessagePart[]>>>> =
  ${JSON.stringify(catalogData, null, 2)};
const parameters: Readonly<Record<string, Readonly<Record<string, MessageParameter>>>> =
  ${JSON.stringify(parameters, null, 2)};
export const supportedAppLocales = Object.freeze(${JSON.stringify([template.locale, ...Object.keys(catalogData).filter((locale) => locale !== template.locale)])});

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
${binding}
}

export const appLocalizationsDelegate = new class extends LocalizationsDelegate<AppLocalizations> {
  readonly type = AppLocalizations;
  isSupported(_locale: Locale): boolean { return true; }
  load(locale: Locale): AppLocalizations { return new AppLocalizations(locale.toLanguageTag()); }
  shouldReload(): boolean { return false; }
}();
`;
  const relative = config.output.slice(2);
  const parent = path.posix.dirname(relative);
  const targetDirectory = parent === '.' ? app : localFile(app, parent);
  const destination = path.join(targetDirectory, path.basename(relative));
  if (fs.existsSync(destination)) {
    const file = localFile(app, relative);
    const existing = fs.readFileSync(file, 'utf8');
    if (!existing.startsWith('// Generated from the app ARB files by Urivf.'))
      throw new Error('Refusing to replace an app-owned file: ' + relative);
    if (existing.replaceAll('\r\n', '\n') === output) return;
  }
  fs.writeFileSync(destination, output);
}

export function appLocalizationsPlugin(app, config) {
  if (!config) return [];
  const directory = localFile(app, config.directory.slice(2));
  return [
    {
      name: 'urivf:app-localizations',
      buildStart() {
        this.addWatchFile(directory);
        generateAppLocalizations(app, config);
      },
      handleHotUpdate({ file }) {
        if (path.dirname(file) === directory && file.endsWith('.arb'))
          generateAppLocalizations(app, config);
      },
    },
  ];
}
