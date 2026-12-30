// The parts of a service worker's global scope that the share worker uses.
// The app's TypeScript settings describe a page (the DOM library), and the
// worker's own library cannot be loaded beside it, so the worker names here
// exactly what it reads.

export type ExtendableEvent = { waitUntil(promise: Promise<unknown>): void };

export type FetchEvent = ExtendableEvent & { readonly request: Request; respondWith(response: Promise<Response>): void };

/** `source`: the page that sent it, where one did. */
export type MessageEvent = ExtendableEvent & { readonly data: unknown; readonly source: { readonly type?: string; readonly url: string } | null; readonly ports: readonly MessagePort[] };

type Cookie = { readonly name?: string; readonly value?: string };

/** A cookie the worker asked to be told of was set. The browser lists deleted ones apart, which nothing reads. */
export type CookieChangeEvent = ExtendableEvent & { readonly changed: readonly Cookie[] };

type Listeners = { install: ExtendableEvent; activate: ExtendableEvent; fetch: FetchEvent; message: MessageEvent; cookiechange: CookieChangeEvent };

export type WorkerScope = {
  readonly location: { readonly origin: string };
  readonly caches: CacheStorage;
  readonly crypto: { randomUUID(): string };
  readonly clients: { claim(): Promise<void> };
  /** `cookies`: missing in Safari, where the worker hears of no cookie. */
  readonly registration: { readonly cookies?: { subscribe(cookies: { name: string }[]): Promise<void> } };
  readonly cookieStore?: { get(name: string): Promise<Cookie | null> };
  skipWaiting(): Promise<void>;
  addEventListener<K extends keyof Listeners>(type: K, listener: (event: Listeners[K]) => void): void;
};
