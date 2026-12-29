// SPDX-License-Identifier: BSD-3-Clause
// The WASI SDK whose C++ library Skia is built with: the one `WASI_SDK_PATH` names, or the pinned
// release, installed into the tool cache when it is absent.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { canonicalPath } from '@urivf/tooling-contracts/node-files';
import { extract } from 'tar';
import { buildStage } from '../sdk/tooling/cli/src/build-cache.mjs';
import {
  ensureDirectory,
  publishDirectoryWithRetry,
  removeDirectory,
} from '../sdk/tooling/cli/src/publication.mjs';
import { workspaceRoot } from './sdk-lock.mjs';

/** The major release a build takes, from either place. */
export const wasiSdkMajor = '33';
const release = wasiSdkMajor + '.0';
const directory = path.join(workspaceRoot, 'Urivf/.cache/wasi-sdk');
/** The published archives, by the platform and architecture of Node. */
const archives = {
  'win32-x64': {
    system: 'x86_64-windows',
    bytes: 655445038,
    sha256: 'df14ca2a2127c2d6b6be07e6f5549b3af9c1b3c0112430c200a4749970c59f06',
  },
  'win32-arm64': {
    system: 'arm64-windows',
    bytes: 656888750,
    sha256: '2f457a62da1ce1a55e2ba77c450401b3551f27f04f0a87112b74c5aa8dd9504f',
  },
  'linux-x64': {
    system: 'x86_64-linux',
    bytes: 193563606,
    sha256: '0ba8b5bfaeb2adf3f29bab5841d76cf5318ab8e1642ea195f88baba1abd47bce',
  },
  'linux-arm64': {
    system: 'arm64-linux',
    bytes: 193332886,
    sha256: '4f98ee738c7abb45c81a94d1461fc53cc569d1cd01498951c8184d841a027844',
  },
  'linux-riscv64': {
    system: 'riscv64-linux',
    bytes: 192522727,
    sha256: 'f0399061bbedb918bc32f0c311bb3a140f5eafc4ea8cdd0d5fc18f283a42d8b3',
  },
  'darwin-x64': {
    system: 'x86_64-macos',
    bytes: 183982696,
    sha256: '18f3f201ba9734e6a4455b0b6410690395a55e9ffa9f6f5066f66083a94b93b3',
  },
  'darwin-arm64': {
    system: 'arm64-macos',
    bytes: 181708059,
    sha256: '85c997a2665ead91673b5bb88b7d0df3fc8900df3bfa244f720d478187bbdc78',
  },
};
const archive = archives[`${process.platform}-${process.arch}`];

/** The release at `sdk`, or nothing when it is not a whole SDK of the major release. */
export function wasiSdkRelease(sdk) {
  let version;
  try {
    version = fs.readFileSync(path.join(sdk, 'VERSION'), 'utf8').split('\n')[0].trim();
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  const clang = path.join(sdk, 'bin', process.platform === 'win32' ? 'clang.exe' : 'clang');
  const whole = [clang, path.join(sdk, 'share/wasi-sysroot/include')].every((file) =>
    fs.existsSync(file),
  );
  return whole && version.startsWith(wasiSdkMajor + '.') ? version : undefined;
}

/** The SDK a build uses, when it is there. */
export function findWasiSdk() {
  // Skia's build runs again when the spelling of this path changes.
  const sdk = canonicalPath(process.env.WASI_SDK_PATH ?? directory);
  if (wasiSdkRelease(sdk)) return sdk;
}

/** Why a build can neither find nor install the SDK, or nothing when it can. */
export function wasiSdkProblem() {
  if (findWasiSdk()) return;
  // A folder the user names is theirs: no build writes to it.
  if (process.env.WASI_SDK_PATH !== undefined)
    return (
      `WASI SDK ${wasiSdkMajor} at WASI_SDK_PATH (${process.env.WASI_SDK_PATH}): correct the ` +
      'path, or unset it to have the build install the SDK'
    );
  if (!archive)
    return (
      `WASI SDK ${wasiSdkMajor}, which has no release for ${process.platform} ${process.arch}: ` +
      'set WASI_SDK_PATH to one built for it'
    );
}

/**
 * Makes the symbolic links of an archive unpacked at `root`, each `[path in the archive, target]`.
 * `tar` refuses a link to a link, and the tools of the SDK for Linux and macOS are such links
 * (`clang++` to `clang` to `clang-22`). A link that stands or leads outside `root` is refused.
 */
function linkInside(root, links) {
  const top = fs.realpathSync.native(root);
  const inside = (file) => !/^\.\.(?:[\\/]|$)/.test(path.relative(top, file));
  const made = [];
  for (const [name, target] of links) {
    const at = path.join(top, ...name.split('/').slice(1));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    if (path.isAbsolute(target) || !inside(fs.realpathSync.native(path.dirname(at))))
      throw Error('The archive holds a link outside itself: ' + name);
    fs.symlinkSync(target, at);
    made.push([name, at]);
  }
  // Once all stand, where each leads is known: a link may name one made after it.
  for (const [name, at] of made) {
    let end;
    try {
      end = fs.realpathSync.native(at);
    } catch {
      throw Error('The archive holds a link to nothing: ' + name);
    }
    if (!inside(end)) throw Error('The archive holds a link outside itself: ' + name);
  }
}

/**
 * Downloads the archive, checks it against its pinned size and digest, and puts what it holds at
 * `destination`. Interrupted or refused, it leaves `destination` as it was.
 */
export async function installArchive({ url, bytes, sha256 }, destination, signal) {
  const parent = ensureDirectory(path.dirname(destination));
  const stage = fs.mkdtempSync(destination + '-');
  const file = stage + '.tar.gz';
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) throw Error(`Download failed with status ${response.status}: ${url}`);
    const hash = createHash('sha256');
    let received = 0;
    await pipeline(
      response.body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          received += chunk.byteLength;
          yield chunk;
        }
      },
      fs.createWriteStream(file, { flags: 'wx' }),
      { signal },
    );
    if (received !== bytes || hash.digest('hex') !== sha256)
      throw Error('Download does not match its pinned digest: ' + url);
    const input = fs.createReadStream(file, { signal });
    const links = [];
    await extract({
      input,
      cwd: stage,
      strict: true,
      strip: 1,
      filter: (name, entry) =>
        entry.type !== 'SymbolicLink' || (links.push([name, entry.linkpath]), false),
    });
    linkInside(stage, links);
    await publishDirectoryWithRetry(stage, destination, signal);
  } finally {
    fs.rmSync(file, { force: true, maxRetries: 5, retryDelay: 100 });
    removeDirectory(stage, parent);
  }
}

/** The SDK a build uses, installed into the tool cache when it is absent. */
export async function wasiSdkDirectory(signal) {
  const found = findWasiSdk();
  if (found) return found;
  const problem = wasiSdkProblem();
  if (problem) throw Error('The build needs ' + problem);
  const start = performance.now();
  const url =
    `https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${wasiSdkMajor}/` +
    `wasi-sdk-${release}-${archive.system}.tar.gz`;
  console.log(`Installing WASI SDK ${release} (${Math.round(archive.bytes / 1e6)} MB) from ${url}`);
  await installArchive({ url, ...archive }, directory, signal);
  const installed = findWasiSdk();
  if (!installed) throw Error('SDK tool cache does not contain WASI SDK ' + release);
  buildStage('wasi-sdk', start, { reason: 'the tool cache did not hold it' });
  return installed;
}
