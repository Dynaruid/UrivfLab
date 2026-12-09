# Urivf file export

Install `@urivf/file-export` from the SDK supply and add it to `urivf.packages` in the app manifest. For desktop, add `urivf-file-export:allow-save-file` to `pluginPermissions` on each window that can export. Run `urivf prepare --target windows --update-lock` or the corresponding macOS or Linux command after adding or removing the plugin.

Call the API from the export button's handler, using the current widget's services or application messenger.

```ts
import { exportFile } from '@urivf/file-export';

const result = await exportFile(context.services, {
  name: 'report.txt',
  bytes: new TextEncoder().encode('Urivf export\n'),
  mediaType: 'text/plain',
});
```

Desktop returns `saved` after writing the chosen file and `canceled` when the user dismisses the dialog. Web returns `download-started` when the browser receives the request. Each export accepts up to 800 KiB. Remove the package from `urivf.packages` and remove the window grant when uninstalling it.
