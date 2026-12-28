// SPDX-License-Identifier: BSD-3-Clause

/** What the header of an encoded image says, as the renderer's module read it. */
export interface EncodedImageHeader {
  readonly mediaType: string;
  /** Size of the picture as it stands upright. */
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
  /** The file stores the picture turned or mirrored, and says how to stand it upright. */
  readonly oriented: boolean;
}

/** Frames of one encoded image, decoded by the browser off the main thread. */
export interface BrowserImageFrames {
  /** Frame `index` whole, as sRGB RGBA rows with straight alpha at the image's own size. */
  decode(index: number): Promise<Uint8Array<ArrayBuffer>>;
  /** Stops a decode in flight, which then rejects. */
  close(): void;
}

let rgbaCopy: boolean | undefined;

/** Whether a decoded frame copies out as sRGB RGBA whatever format the browser decoded to. */
function copiesRgba(): boolean {
  if (rgbaCopy !== undefined) return rgbaCopy;
  let frame: VideoFrame | undefined;
  try {
    // Bindings that do not know the members ignore them, so reading them is the probe.
    frame = new VideoFrame(new Uint8Array(4), {
      format: 'RGBA',
      timestamp: 0,
      codedWidth: 1,
      codedHeight: 1,
    });
    let format = false,
      colorSpace = false;
    const size = frame.allocationSize({
      get format(): VideoPixelFormat {
        format = true;
        return 'RGBA';
      },
      get colorSpace(): PredefinedColorSpace {
        colorSpace = true;
        return 'srgb';
      },
    });
    rgbaCopy = format && colorSpace && size === 4;
  } catch {
    rgbaCopy = false;
  } finally {
    frame?.close();
  }
  return rgbaCopy;
}

/** A 1x1 PNG of the colour (64, 128, 255) at alpha 128. */
const probe = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNwaPjfAAAFAwJAzDh7qQAAAABJRU5ErkJggg==',
  ),
  (character) => character.charCodeAt(0),
);
let straight: Promise<boolean> | undefined;

/**
 * Whether this browser gives a decoded frame with straight alpha, checked once a page on a
 * pixel whose answer is known. A browser that multiplies by alpha before it copies would
 * darken every translucent image, so its decoder is not used.
 */
function decodesStraight(): Promise<boolean> {
  return (straight ??= (async () => {
    try {
      const frames = await open(probe, {
        mediaType: 'image/png',
        width: 1,
        height: 1,
        frameCount: 1,
        oriented: false,
      });
      if (!frames) return false;
      try {
        const [red, green, blue, alpha] = await frames.decode(0);
        return red === 64 && green === 128 && blue === 255 && alpha === 128;
      } finally {
        frames.close();
      }
    } catch {
      return false;
    }
  })());
}

/**
 * Opens the browser's decoder for an image, or resolves with `undefined` when the module's
 * codec must decode it: the browser has no decoder for the type, cannot copy frames out as
 * sRGB RGBA or multiplies them by alpha, the file is stored turned, or the browser reads
 * another frame count than the header. The header stays the one source of size, frame count,
 * repetitions and durations, so they do not depend on the browser.
 */
export async function openBrowserImage(
  bytes: Uint8Array,
  header: EncodedImageHeader,
): Promise<BrowserImageFrames | undefined> {
  if (
    typeof ImageDecoder !== 'function' ||
    typeof VideoFrame !== 'function' ||
    header.oriented ||
    !copiesRgba() ||
    !(await decodesStraight())
  )
    return;
  return open(bytes, header);
}

async function open(
  bytes: Uint8Array,
  header: EncodedImageHeader,
): Promise<BrowserImageFrames | undefined> {
  let decoder: ImageDecoder | undefined;
  try {
    if (!(await ImageDecoder.isTypeSupported(header.mediaType))) return;
    // The module multiplies by alpha itself, with the rounding every other image gets. The
    // DOM types of this TypeScript leave the member out of the dictionary.
    const init: ImageDecoderInit & { premultiplyAlpha: 'none' } = {
      type: header.mediaType,
      data: bytes,
      premultiplyAlpha: 'none',
    };
    decoder = new ImageDecoder(init);
    await decoder.completed;
    await decoder.tracks.ready;
    if (decoder.tracks.selectedTrack?.frameCount !== header.frameCount) {
      decoder.close();
      return;
    }
  } catch {
    decoder?.close();
    return;
  }
  const opened = decoder,
    { width, height } = header;
  let closed = false;
  return {
    async decode(index) {
      if (closed) throw new Error('The image decoder is closed');
      const { image, complete } = await opened.decode({
        frameIndex: index,
        completeFramesOnly: true,
      });
      try {
        if (!complete || image.displayWidth !== width || image.displayHeight !== height)
          throw new Error(
            `The browser decoded a ${image.displayWidth}x${image.displayHeight} frame of a ` +
              `${width}x${height} image`,
          );
        const pixels = new Uint8Array(width * height * 4);
        await image.copyTo(pixels, {
          layout: [{ offset: 0, stride: width * 4 }],
          format: 'RGBA',
          colorSpace: 'srgb',
        });
        return pixels;
      } finally {
        image.close();
      }
    },
    close() {
      if (closed) return;
      closed = true;
      opened.close();
    },
  };
}
