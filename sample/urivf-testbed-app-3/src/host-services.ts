// SPDX-License-Identifier: BSD-3-Clause
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { ColoredBox, Column, Padding, Text } from '@urivf/core/framework/widgets/basic';
import { TextEditingController } from '@urivf/core/framework/widgets/editable-text';
import { StatefulWidget, State } from '@urivf/core/framework/widgets/framework';
import type { Widget } from '@urivf/core/framework/widgets/framework';
import { SingleBoxScrollView } from '@urivf/core/framework/widgets/scroll-view';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { Navigator } from '@urivf/core/framework/widgets/navigation';
import { AppLifecycleListener } from '@urivf/core/framework/widgets/app-lifecycle-listener';
import { RestorableString, RestorationMixin } from '@urivf/core/framework/widgets/restoration';
import { deviceServicesFor } from '@urivf/sdk/devices';
import type { DesktopWindowInfo, DeviceServices, DeviceSubscription } from '@urivf/sdk/devices';
import { OsDragSource, OsDropTarget } from '@urivf/sdk/os-drop';
import type { OsDropEvent } from '@urivf/sdk/os-drop';
import * as M from '@urivf/material/widgets';
import { SceneTextureScreen } from './scene-texture.ts';
import { SceneEffectsScreen } from './scene-effects.ts';
import { NativeWebViewScreen } from './native-webview.ts';
import { CoreWidgetsScreen } from './core-widgets.ts';

export class HostServicesScreen extends StatefulWidget {
  override createState(): State<HostServicesScreen> {
    return new HostServicesState();
  }
}

class HostServicesState extends RestorationMixin<HostServicesScreen> {
  private devices: DeviceServices | undefined;
  private info: DesktopWindowInfo | undefined;
  private readonly subscriptions: DeviceSubscription[] = [];
  private readonly editor = new TextEditingController();
  private readonly draft = new RestorableString('');
  private lifecycle: AppLifecycleListener | undefined;
  private lifecycleState = '';
  private dropping = false;
  private protect = false;
  private menuActivations = 0;
  private status = 'Ready';
  private request = 0;

  override get restorationId(): string {
    return 'host-services';
  }
  override restoreState(): void {
    this.registerForRestoration(this.draft, 'draft');
    if (this.editor.text !== this.draft.value) this.editor.text = this.draft.value;
  }
  override initState(): void {
    super.initState();
    this.editor.addListener(() => {
      if (this.draft.value !== this.editor.text) this.draft.value = this.editor.text;
    });
  }
  override didChangeDependencies(): void {
    super.didChangeDependencies();
    const services = this.context.services.platformServices;
    if (services && !this.lifecycle) {
      this.lifecycleState = services.lifecycleState ?? '';
      this.lifecycle = new AppLifecycleListener(services, {
        onStateChange: (state) => {
          if (this.mounted)
            this.setState(() => {
              this.lifecycleState = state;
            });
        },
      });
    }
    const devices = deviceServicesFor(this.context.services);
    if (devices === this.devices) return;
    this.disposeSubscriptions();
    this.devices = devices;
    const desktop = devices?.desktopWindows;
    if (!desktop) return;
    void desktop.info.then(
      (info) => {
        if (this.mounted && devices === this.devices)
          this.setState(() => {
            this.info = info;
          });
      },
      (error: unknown) => this.result(String(error)),
    );
    this.subscriptions.push(
      desktop.subscribe((event) => {
        if (event.kind === 'closed') this.result('Closed ' + event.label);
        if (event.kind !== 'menu') return;
        this.setState(() => {
          this.menuActivations++;
        });
        if (event.id === 'open-tools') this.run(() => desktop.open('tools'));
        else if (event.id === 'open-dialog') this.run(() => desktop.open('dialog'));
        else this.result('Menu action received');
      }),
      desktop.onCloseRequested(() => {
        if (!this.protect) return true;
        this.result('Close request cancelled');
        return false;
      }),
    );
  }

  private result(value: string): void {
    if (this.mounted)
      this.setState(() => {
        this.status = value;
      });
  }
  private run(action: () => Promise<void>) {
    void action().catch((error: unknown) => this.result(String(error)));
  }
  private drop = (event: OsDropEvent): void => {
    this.setState(() => {
      this.dropping = event.kind === 'enter' || event.kind === 'over';
    });
    if (event.kind !== 'drop') return;
    const current = ++this.request;
    const { files, text, uris } = event.data;
    void (async () => {
      try {
        const descriptions = await Promise.all(
          files.map(async (file) => {
            const bytes = await file.readRange(0, 16);
            const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
            return file.name + ' · ' + file.size + ' bytes · ' + hex;
          }),
        );
        if (current === this.request)
          this.result(
            [
              ...descriptions,
              ...(text === undefined ? [] : ['Text: ' + text]),
              ...uris.map((uri) => 'URI: ' + uri),
            ].join('\n'),
          );
      } finally {
        await Promise.all(files.map((file) => file.release()));
      }
    })().catch((error: unknown) => {
      if (current === this.request) this.result(String(error));
    });
  };

  override build(): Widget {
    const button = (label: string, onPressed: () => void) =>
      new M.TextButton({ child: new Text(label), onPressed });
    const desktop = this.devices?.desktopWindows;
    const files = this.devices?.files;
    const drops = this.devices?.fileDrops;
    const colors = M.Theme.of(this.context).colorScheme;
    const showModal = () => {
      void M.showDialog(this.context, {
        barrierDismissible: false,
        builder: (context) =>
          new M.AlertDialog({
            title: new Text('Drop barrier'),
            content: new Text('The drop target behind this dialog is inactive.'),
            actions: [button('Dismiss drop barrier', () => Navigator.of(context).pop())],
          }),
      });
    };
    return new SingleBoxScrollView({
      child: new Padding(
        EdgeInsets.all(24),
        new Column(
          [
            new Text('Host services'),
            ...(this.info ? [new Text('Window: ' + this.info.label)] : []),
            ...(this.lifecycleState ? [new Text('Lifecycle: ' + this.lifecycleState)] : []),
            new Semantics({
              identifier: 'testbed-host-result',
              liveRegion: true,
              child: new Text(this.status),
            }),
            ...(desktop && this.info
              ? [
                  ...this.info.children.map((label) =>
                    button('Open ' + label, () => this.run(() => desktop.open(label))),
                  ),
                  ...(this.menuActivations > 0
                    ? [new Text('Menu activations: ' + this.menuActivations)]
                    : []),
                  button(this.protect ? 'Allow window close' : 'Protect this window', () =>
                    this.setState(() => {
                      this.protect = !this.protect;
                    }),
                  ),
                  ...(this.info.owner
                    ? [button('Close this window', () => this.run(() => desktop.close()))]
                    : []),
                ]
              : []),
            new M.TextField({
              id: 'host-services-editor',
              controller: this.editor,
              decoration: new M.InputDecoration({ labelText: 'Window draft' }),
            }),
            button('Open scene texture', () => {
              void Navigator.of(this.context).push(
                new M.MaterialPageRoute({
                  builder: () => new SceneTextureScreen(),
                }),
              );
            }),
            button('Open scene effects', () => {
              void Navigator.of(this.context).push(
                new M.MaterialPageRoute({
                  builder: () => new SceneEffectsScreen(),
                }),
              );
            }),
            button('Open native WebView', () => {
              void Navigator.of(this.context).push(
                new M.MaterialPageRoute({
                  builder: () => new NativeWebViewScreen(),
                }),
              );
            }),
            button('Open Core widgets', () => {
              void Navigator.of(this.context).push(
                new M.MaterialPageRoute({
                  builder: () => new CoreWidgetsScreen(),
                }),
              );
            }),
            ...(drops
              ? [
                  new OsDropTarget({
                    formats: drops.formats,
                    onEvent: this.drop,
                    child: new Semantics({
                      identifier: 'testbed-os-drop-target',
                      container: true,
                      child: new ColoredBox({
                        color: this.dropping ? colors.primaryContainer : colors.surfaceContainer,
                        child: new Padding(
                          EdgeInsets.all(24),
                          new Text('Drop ' + drops.formats.join(', ') + ' here'),
                        ),
                      }),
                    }),
                  }),
                  button('Open drop barrier', showModal),
                ]
              : []),
            ...(files
              ? [
                  button('Pick a file', () =>
                    this.run(async () => {
                      const [file] = await files.pick();
                      this.result(
                        file
                          ? file.name + ' · ' + (await file.read()).byteLength + ' bytes'
                          : 'File picker cancelled',
                      );
                    }),
                  ),
                ]
              : []),
            ...(this.devices?.osDrag
              ? [
                  new OsDragSource({
                    data: { text: 'Urivf outbound text', uris: ['https://example.org/urivf-drag'] },
                    child: new Semantics({
                      identifier: 'testbed-os-drag-source',
                      container: true,
                      child: new ColoredBox({
                        color: colors.surfaceContainer,
                        child: new Padding(EdgeInsets.all(24), new Text('Drag text and link out')),
                      }),
                    }),
                  }),
                ]
              : []),
          ],
          { crossAlign: 'stretch', spacing: 12, mainSize: 'min' },
        ),
      ),
    });
  }

  private disposeSubscriptions(): void {
    for (const subscription of this.subscriptions.splice(0))
      void subscription.dispose().catch(console.error);
  }
  override dispose(): void {
    this.request++;
    this.disposeSubscriptions();
    this.lifecycle?.dispose();
    this.editor.dispose();
    super.dispose();
    this.draft.dispose();
  }
}
