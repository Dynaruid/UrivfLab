// SPDX-License-Identifier: BSD-3-Clause
import { definePlatformPlugin } from '@urivf/sdk/platform-plugin';
import { manifest, validateExport } from './index.js';

function decodeExport(input) {
  if (!Array.isArray(input) || input.length !== 3)
    throw new TypeError('Expected file export arguments');
  const [name, bytes, mediaType] = input;
  return validateExport({ name, bytes, mediaType: mediaType === null ? undefined : mediaType });
}

export default definePlatformPlugin(
  { ...manifest, targets: ['web', 'native'] },
  {
    web: ({ document }) => ({
      methods: {
        save(input, signal) {
          const { name, bytes, mediaType } = decodeExport(input);
          signal.throwIfAborted();
          const view = document?.defaultView;
          if (!view || view.closed)
            throw new Error('File export requires an open application view');
          const url = view.URL.createObjectURL(new view.Blob([bytes], { type: mediaType }));
          const link = document.createElement('a');
          link.href = url;
          link.download = name;
          try {
            document.body.append(link);
            link.click();
          } finally {
            link.remove();
            view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
          }
          return 'download-started';
        },
      },
    }),
    native: ({ invokeNative }) => ({
      methods: {
        async save(input, signal) {
          const { name, bytes } = decodeExport(input);
          signal.throwIfAborted();
          const result = await invokeNative('plugin:urivf-file-export|save_file', {
            name,
            bytes: Array.from(bytes),
          });
          if (result !== 'saved' && result !== 'canceled')
            throw new Error('Invalid native file export result');
          return result;
        },
      },
    }),
  },
);
