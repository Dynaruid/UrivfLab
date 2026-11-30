// SPDX-License-Identifier: BSD-3-Clause
import { describeError } from '@urivf/core/foundation/errors';
import { ValueKey } from '@urivf/core/foundation/key';
import { BorderRadius } from '@urivf/core/framework/painting/border-radius';
import { BoxDecoration } from '@urivf/core/framework/painting/box-decoration';
import { Border } from '@urivf/core/framework/painting/box-border';
import { EdgeInsets } from '@urivf/core/framework/painting/edge-insets';
import { TextStyle } from '@urivf/core/framework/painting/text-style';
import {
  Column,
  Expanded,
  Padding,
  Row,
  SizedBox,
  Text,
} from '@urivf/core/framework/widgets/basic';
import { Container } from '@urivf/core/framework/widgets/container';
import { State, StatefulWidget } from '@urivf/core/framework/widgets/framework';
import type { BuildContext, Widget } from '@urivf/core/framework/widgets/framework';
import { Image } from '@urivf/core/framework/widgets/image';
import { Semantics } from '@urivf/core/framework/widgets/semantics';
import { TickerMode } from '@urivf/core/framework/widgets/ticker-mode';
import { Color } from '@urivf/core/ui/color';
import { FontWeight } from '@urivf/core/ui/typography';
import {
  CupertinoActivityIndicator,
  CupertinoButton,
  CupertinoColors,
  CupertinoIcons,
  Icon,
} from '@urivf/cupertino/widgets';
import { deviceServicesFor } from '@urivf/sdk/devices';
import type { DeviceFile, DeviceFileOptions, DroppedDeviceFile } from '@urivf/sdk/devices';
import { OsDropTarget } from '@urivf/sdk/os-drop';
import type { OsDropEvent } from '@urivf/sdk/os-drop';
import { color, scrollPage } from './layout.ts';

const maxFiles = 8;
const maxPreviewCharacters = 4000;
const chunkBytes = 64 * 1024;
const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];
const textExtensions = ['txt', 'md', 'csv', 'json', 'log'];
const pickerOptions: DeviceFileOptions = {
  multiple: true,
  filters: [{ name: 'Images and text', extensions: [...imageExtensions, ...textExtensions] }],
};

interface Preview {
  readonly id: number;
  readonly name: string;
  readonly size: number;
  readonly data:
    | { readonly bytes: Uint8Array }
    | { readonly text: string; readonly truncated: boolean };
}

async function readPreview(file: DeviceFile, id: number, signal: AbortSignal): Promise<Preview> {
  const extension = file.name.includes('.') ? file.name.split('.').at(-1)!.toLowerCase() : '';
  const image = imageExtensions.includes(extension);
  if (!image && !textExtensions.includes(extension))
    throw new Error('지원하지 않는 파일 형식입니다.');
  const limit = image ? 10 : 1;
  if (file.size === null || file.size > limit * 1024 * 1024)
    throw new Error('파일 크기를 확인할 수 없거나 최대 ' + limit + ' MiB를 초과했습니다.');
  const bytes = new Uint8Array(file.size);
  for (let offset = 0; offset < bytes.length;) {
    signal.throwIfAborted();
    const chunk = await file.readRange(offset, Math.min(chunkBytes, bytes.length - offset), signal);
    if (chunk.length === 0) throw new Error('파일을 끝까지 읽지 못했습니다.');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  signal.throwIfAborted();
  if (image) return { id, name: file.name, size: file.size, data: { bytes } };
  let text: string;
  try {
    const encoding =
      bytes[0] === 255 && bytes[1] === 254
        ? 'utf-16le'
        : bytes[0] === 254 && bytes[1] === 255
          ? 'utf-16be'
          : 'utf-8';
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error('UTF-8 또는 BOM이 있는 UTF-16 텍스트 파일을 선택하세요.');
  }
  if (text.includes('\0')) throw new Error('텍스트 파일에 바이너리 데이터가 포함되어 있습니다.');
  const truncated = text.length > maxPreviewCharacters;
  const last = text.charCodeAt(maxPreviewCharacters - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxPreviewCharacters - 1 : maxPreviewCharacters;
  return {
    id,
    name: file.name,
    size: file.size,
    data: { text: truncated ? text.slice(0, end) : text, truncated },
  };
}

export class FileUploadPage extends StatefulWidget {
  override createState(): State<FileUploadPage> {
    return new FileUploadState();
  }
}

class FileUploadState extends State<FileUploadPage> {
  private readonly lifetime = new AbortController();
  private readonly previews: Preview[] = [];
  private nextId = 0;
  private status = '이미지와 텍스트 파일을 선택해 보세요.';
  private hovering = false;
  private busy = false;

  private async loadFiles(
    choose: () => Promise<readonly DeviceFile[]>,
    initial: string,
    dropped?: readonly DroppedDeviceFile[],
  ): Promise<void> {
    try {
      if (!this.mounted || this.busy) return;
      this.setState(() => {
        this.busy = true;
        this.hovering = false;
        this.status = initial;
      });
      const signal = this.lifetime.signal;
      try {
        const files = await choose();
        signal.throwIfAborted();
        if (!files.length) {
          this.setState(() => {
            this.status = '파일 선택을 취소했습니다.';
          });
          return;
        }
        let added = 0;
        const errors: string[] = [];
        for (const file of files) {
          if (this.previews.length >= maxFiles) {
            errors.push('최대 ' + maxFiles + '개까지 추가할 수 있습니다.');
            break;
          }
          try {
            const preview = await readPreview(file, ++this.nextId, signal);
            this.setState(() => {
              this.previews.push(preview);
            });
            added++;
          } catch (error) {
            signal.throwIfAborted();
            errors.push(file.name + ' · ' + describeError(error));
          }
        }
        this.setState(() => {
          this.status = [
            added + '개 파일 추가 · 현재 ' + this.previews.length + '개',
            ...errors,
          ].join('\n');
        });
      } catch (error) {
        if (this.mounted)
          this.setState(() => {
            this.status = '파일 읽기 실패 · ' + describeError(error);
          });
      } finally {
        if (this.mounted)
          this.setState(() => {
            this.busy = false;
          });
      }
    } finally {
      if (dropped) await Promise.allSettled(dropped.map((file) => file.release()));
    }
  }

  private readonly receive = (event: OsDropEvent): void => {
    if (event.kind === 'drop') {
      const { files } = event.data;
      void this.loadFiles(async () => files, '드롭한 파일을 읽는 중…', files);
      return;
    }
    const hovering = !this.busy && event.kind !== 'leave';
    if (this.hovering !== hovering)
      this.setState(() => {
        this.hovering = hovering;
      });
  };

  override build(context: BuildContext): Widget {
    const active = TickerMode.of(context);
    const devices = deviceServicesFor(context.services);
    const picker = devices?.files;
    const canDrop = devices?.fileDrops?.formats.includes('files') === true;
    const hovering = active && this.hovering;
    const blue = color(context, CupertinoColors.systemBlue);
    const secondary = new TextStyle({
      color: color(context, CupertinoColors.secondaryLabel),
      fontSize: 13,
    });
    return new OsDropTarget({
      enabled: active && canDrop,
      formats: ['files'],
      onEvent: this.receive,
      child: scrollPage(
        context,
        'File Upload',
        [
          new Text('파일 업로드 예제', {
            style: new TextStyle({ fontSize: 26, fontWeight: FontWeight.bold }),
          }),
          new SizedBox(undefined, 8),
          new Text('이미지와 텍스트 파일을 이 페이지에서 미리 봅니다.', { style: secondary }),
          new SizedBox(undefined, 20),
          new Container({
            padding: EdgeInsets.all(24),
            decoration: new BoxDecoration({
              color: hovering
                ? new Color(blue).withValues({ alpha: 0.12 }).toARGB32()
                : color(context, CupertinoColors.secondarySystemGroupedBackground),
              border: Border.all({
                color: hovering ? blue : color(context, CupertinoColors.separator),
                width: hovering ? 2 : 1,
              }),
              borderRadius: BorderRadius.circular(16),
            }),
            child: new Column(
              [
                new Icon(CupertinoIcons.tray_arrow_up, { size: 44, color: new Color(blue) }),
                new Text(hovering ? '파일을 놓아 주세요' : '이미지 또는 텍스트 파일 추가', {
                  textAlign: 'center',
                  style: new TextStyle({ fontSize: 20, fontWeight: FontWeight.w600 }),
                }),
                new Text(
                  canDrop
                    ? '이 페이지에 파일을 놓거나 아래에서 선택하세요.'
                    : '아래 버튼에서 파일을 선택하세요.',
                  {
                    textAlign: 'center',
                    style: secondary,
                  },
                ),
                CupertinoButton.filled({
                  child: new Text('파일 선택'),
                  onPressed:
                    this.busy || !picker
                      ? null
                      : () => {
                          void this.loadFiles(
                            () => picker.pick(pickerOptions, this.lifetime.signal),
                            '파일을 선택하는 중…',
                          );
                        },
                }),
                ...(this.busy ? [new CupertinoActivityIndicator()] : []),
              ],
              { crossAlign: 'center', spacing: 12 },
            ),
          }),
          new SizedBox(undefined, 12),
          new Text(
            'PNG · JPG · JPEG · GIF · WEBP · BMP / TXT · MD · CSV · JSON · LOG\n이미지 최대 10 MiB · 텍스트 최대 1 MiB · 총 8개',
            {
              style: secondary,
            },
          ),
          new SizedBox(undefined, 12),
          new Semantics({ liveRegion: true, child: new Text(this.status) }),
          new SizedBox(undefined, 12),
          new Row([
            new Expanded(
              new Text('추가한 파일 (' + this.previews.length + ')', {
                style: new TextStyle({ fontWeight: FontWeight.w600 }),
              }),
            ),
            new CupertinoButton({
              child: new Text('모두 지우기'),
              onPressed:
                this.busy || !this.previews.length
                  ? null
                  : () =>
                      this.setState(() => {
                        this.previews.length = 0;
                        this.status = '목록을 비웠습니다.';
                      }),
            }),
          ]),
          ...(this.previews.length
            ? this.previews.map((file) => this.card(context, file, blue, secondary))
            : [
                new Text('추가한 파일이 여기에 표시됩니다.', {
                  textAlign: 'center',
                  style: secondary,
                }),
              ]),
        ],
        EdgeInsets.all(20),
      ),
    });
  }

  private card(context: BuildContext, file: Preview, blue: number, secondary: TextStyle): Widget {
    const { data } = file;
    const image = 'bytes' in data;
    return new Padding(
      EdgeInsets.only({ bottom: 12 }),
      new Container({
        padding: EdgeInsets.all(16),
        decoration: new BoxDecoration({
          color: color(context, CupertinoColors.secondarySystemGroupedBackground),
          borderRadius: BorderRadius.circular(16),
        }),
        child: new Column(
          [
            new Row(
              [
                new Icon(image ? CupertinoIcons.photo : CupertinoIcons.doc_text, {
                  color: new Color(blue),
                }),
                new Expanded(
                  new Column(
                    [
                      new Text(file.name, {
                        maxLines: 2,
                        overflow: 'ellipsis',
                        style: new TextStyle({ fontWeight: FontWeight.w600 }),
                      }),
                      new Text(
                        file.size.toLocaleString() + ' bytes · ' + (image ? '이미지' : '텍스트'),
                        { style: secondary },
                      ),
                    ],
                    { crossAlign: 'start' },
                  ),
                ),
                new CupertinoButton({
                  child: new Text('삭제'),
                  onPressed: this.busy
                    ? null
                    : () =>
                        this.setState(() => {
                          this.previews.splice(this.previews.indexOf(file), 1);
                        }),
                }),
              ],
              { spacing: 10 },
            ),
            image
              ? Image.memory(data.bytes, {
                  height: 220,
                  fit: 'contain',
                  cacheWidth: 1024,
                  semanticLabel: file.name,
                  errorBuilder: () => new Text('이미지 미리보기에 실패했습니다.'),
                })
              : new Text(data.text),
            ...(!image && data.truncated
              ? [new Text('미리보기는 처음 4,000자까지 표시합니다.', { style: secondary })]
              : []),
          ],
          { crossAlign: 'stretch', spacing: 12 },
        ),
      }),
      new ValueKey(file.id),
    );
  }

  override dispose(): void {
    this.lifetime.abort();
    super.dispose();
  }
}
