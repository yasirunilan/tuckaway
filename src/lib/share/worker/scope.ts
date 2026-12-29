// The parts of a service worker's global scope that the share worker uses.
// The app's TypeScript settings describe a page (the DOM library), and the
// worker's own library cannot be loaded beside it, so the worker names here
// exactly what it reads.

export type ExtendableEvent = { waitUntil(promise: Promise<unknown>): void };

export type FetchEvent = ExtendableEvent & { readonly request: Request; respondWith(response: Promise<Response>): void };

type Listeners = { install: ExtendableEvent; activate: ExtendableEvent; fetch: FetchEvent };

export type WorkerScope = {
  readonly location: { readonly origin: string };
  readonly caches: CacheStorage;
  readonly crypto: { randomUUID(): string };
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener<K extends keyof Listeners>(type: K, listener: (event: Listeners[K]) => void): void;
};
