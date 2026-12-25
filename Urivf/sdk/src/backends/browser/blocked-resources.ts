// SPDX-License-Identifier: BSD-3-Clause
import { FoundationBuildMode } from '@urivf/core/foundation/constants';

/** An external resource that a policy of the page kept out. The application keeps running. */
export interface BlockedResource {
  /** Its address. A content security policy may give only the origin. */
  readonly url: string;
  /** What asked for it, such as `iframe`, `image`, `style`, `font`, `script` or `fetch`. */
  readonly destination: string;
  /** `isolation` for the headers of cross-origin isolation, `csp` for the content security policy. */
  readonly policy: 'isolation' | 'csp';
}

const reasons = {
  csp: "the app's content security policy does not allow this address",
  isolation: 'cross-origin isolation needs a CORS or Cross-Origin-Resource-Policy header from it',
  isolatedFrame:
    'cross-origin isolation needs Cross-Origin-Embedder-Policy and Cross-Origin-Resource-Policy ' +
    'headers from the page, or the credentialless attribute on the iframe',
};

export class BlockedResourceError extends Error {
  override readonly name = 'BlockedResourceError';
  constructor(readonly resource: BlockedResource) {
    const { destination, policy, url } = resource;
    const reason =
      reasons[policy === 'isolation' && destination === 'iframe' ? 'isolatedFrame' : policy];
    super(`Blocked ${destination} ${url}: ${reason}`);
  }
}

interface PolicyReport {
  readonly type: string;
  readonly body: {
    readonly type?: string;
    readonly blockedURL?: string | null;
    readonly destination?: string;
    readonly effectiveDirective?: string;
    readonly disposition?: string;
    toJSON?(): PolicyReport['body'];
  } | null;
}
type ReportingObserverConstructor = new (
  callback: (reports: readonly PolicyReport[]) => void,
  options: { readonly types: readonly string[]; readonly buffered: boolean },
) => { observe(): void; disconnect(): void };

const directives: Readonly<Record<string, string>> = {
  frame: 'iframe',
  child: 'iframe',
  img: 'image',
  connect: 'fetch',
};
function directiveDestination(directive: string): string {
  const name = directive.replace(/-src.*$/, '');
  return directives[name] ?? name;
}

/**
 * Calls `blocked` for each external resource that isolation or the content security policy
 * stops, also when it stopped before this call. A resource can be reported more than once.
 * Firefox reports nothing for isolation.
 */
export function watchBlockedResources(
  view: Window,
  blocked: (resource: BlockedResource) => void,
): () => void {
  const { document } = view;
  const notify = (
    url: string | null | undefined,
    destination: string,
    policy: BlockedResource['policy'],
  ) => {
    // Inline code and data URLs are not external resources.
    if (url && /^https?:/i.test(url)) blocked({ url, destination, policy });
  };
  const violated = (event: SecurityPolicyViolationEvent) => {
    if (event.disposition === 'enforce')
      notify(event.blockedURI, directiveDestination(event.effectiveDirective), 'csp');
  };
  document.addEventListener('securitypolicyviolation', violated);
  const Observer = (view as { ReportingObserver?: ReportingObserverConstructor }).ReportingObserver;
  const observer =
    Observer &&
    new Observer(
      (reports) => {
        for (const { type, body: source } of reports) {
          // Chromium exposes these fields only through toJSON.
          const body = source?.toJSON?.() ?? source;
          if (body?.disposition !== 'enforce') continue;
          if (type === 'csp-violation') {
            // Only for what happened before the event listener. A frame needs one call per load.
            const destination = directiveDestination(body.effectiveDirective ?? '');
            if (destination !== 'iframe') notify(body.blockedURL, destination, 'csp');
          } else
            notify(
              body.blockedURL,
              body.type === 'navigation' ? 'iframe' : body.destination || 'fetch',
              'isolation',
            );
        }
      },
      { types: ['coep', 'dip', 'csp-violation'], buffered: true },
    );
  observer?.observe();
  return () => {
    document.removeEventListener('securitypolicyviolation', violated);
    observer?.disconnect();
  };
}

export interface BlockedResourceHost {
  /** Covers the frame of a platform view and returns its full address, if it has this resource. */
  blockFrame?(resource: BlockedResource): BlockedResource | undefined;
  /** Resources outside the platform views belong to the application too. */
  readonly ownsDocument: boolean;
  report(error: BlockedResourceError): void;
}

const reportLimit = 200;

/** Reports each blocked resource once. A debug build also lists it on the page. */
export function superviseBlockedResources(view: Window, host: BlockedResourceHost): () => void {
  const seen = new Set<string>();
  const list = FoundationBuildMode.debug ? new BlockedResourceList(view.document) : undefined;
  const stop = watchBlockedResources(view, (blocked) => {
    const shown = blocked.destination === 'iframe' ? host.blockFrame?.(blocked) : undefined;
    if (!shown && !host.ownsDocument) return;
    const resource = shown ?? blocked;
    const key = [resource.policy, resource.destination, resource.url].join(' ');
    if (seen.has(key) || seen.size >= reportLimit) return;
    seen.add(key);
    const error = new BlockedResourceError(resource);
    host.report(error);
    if (!shown) list?.add(error.message);
  });
  return () => {
    stop();
    list?.dispose();
  };
}

/** Development only: names what is missing from the page while the application keeps running. */
class BlockedResourceList {
  private panel: HTMLElement | undefined;
  private items: HTMLElement | undefined;
  constructor(private readonly document: Document) {}

  add(message: string): void {
    if (!this.panel) {
      const panel = this.document.createElement('section');
      panel.dataset.urivfBlockedResources = '';
      panel.setAttribute('role', 'status');
      panel.style.cssText =
        'position:fixed;z-index:2147483647;left:8px;right:8px;bottom:8px;max-height:40%;overflow:auto;box-sizing:border-box;padding:12px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;background:#5c1a1a;user-select:text;-webkit-user-select:text';
      const close = this.document.createElement('button');
      close.type = 'button';
      close.textContent = 'Close';
      close.style.cssText = 'float:right;margin-left:12px;font:inherit';
      close.addEventListener('click', () => this.dispose());
      const title = this.document.createElement('strong');
      title.textContent = 'Blocked resources (debug build)';
      this.items = this.document.createElement('ul');
      this.items.style.cssText = 'margin:8px 0 0;padding-left:18px;overflow-wrap:anywhere';
      panel.append(close, title, this.items);
      this.document.body.append((this.panel = panel));
    }
    const item = this.document.createElement('li');
    item.textContent = message;
    this.items!.append(item);
  }

  dispose(): void {
    this.panel?.remove();
    this.panel = this.items = undefined;
  }
}
