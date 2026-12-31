// An in-memory Cache Storage for tests of the share inbox and the service
// worker. Keys are kept as absolute addresses on ORIGIN, as a browser does.

export const ORIGIN = "http://localhost:3000";

type Stored = { body: Blob; headers: [string, string][] };

const keyOf = (key: RequestInfo | URL) => new URL(typeof key === "string" || key instanceof URL ? key : key.url, ORIGIN).href;

export class FakeCache {
  readonly entries = new Map<string, Stored>();

  async put(key: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(keyOf(key), { body: await response.blob(), headers: [...response.headers] });
  }

  async match(key: RequestInfo | URL): Promise<Response | undefined> {
    const stored = this.entries.get(keyOf(key));
    return stored ? new Response(stored.body, { headers: stored.headers }) : undefined;
  }

  async delete(key: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(keyOf(key));
  }

  async keys(): Promise<{ url: string }[]> {
    return [...this.entries.keys()].map((url) => ({ url }));
  }

  /** The stored keys as paths, sorted, for comparing in a test. */
  paths(): string[] {
    return [...this.entries.keys()].map((url) => new URL(url).pathname).sort();
  }
}

/** From now on the file at this path is found as before, but its bytes can't be read. */
export function breakFile(cache: FakeCache, path: string): void {
  const match = cache.match.bind(cache);
  const fails = () => Promise.reject(new DOMException("The file could not be read.", "NotReadableError"));
  cache.match = async (key) => {
    const response = await match(key);
    if (!response || keyOf(key) !== keyOf(path)) return response;
    const file = Object.assign(await response.blob(), { arrayBuffer: fails, text: fails });
    return Object.assign(response, { blob: async () => file });
  };
}

export class FakeCacheStorage {
  readonly caches = new Map<string, FakeCache>();

  async open(name: string): Promise<FakeCache> {
    let cache = this.caches.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.caches.set(name, cache);
    }
    return cache;
  }

  async has(name: string): Promise<boolean> {
    return this.caches.has(name);
  }

  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }

  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }

  /** As the browser's type, for code that takes one. */
  asCacheStorage(): CacheStorage {
    return this as unknown as CacheStorage;
  }
}
