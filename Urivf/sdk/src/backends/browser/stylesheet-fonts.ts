// SPDX-License-Identifier: BSD-3-Clause
import type { ResourceId } from '@urivf/core/ui/types';
import type { WebFontService } from './render-backend.ts';
import { abortWhenAny } from '../../runtime/abort.ts';

const fontSizeLimit = 16 * 1024 * 1024;
const stylesheetSizeLimit = 2 * 1024 * 1024;

function fontUrl(value: string, base: string): URL | null {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'tauri:' && url.hostname === 'localhost' && !url.port) return url;
  return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
}

function unescapeCss(value: string): string {
  return value.replace(
    /\\(?:([\da-f]{1,6})(?:\r\n|\s)?|(.))/gi,
    (_, hex?: string, letter?: string) => {
      if (!hex) return letter!;
      const point = Number.parseInt(hex, 16);
      return String.fromCodePoint(point > 0 && point <= 0x10ffff ? point : 0xfffd);
    },
  );
}

function readableRules(sheet: CSSStyleSheet | null): CSSRuleList | undefined {
  try {
    return sheet?.cssRules;
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'SecurityError') throw error;
    // A cross-origin link fetched in no-cors mode has an opaque stylesheet.
  }
}

async function fetchBytes(url: URL, limit: number, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) throw new Error('HTTP ' + response.status);
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        limit -= chunk.byteLength;
        if (limit < 0) throw new Error('Response exceeds the stylesheet font byte limit');
        controller.enqueue(chunk);
      },
    }),
  );
  return { bytes: new Uint8Array(await new Response(body).arrayBuffer()), url: response.url };
}

/** Import active linked font faces before the first widget layout. */
export async function loadStylesheetFonts(
  document: Document,
  fonts: Pick<WebFontService, 'registerFont'>,
  openingSignal?: AbortSignal,
): Promise<ResourceId | undefined> {
  const owner = document.defaultView;
  const links = Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'),
  );
  if (!owner || !links.length) return;
  const view = owner;
  const timeout = AbortSignal.timeout(8_000);
  const signal = openingSignal ? abortWhenAny(openingSignal, timeout) : timeout;
  const visited = new Set<string>();
  const loaded = new Set<string>();
  let bytesRemaining = 64 * 1024 * 1024;
  let firstFont: ResourceId | undefined;

  async function loadFace(style: CSSStyleDeclaration, base: string) {
    const name = style.getPropertyValue('font-family').trim();
    const family = unescapeCss(name.replace(/^("|')(.*)\1$/, '$2'));
    if (!family) return;
    // CSSOM serializes URL arguments as strings. Skip quoted arguments of other functions.
    const sources = style
      .getPropertyValue('src')
      .matchAll(/url\("((?:\\.|[^"\\])*)"\)|"(?:\\.|[^"\\])*"/gi);
    let failure: unknown;
    for (const [, path] of sources) {
      if (path === undefined || signal.aborted) continue;
      const url = fontUrl(unescapeCss(path), base);
      if (!url) continue;
      const key = JSON.stringify([family, url.href]);
      if (loaded.has(key)) return;
      try {
        const { bytes } = await fetchBytes(url, Math.min(fontSizeLimit, bytesRemaining), signal);
        signal.throwIfAborted();
        const resource = fonts.registerFont(family, bytes);
        firstFont ??= resource;
        bytesRemaining -= bytes.byteLength;
        loaded.add(key);
        return;
      } catch (error) {
        failure = error;
      }
    }
    if (failure && !openingSignal?.aborted)
      view.console.warn(`Could not load stylesheet font ${family} (${base})`, failure);
  }

  function matches(media: string) {
    return !media || view.matchMedia(media).matches;
  }

  async function visitRules(rules: CSSRuleList, base: string) {
    for (const rule of Array.from(rules)) {
      if (signal.aborted || loaded.size >= 64 || bytesRemaining === 0) return;
      if (rule instanceof view.CSSFontFaceRule) await loadFace(rule.style, base);
      else if (rule instanceof view.CSSImportRule) {
        if (matches(rule.media.mediaText)) await visitSheet(rule.href, rule.styleSheet, base);
      } else if (
        rule instanceof view.CSSGroupingRule &&
        (!(rule instanceof view.CSSMediaRule) || matches(rule.conditionText)) &&
        (!(rule instanceof view.CSSSupportsRule) || view.CSS.supports(rule.conditionText))
      ) {
        await visitRules(rule.cssRules, base);
      }
    }
  }

  async function visitSheet(href: string, sheet: CSSStyleSheet | null, base: string) {
    if (signal.aborted || sheet?.disabled || visited.size >= 64) return;
    const url = fontUrl(sheet?.href ?? href, base);
    if (!url || visited.has(url.href)) return;
    visited.add(url.href);
    try {
      const rules = readableRules(sheet);
      if (rules) {
        await visitRules(rules, url.href);
      } else {
        const response = await fetchBytes(url, stylesheetSizeLimit, signal);
        const parsed = new view.CSSStyleSheet();
        parsed.replaceSync(new TextDecoder().decode(response.bytes));
        await visitRules(parsed.cssRules, response.url || url.href);
      }
    } catch (error) {
      if (!openingSignal?.aborted)
        view.console.warn(`Could not read stylesheet ${url.href}`, error);
    }
  }

  for (const link of links) {
    if (!link.disabled && matches(link.media))
      await visitSheet(link.href, link.sheet, document.baseURI);
  }
  openingSignal?.throwIfAborted();
  return firstFont;
}
