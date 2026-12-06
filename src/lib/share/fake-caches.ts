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
