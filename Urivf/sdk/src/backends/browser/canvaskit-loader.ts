// SPDX-License-Identifier: BSD-3-Clause
import type { CanvasKit } from 'canvaskit-wasm';
import { sha256 as portableSha256 } from '@noble/hashes/sha2.js';
import type { CanvasKitManifest } from './canvaskit-manifest.ts';
import { isAppUrl } from './local-url.ts';
import { canShareArrayBuffer } from './render-shared-memory.ts';

export class CanvasKitIntegrityError extends Error {}
export type CanvasKitFactory = (options: {
  locateFile: (name: string) => string;
}) => Promise<CanvasKit>;
export type CanvasKitScript = (fetchWasm: typeof fetch) => CanvasKitFactory;

export interface PreparedCanvasKit {
  readonly identity: string;
  readonly script: Blob;
  readonly wasm: Blob;
  readonly shared?: { readonly script: Blob; readonly wasm: Blob };
}

const maxArtifactBytes = 32 * 1024 * 1024;
const scriptType = 'text/javascript';
const wasmType = 'application/wasm';

export async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = crypto.subtle
    ? new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          bytes.buffer instanceof ArrayBuffer
            ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            : new Uint8Array(bytes),
        ),
      )
    : portableSha256(bytes);
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function checkCanvasKitManifest(root: URL, manifest: CanvasKitManifest): string {
  if (
    !isAppUrl(root, root) ||
    manifest?.schema !== 'urivf.canvaskit/v2' ||
    manifest.version !== '0.42.0' ||
    manifest.source !== 'npm' ||
    manifest.adapterAbi !== 1 ||
    manifest.initialMemoryBytes !== 128 * 1024 * 1024 ||
    manifest.maximumMemoryBytes !== 2 * 1024 * 1024 * 1024 ||
    (manifest.sharedMemory !== undefined &&
      (!/^[a-f0-9]{64}$/.test(manifest.sharedMemory?.wasmSha256 ?? '') ||
        !/^[a-f0-9]{64}$/.test(manifest.sharedMemory?.scriptSha256 ?? ''))) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== 2
  )
    throw new CanvasKitIntegrityError('Invalid CanvasKit runtime manifest');
  const ids = new Set<string>();
  for (const file of manifest.files) {
    if (
      !file ||
      ids.has(file.id) ||
      !['canvaskit.js', 'canvaskit.wasm'].includes(file.id) ||
      file.path !== file.id ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    )
      throw new CanvasKitIntegrityError('CanvasKit artifact identity/path/hash');
    ids.add(file.id);
  }
  const identity = ['canvaskit.js', 'canvaskit.wasm']
    .map((id) => manifest.files.find((file) => file.id === id)!.sha256)
    .join('/');
  return manifest.sharedMemory
    ? [identity, manifest.sharedMemory.wasmSha256, manifest.sharedMemory.scriptSha256].join('/')
    : identity;
}

// The pinned npm module defines (memory 2048 32768) and exports it to the same JS glue.
// Set the WebAssembly limits' shared bit, keeping its bounds, code and sole allocator intact.
// Verify both binaries. A supplier update must independently pin its shared variant.
async function sharedCanvasKitModule(
  bytes: Uint8Array<ArrayBuffer>,
  expectedHash: string,
): Promise<Blob> {
  const section = [5, 7, 1, 1, 128, 16, 128, 128, 2];
  const offset = 16809; // Memory section in canvaskit-wasm 0.42.0/bin/canvaskit.wasm.
  if (!section.every((value, index) => bytes[offset + index] === value))
    throw new CanvasKitIntegrityError('Unexpected CanvasKit memory declaration');
  bytes[offset + 3] = 3;
  if ((await sha256(bytes)) !== expectedHash)
    throw new CanvasKitIntegrityError('CanvasKit shared module hash mismatch');
  return new Blob([bytes], { type: wasmType });
}

async function sharedCanvasKitScript(script: Blob, expectedHash: string): Promise<Blob> {
  // TextDecoder and ImageData require private views in some hosts. Copy just the input span.
  const source = (await script.text())
    .replace('jb.decode(a.subarray(b,e))', 'jb.decode(a.slice(b,e))')
    .replace('Cc.decode(Ra.subarray(a,e))', 'Cc.decode(Ra.slice(a,e))')
    .replace('new ImageData(e,this.vf,this.rf)', 'new ImageData(e.slice(),this.vf,this.rf)');
  const bytes = new TextEncoder().encode(source);
  if ((await sha256(bytes)) !== expectedHash)
    throw new CanvasKitIntegrityError('CanvasKit shared script hash mismatch');
  return new Blob([bytes], { type: scriptType });
}

export async function readCanvasKit(
  root: URL,
  manifest: CanvasKitManifest,
  identity: string,
): Promise<PreparedCanvasKit> {
  const sharedMemory =
    manifest.sharedMemory && canShareArrayBuffer(globalThis) ? manifest.sharedMemory : undefined;
  let sharedWasm: Blob | undefined, sharedScript: Blob | undefined;
  const blobs = new Map(
    await Promise.all(
      manifest.files.map(async ({ id, path, sha256: expectedHash }) => {
        const url = new URL(path, root);
        if (!isAppUrl(url, root))
          throw new CanvasKitIntegrityError('CanvasKit asset escaped runtime root');
        const response = await fetch(url, { redirect: 'error' });
        if (!response.ok) throw new Error('CanvasKit HTTP ' + response.status);
        const data = new Uint8Array(await response.arrayBuffer());
        if (
          !data.byteLength ||
          data.byteLength > maxArtifactBytes ||
          (await sha256(data)) !== expectedHash
        )
          throw new CanvasKitIntegrityError('CanvasKit artifact size/hash mismatch');
        const original = new Blob([data], { type: id === 'canvaskit.js' ? scriptType : wasmType });
        if (sharedMemory) {
          if (id === 'canvaskit.wasm')
            sharedWasm = await sharedCanvasKitModule(data, sharedMemory.wasmSha256);
          else sharedScript = await sharedCanvasKitScript(original, sharedMemory.scriptSha256);
        }
        return [id, original] as const;
      }),
    ),
  );
  return Object.freeze({
    identity,
    script: blobs.get('canvaskit.js')!,
    wasm: blobs.get('canvaskit.wasm')!,
    ...(sharedWasm && sharedScript ? { shared: { wasm: sharedWasm, script: sharedScript } } : {}),
  });
}

/** A dedicated worker receives immutable Blobs from its owning document's verifier. */
export function checkPreparedCanvasKit(assets: PreparedCanvasKit, identity: string): void {
  const valid = (blob: Blob, type: string) =>
    blob instanceof Blob && blob.type === type && blob.size > 0 && blob.size <= maxArtifactBytes;
  if (
    assets?.identity !== identity ||
    !valid(assets.script, scriptType) ||
    !valid(assets.wasm, wasmType) ||
    (assets.shared !== undefined &&
      (!valid(assets.shared?.script, scriptType) || !valid(assets.shared?.wasm, wasmType)))
  )
    throw new CanvasKitIntegrityError('CanvasKit prepared artifact identity/type/size mismatch');
}

export async function instantiateCanvasKit(
  assets: PreparedCanvasKit,
  load: (script: Blob) => Promise<CanvasKitScript | undefined>,
  allowMemoryFallback = false,
): Promise<CanvasKit> {
  if (assets.shared && canShareArrayBuffer(globalThis)) {
    try {
      return await instantiateModule(
        assets.shared.script,
        assets.shared.wasm,
        load,
        allowMemoryFallback,
      );
    } catch (error) {
      if (error instanceof CanvasKitIntegrityError) throw error;
      // A realm can support a small shared memory but reject the actual CanvasKit heap.
    }
  }
  return instantiateModule(assets.script, assets.wasm, load, allowMemoryFallback);
}

async function instantiateModule(
  script: Blob,
  wasm: Blob,
  load: (script: Blob) => Promise<CanvasKitScript | undefined>,
  allowMemoryFallback: boolean,
): Promise<CanvasKit> {
  const wasmUrl = URL.createObjectURL(wasm);
  const localResponse = () => new Response(wasm, { headers: { 'Content-Type': wasmType } });
  try {
    // Check that this realm can read its object URL before entering the pinned
    // initializer, which rejects an internal promise as well as throwing on abort.
    const read = fetch(wasmUrl, { credentials: 'same-origin' }).catch((error) => {
      if (!allowMemoryFallback) throw error;
      return localResponse();
    });
    const [create, response] = await Promise.all([load(script), read]);
    let initial: Response | undefined = response;
    const factory = create?.(async (input, init) => {
      if (input !== wasmUrl) return globalThis.fetch(input, init);
      const result = initial ?? localResponse();
      initial = undefined;
      return result;
    });
    if (typeof factory !== 'function')
      throw new CanvasKitIntegrityError('CanvasKit initialization export missing');
    const runtime = await factory({
      locateFile: (name) => {
        if (name !== 'canvaskit.wasm')
          throw new CanvasKitIntegrityError('Unknown CanvasKit artifact');
        return wasmUrl;
      },
    });
    if (
      typeof runtime?.ParagraphBuilder?.MakeFromFontCollection !== 'function' ||
      typeof runtime.TypefaceFontProvider?.Make !== 'function' ||
      typeof runtime.PictureRecorder !== 'function'
    )
      throw new CanvasKitIntegrityError(
        'CanvasKit is missing the required paragraph or picture APIs',
      );
    return runtime;
  } finally {
    URL.revokeObjectURL(wasmUrl);
  }
}
