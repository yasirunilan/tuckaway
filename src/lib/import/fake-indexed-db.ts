// An in-memory IndexedDB for tests: the few calls src/lib/import/device-store.ts
// makes, in a browser's order. A request's answer comes in a task of its own,
// and its transaction completes in a later one.

type Handler = (() => void) | null;

function request<T>(work: () => T, first?: () => void) {
  const call = { result: undefined as T | undefined, error: null as unknown, onsuccess: null as Handler, onerror: null as Handler, onupgradeneeded: null as Handler };
  setTimeout(() => {
    try {
      call.result = work();
    } catch (error) {
      call.error = error;
      call.onerror?.();
      return;
    }
    if (first) call.onupgradeneeded?.();
    call.onsuccess?.();
  }, 0);
  return call;
}

export class FakeIndexedDb {
  /** Each database's stores, by name, each with its records by key. */
  readonly databases = new Map<string, Map<string, Map<unknown, unknown>>>();
  /** The version each opening asked for. */
  readonly versions: (number | undefined)[] = [];
  /** Set, every opening fails with it, as in a browser that refuses storage. */
  refusal: Error | null = null;

  open(name: string, version?: number) {
    this.versions.push(version);
    const isNew = !this.databases.has(name);
    return request(
      () => {
        if (this.refusal) throw this.refusal;
        const stores = this.databases.get(name) ?? new Map<string, Map<unknown, unknown>>();
        this.databases.set(name, stores);
        return {
          objectStoreNames: { contains: (store: string) => stores.has(store) },
          createObjectStore: (store: string) => void stores.set(store, new Map()),
          close: () => {},
          transaction: () => {
            const transaction = { error: null, oncomplete: null as Handler, onerror: null as Handler, onabort: null as Handler, objectStore: (store: string) => access(stores.get(store)!) };
            const access = (records: Map<unknown, unknown>) => {
              const run = <T>(work: () => T) => {
                const call = request(work);
                setTimeout(() => setTimeout(() => transaction.oncomplete?.(), 0), 0);
                return call;
              };
              return {
                getAll: () => run(() => [...records.values()]),
                put: (record: { importId: string }) => run(() => void records.set(record.importId, record)),
                delete: (key: unknown) => run(() => void records.delete(key)),
                clear: () => run(() => records.clear()),
              };
            };
            return transaction;
          },
        };
      },
      isNew ? () => {} : undefined,
    );
  }

  /** The import records on this device. */
  get imports(): Map<unknown, unknown> {
    const stores = this.databases.get("tuckaway-imports") ?? new Map<string, Map<unknown, unknown>>();
    this.databases.set("tuckaway-imports", stores);
    const records = stores.get("imports") ?? new Map<unknown, unknown>();
    stores.set("imports", records);
    return records;
  }

  /** As the browser's type, for code that takes one. */
  asFactory(): IDBFactory {
    return this as unknown as IDBFactory;
  }
}
