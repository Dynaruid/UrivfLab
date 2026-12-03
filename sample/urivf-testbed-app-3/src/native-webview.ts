// SPDX-License-Identifier: BSD-3-Clause
import { ValueKey } from '@urivf/core/foundation/key';
import {
  ColoredBox,
  Column,
  Positioned,
  Row,
  SizedBox,
  Stack,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import { PlatformView } from '@urivf/core/framework/widgets/platform-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { getFrontendHost } from '@urivf/sdk/frontend/dom/environment';
import { WindowsWebView } from '@urivf/sdk/windows-webview';
import type { WindowsWebViewController } from '@urivf/sdk/windows-webview';
import * as M from '@urivf/material/widgets';
import { editorType } from './platform-views.ts';

export class NativeWebViewScreen extends StatefulWidget {
  override createState(): State<NativeWebViewScreen> {
    return new NativeWebViewState();
  }
}

class NativeWebViewState extends State<NativeWebViewScreen> {
  private controller: WindowsWebViewController | undefined;
  private status = 'Opening the bundled document';
  private failed = false;
  private documentInFront = true;

  override build(): Widget {
    const host = getFrontendHost();
    const nativeOverlap = host.target === 'native' && host.os === 'windows';
    const button = (label: string, action: () => void) =>
      new M.TextButton({ child: new Text(label), onPressed: this.controller ? action : null });
    const document = this.failed
      ? new Text('The native document is unavailable')
      : new WindowsWebView({
          initialAsset: 'help/index.html',
          fallbackBuilder: (_context, reason) => new Text(reason ?? 'Opening WebView2'),
          onCreated: (controller) => {
            this.setState(() => {
              this.controller = controller;
            });
          },
          onEvent: (event) =>
            this.setState(() => {
              this.status =
                event.state === 'error' ? event.detail : event.state + ' ' + event.location;
              this.failed = event.state === 'error';
            }),
        });
    const placement = new Positioned(document, {
      key: new ValueKey('native-document'),
      left: 160,
      top: 48,
      right: 0,
      bottom: 0,
    });
    const editor = new Positioned(
      new Semantics({
        identifier: 'native-overlap-editor',
        container: true,
        child: new PlatformView({
          viewType: 'urivf.win32.edit',
          creationParams: 'Draft beside the native document',
        }),
      }),
      { key: new ValueKey('native-editor'), left: 0, top: 0, width: 326, height: 182 },
    );
    const highlight = new Positioned(new ColoredBox({ color: 0x8064a3e0 }), {
      key: new ValueKey('between-native-views'),
      left: 144,
      top: 104,
      width: 100,
      height: 20,
    });
    const domEditor = new Positioned(
      new PlatformView({ viewType: editorType, creationParams: 'HTML draft' }),
      { key: new ValueKey('dom-editor'), left: 0, top: 198, width: 146, height: 70 },
    );
    return new M.Scaffold({
      body: new Column(
        [
          new M.TextButton({
            child: new Text('Back to host services'),
            onPressed: () => Navigator.of(this.context).pop(),
          }),
          new Row([
            button('Load details', () => this.controller?.load('help/details.html')),
            button('Previous document', () => this.controller?.goBack()),
            button('Next document', () => this.controller?.goForward()),
            button('Try outside directory', () => this.controller?.load('other/details.html')),
          ]),
          new Semantics({
            identifier: 'native-webview-status',
            liveRegion: true,
            child: new Text(this.status),
          }),
          ...(nativeOverlap
            ? [
                button(
                  this.documentInFront ? 'Bring editor to front' : 'Bring document to front',
                  () =>
                    this.setState(() => {
                      this.documentInFront = !this.documentInFront;
                    }),
                ),
              ]
            : []),
          new SizedBox(
            620,
            280,
            nativeOverlap
              ? new Stack(
                  this.documentInFront
                    ? [editor, highlight, placement, domEditor]
                    : [placement, highlight, editor, domEditor],
                )
              : document,
          ),
        ],
        { crossAlign: 'start', spacing: 8 },
      ),
    });
  }
}
