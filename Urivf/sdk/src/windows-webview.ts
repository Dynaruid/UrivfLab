// SPDX-License-Identifier: BSD-3-Clause
import { StatelessWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { PlatformView } from '@urivf/core/framework/widgets/platform-view';
import type { PlatformViewOptions } from '@urivf/core/framework/widgets/platform-view';
import type { PlatformViewController } from '@urivf/core/hosting/platform-views';

export interface WindowsWebViewEvent {
  readonly kind: 'webView';
  readonly state: 'loaded' | 'blocked' | 'error';
  readonly location: string;
  readonly detail: string;
}

export class WindowsWebViewController {
  constructor(private readonly platform: PlatformViewController) {}

  /** Loads a bundled HTML document inside the initial document's directory. */
  load(asset: string): void {
    this.platform.update(JSON.stringify({ action: 'load', asset }));
  }

  goBack(): void {
    this.platform.update(JSON.stringify({ action: 'back' }));
  }

  goForward(): void {
    this.platform.update(JSON.stringify({ action: 'forward' }));
  }
}

export interface WindowsWebViewOptions extends Pick<
  PlatformViewOptions,
  'key' | 'fallbackBuilder'
> {
  /** A path under the project's src/native-webview directory, such as help/index.html. */
  readonly initialAsset: string;
  readonly onCreated?: (controller: WindowsWebViewController) => void;
  readonly onEvent?: (event: WindowsWebViewEvent) => void;
}

/** A Windows Tauri PlatformView for bundled HTML, with a per-instance navigation directory. */
export class WindowsWebView extends StatelessWidget {
  constructor(readonly options: WindowsWebViewOptions) {
    super(options.key);
  }

  override build(): Widget {
    return new PlatformView({
      viewType: 'urivf.win32.webview',
      creationParams: this.options.initialAsset,
      ...(this.options.fallbackBuilder ? { fallbackBuilder: this.options.fallbackBuilder } : {}),
      onCreated: (controller) => this.options.onCreated?.(new WindowsWebViewController(controller)),
      onEvent: (event) => {
        if (
          typeof event !== 'object' ||
          event === null ||
          !('kind' in event) ||
          event.kind !== 'webView'
        )
          return;
        this.options.onEvent?.(event as WindowsWebViewEvent);
      },
    });
  }
}
