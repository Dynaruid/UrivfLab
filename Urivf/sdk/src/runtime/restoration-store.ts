// SPDX-License-Identifier: BSD-3-Clause
import { deviceError } from './device-scope.ts';

export interface RestorationCheckpoint {
  readonly revision: number;
  readonly data: string | null;
}
export interface RestorationStore {
  read(): Promise<RestorationCheckpoint>;
  write(revision: number, data: string): Promise<number>;
}

function checkpoint(value: unknown): RestorationCheckpoint {
  const row = value as RestorationCheckpoint | undefined;
  if (row && Number.isSafeInteger(row.revision) && row.revision > 0 && typeof row.data === 'string')
    return row;
  return { revision: 0, data: null };
}

/** IndexedDB serializes compare-and-write across tabs and PWA windows for the same origin. */
export function browserRestorationStore(view: Window, key: string): RestorationStore {
  const transact = async <T>(
    mode: IDBTransactionMode,
    apply: (before: RestorationCheckpoint, store: IDBObjectStore) => T,
  ): Promise<T> => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = view.indexedDB.open('urivf.restoration', 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('checkpoints');
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction('checkpoints', mode, { durability: 'strict' });
        const store = transaction.objectStore('checkpoints');
        let result: T;
        const read = store.get(key);
        read.onsuccess = () => {
          try {
            result = apply(checkpoint(read.result), store);
          } catch (error) {
            transaction.abort();
            reject(error);
          }
        };
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () =>
          reject(transaction.error ?? deviceError('storage-error', 'Restoration write aborted'));
      });
    } finally {
      db.close();
    }
  };
  return {
    read: () => transact('readonly', (value) => value),
    write: (revision, data) =>
      transact('readwrite', (before, store) => {
        if (before.revision !== revision)
          throw deviceError('restoration-conflict', 'Another view saved this restoration scope');
        store.put({ revision: revision + 1, data }, key);
        return revision + 1;
      }),
  };
}
