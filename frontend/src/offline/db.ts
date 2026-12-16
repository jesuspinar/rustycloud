import { env } from "./env";

/**
 * The device-local database (spec 007 research R1, data-model.md "IndexedDB schema"). A small
 * promise layer over IndexedDB: one connection per page, opened on first use.
 */

export const DB_NAME = "rustycloud-offline";
export const DB_VERSION = 1;

export type StoreName = "meta" | "pending" | "copies";

let opening: Promise<IDBDatabase> | null = null;
let connection: IDBDatabase | null = null;

function upgrade(db: IDBDatabase, oldVersion: number) {
  // Each later version adds a block here, so an upgrade never needs a manual step (Principle II).
  if (oldVersion < 1) {
    db.createObjectStore("meta");
    const pending = db.createObjectStore("pending", { keyPath: ["accountKey", "path"] });
    pending.createIndex("byAccount", "accountKey");
    const copies = db.createObjectStore("copies", { keyPath: ["accountKey", "path"] });
    copies.createIndex("byAccount", "accountKey");
    copies.createIndex("byAccountOpened", ["accountKey", "openedAt"]);
  }
}

/** Opens (once) and returns the database. Rejects where IndexedDB is unavailable. */
export function openDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  const factory = env().indexedDB;
  if (!factory) return Promise.reject(new Error("IndexedDB is not available"));
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion);
    req.onsuccess = () => {
      const db = req.result;
      // Another tab opened a newer version: step aside and reload into the new code.
      db.onversionchange = () => {
        db.close();
        if (connection === db) {
          connection = null;
          opening = null;
        }
        env().reload();
      };
      connection = db;
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("The offline database is blocked by another tab"));
  });
  opening = p;
  p.catch(() => {
    if (opening === p) opening = null;
  });
  return p;
}

/** Closes the connection; the next call opens it again (tests, sign-out). */
export function closeDb() {
  connection?.close();
  connection = null;
  opening = null;
}

/** Resolves with a request's result. */
export function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/**
 * Runs `fn` in one transaction and resolves with its result once the transaction has
 * committed. `fn` may await requests of this transaction only, so it stays active.
 */
export async function tx<T>(stores: StoreName[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => Promise<T> | T): Promise<T> {
  const db = await openDb();
  const t = db.transaction(stores, mode);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error("Transaction aborted"));
  });
  let result: T;
  try {
    result = await fn(t);
  } catch (err) {
    try {
      t.abort();
    } catch {
      // Already finished.
    }
    await done.catch(() => undefined);
    throw err;
  }
  await done;
  return result;
}

/** All records of `index` matching `query`. */
export function getAllByIndex<T>(t: IDBTransaction, store: StoreName, index: string, query: IDBValidKey | IDBKeyRange): Promise<T[]> {
  return req(t.objectStore(store).index(index).getAll(query)) as Promise<T[]>;
}
