// Where this device keeps its import records: one object store in IndexedDB.
// What a record holds, and who may read one, are in ./manifest.ts. Apart from
// it, and with no imports, because the share worker clears the records after
// a sign-out (src/lib/share/worker/, USE-389) and never reads one.

const DB_NAME = "tuckaway-imports";
const STORE = "imports";

function request<T>(call: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    call.onsuccess = () => resolve(call.result);
    call.onerror = () => reject(call.error);
  });
}

function openDatabase(): Promise<IDBDatabase> {
  const opening = indexedDB.open(DB_NAME, 1);
  opening.onupgradeneeded = () => {
    if (!opening.result.objectStoreNames.contains(STORE)) opening.result.createObjectStore(STORE, { keyPath: "importId" });
  };
  return request(opening);
}

/** Runs one call on the store in a transaction of its own, and resolves once that is complete. */
export async function withStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(STORE, mode);
    const result = await request(work(transaction.objectStore(STORE)));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    return result;
  } finally {
    db.close();
  }
}

/** Every import record on this device goes, whoever's: after a sign-out, a session ended from elsewhere, or an account stopped or deleted. Never throws. */
export async function clearAllImportRecords(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    await withStore("readwrite", (store) => store.clear());
  } catch {
    // Expires within 7 days, and is never shown to another account.
  }
}
