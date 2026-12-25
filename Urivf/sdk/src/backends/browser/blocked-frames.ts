// SPDX-License-Identifier: BSD-3-Clause
import type { BlockedResource } from './blocked-resources.ts';

export interface BlockedFrameRequest {
  readonly document: Document;
  /** The blocked page, with the full address the iframe was given. */
  readonly resource: BlockedResource;
  /** Opens the page outside the app. Absent when the host does not provide `openUrl`. */
  readonly openUrl?: () => void;
}

/** The default notice. An app replaces it with `DomPlatformViewFactory.createBlockedNotice`. */
export function blockedFrameNotice({
  document,
  resource,
  openUrl,
}: BlockedFrameRequest): HTMLElement {
  const notice = document.createElement('div');
  notice.style.cssText =
    'box-sizing:border-box;width:100%;height:100%;overflow:auto;display:flex;flex-direction:column;align-items:center;justify-content:safe center;gap:8px;padding:16px;text-align:center;overflow-wrap:anywhere;font:14px/1.4 system-ui,sans-serif;color-scheme:light dark;color:CanvasText;background:Canvas';
  const line = (tag: string, text: string) => {
    const element = document.createElement(tag);
    element.textContent = text;
    notice.append(element);
  };
  line('strong', 'This page cannot be shown here');
  line('span', resource.url);
  line(
    'span',
    resource.policy === 'csp'
      ? 'This app does not allow pages from this address.'
      : 'The site does not allow this app to embed the page.',
  );
  if (openUrl) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Open in browser';
    button.style.cssText = 'flex:none;font:inherit;padding:8px 16px';
    button.addEventListener('click', openUrl);
    notice.append(button);
  }
  return notice;
}

let navigations = 0;

function address(value: string): URL | undefined {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  // Policy reports leave these out.
  url.hash = url.username = url.password = '';
  return url;
}

/**
 * Covers the blocked iframes of one platform view. The browser fires `load` for its own error
 * page too, so the frame itself cannot tell. A notice stays until the app gives the frame
 * another address. The elements of the app stay in place and keep their attributes.
 */
export class BlockedFrames {
  private readonly navigated = new Map<HTMLIFrameElement, number>();
  private readonly notices = new Map<HTMLIFrameElement, { element: HTMLElement; clear(): void }>();
  private readonly changes: MutationObserver;

  constructor(
    private readonly container: HTMLElement,
    private readonly createNotice: (resource: BlockedResource) => HTMLElement,
  ) {
    this.changes = new container.ownerDocument.defaultView!.MutationObserver((records) => {
      for (const { type, target } of records)
        if (type === 'attributes') this.navigate(target as HTMLIFrameElement);
      this.scan();
    });
    this.changes.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src', 'srcdoc'],
    });
    this.scan();
  }

  private scan(): void {
    const frames = new Set(this.container.querySelectorAll('iframe'));
    for (const frame of this.navigated.keys())
      if (!frames.has(frame)) {
        this.navigated.delete(frame);
        this.notices.get(frame)?.clear();
      }
    for (const frame of frames) if (!this.navigated.has(frame)) this.navigate(frame);
  }

  private navigate(frame: HTMLIFrameElement): void {
    // `src` and `srcdoc` also exist on other elements of the view.
    if (frame.localName !== 'iframe') return;
    this.navigated.set(frame, ++navigations);
    this.notices.get(frame)?.clear();
  }

  /** The latest navigation that the report can be about, to compare between platform views. */
  match({ url, policy }: BlockedResource): { frame: HTMLIFrameElement; order: number } | undefined {
    const blocked = address(url);
    let found: { frame: HTMLIFrameElement; order: number; exact: boolean } | undefined;
    for (const [frame, order] of this.navigated) {
      if (this.notices.has(frame) || frame.hasAttribute('srcdoc')) continue;
      const source = address(frame.src);
      if (!blocked || !source) continue;
      const exact = source.href === blocked.href;
      // A content security policy names only the origin of a page.
      if (!exact && (policy !== 'csp' || source.origin !== blocked.origin)) continue;
      if (!found || (exact === found.exact ? order > found.order : exact))
        found = { frame, order, exact };
    }
    return found;
  }

  /** Covers the frame. `resource` carries the full address of the page. */
  show(frame: HTMLIFrameElement, resource: BlockedResource): void {
    const { container } = this;
    const view = container.ownerDocument.defaultView!;
    const element = container.ownerDocument.createElement('div');
    element.dataset.urivfBlockedFrame = '';
    element.setAttribute('role', 'alert');
    element.style.position = 'absolute';
    element.append(this.createNotice(resource));
    const place = () => {
      const outer = container.getBoundingClientRect();
      const inner = frame.getBoundingClientRect();
      const scale = outer.width / container.offsetWidth || 1;
      element.style.left = (inner.left - outer.left) / scale + 'px';
      element.style.top = (inner.top - outer.top) / scale + 'px';
      element.style.width = inner.width / scale + 'px';
      element.style.height = inner.height / scale + 'px';
    };
    const resized = new view.ResizeObserver(place);
    resized.observe(container);
    resized.observe(frame);
    container.addEventListener('scroll', place, { capture: true, passive: true });
    const { inert } = frame;
    frame.inert = true;
    container.append(element);
    place();
    this.notices.set(frame, {
      element,
      clear: () => {
        this.notices.delete(frame);
        resized.disconnect();
        container.removeEventListener('scroll', place, { capture: true });
        frame.inert = inert;
        element.remove();
      },
    });
  }

  /** Keyboard entry of the view: a covered frame hands it to the first control of its notice. */
  focusTarget(target: HTMLElement): HTMLElement {
    const notice = this.notices.get(target as HTMLIFrameElement)?.element;
    return notice?.querySelector<HTMLElement>('button,a[href],input,[tabindex]') ?? target;
  }

  dispose(): void {
    this.changes.disconnect();
    for (const notice of [...this.notices.values()]) notice.clear();
    this.navigated.clear();
  }
}
