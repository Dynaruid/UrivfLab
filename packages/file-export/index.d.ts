import type { BinaryMessenger } from '@urivf/core/services/binary-messenger';

export interface FileExportRequest {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mediaType?: string;
}
export type FileExportResult = 'saved' | 'canceled' | 'download-started';
export function exportFile(
  context: { readonly binaryMessenger?: BinaryMessenger },
  input: FileExportRequest,
): Promise<FileExportResult>;
