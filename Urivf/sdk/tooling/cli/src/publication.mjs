// SPDX-License-Identifier: BSD-3-Clause
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export function ownedDirectory(directory) {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory() || path.relative(directory, fs.realpathSync(directory)) !== '')
    throw new Error('Expected an ordinary directory: ' + directory);
}

export function ensureDirectory(directory) {
  let parent = directory;
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  ownedDirectory(parent);
  fs.mkdirSync(directory, { recursive: true });
  ownedDirectory(directory);
  return directory;
}

export function removeDirectory(directory, parent) {
  if (path.dirname(directory) !== parent) throw new Error('Unexpected staging path: ' + directory);
  if (fs.lstatSync(directory, { throwIfNoEntry: false })) {
    ownedDirectory(directory);
    fs.rmSync(directory, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * Runs `run` as the only build or supply operation of `app`. A second one fails at once, unless
 * `wait` is given: it then takes its turn, until that signal aborts.
 */
export async function withPublicationLock(app, run, { wait } = {}) {
  const key = createHash('sha256')
    .update(process.platform === 'win32' ? app.toLowerCase() : app)
    .digest('hex')
    .slice(0, 32);
  const socketName = 'urivf-publish-' + key;
  const handle =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + socketName
      : process.platform === 'linux'
        ? '\0' + socketName
        : path.join('/tmp', socketName + '-' + (process.getuid?.() ?? os.userInfo().username));
  const server = net.createServer((connection) => connection.destroy());
  for (;;) {
    wait?.throwIfAborted();
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(handle, () => {
          server.off('error', reject);
          resolve();
        });
      });
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      if (!wait) throw new Error('Another Urivf build or supply operation owns ' + app);
      await delay(100, undefined, { signal: wait });
    }
  }
  try {
    return await run();
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

export function publishDirectory(stage, destination) {
  const parent = path.dirname(destination);
  if (path.dirname(stage) !== parent)
    throw new Error('Publication staging must be beside its destination');
  ownedDirectory(stage);
  const previous = path.join(parent, '.previous-' + randomUUID());
  const exists = fs.lstatSync(destination, { throwIfNoEntry: false });
  try {
    if (exists) {
      ownedDirectory(destination);
      fs.renameSync(destination, previous);
    }
    try {
      if (exists && process.platform === 'win32') {
        // Windows can move a directory containing a running EXE, but cannot delete that EXE.
        // Check the original files after the move, before publishing or deleting any of them.
        for (const entry of fs.readdirSync(previous, { withFileTypes: true })) {
          if (entry.isFile() && /\.exe$/i.test(entry.name)) {
            fs.closeSync(fs.openSync(path.join(previous, entry.name), 'r+'));
          }
        }
      }
      fs.renameSync(stage, destination);
    } catch (error) {
      if (exists) fs.renameSync(previous, destination);
      throw error;
    }
  } catch (error) {
    throw new Error(
      'Could not publish ' + destination + '. Close any running copy and retry. ' + error.message,
      { cause: error },
    );
  }
  if (exists) removeDirectory(previous, parent);
}

export async function publishDirectoryWithRetry(stage, destination, signal) {
  const hadDestination = fs.existsSync(destination);
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      publishDirectory(stage, destination);
      return;
    } catch (error) {
      const cause = error.cause;
      // Retry only an uncommitted rename. Publication restores the old directory
      // before returning a failed staging rename, when there was a previous build.
      if (
        process.platform !== 'win32' ||
        attempt === 3 ||
        cause?.syscall !== 'rename' ||
        (cause.path !== stage && cause.path !== destination) ||
        !['EACCES', 'EBUSY', 'EPERM'].includes(cause.code) ||
        !fs.existsSync(stage) ||
        fs.existsSync(destination) !== hadDestination
      )
        throw error;
      await delay(250 * (attempt + 1), undefined, { signal });
    }
  }
}

export async function withSignals(run) {
  const controller = new AbortController();
  const signals = ['SIGINT', 'SIGTERM', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])];
  const cancel = () =>
    controller.abort(Object.assign(new Error('Command interrupted'), { exitCode: 130 }));
  for (const signal of signals) process.on(signal, cancel);
  try {
    return await run(controller.signal);
  } finally {
    for (const signal of signals) process.off(signal, cancel);
  }
}
