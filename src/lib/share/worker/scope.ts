import type { ShareNews } from "../messages";

// The parts of a service worker's global scope that the share worker uses.
// The app's TypeScript settings describe a page (the DOM library), and the
// worker's own library cannot be loaded beside it, so the worker names here
// exactly what it reads.

export type ExtendableEvent = { waitUntil(promise: Promise<unknown>): void };

export type FetchEvent = ExtendableEvent & { readonly request: Request; respondWith(response: Promise<Response>): void };

/** The page that sent a message. `url`: its address as it was loaded. */
export type MessageSource = { readonly type?: string; readonly frameType?: string; readonly url: string };

/** `source`: the page that sent it, where one did. */
export type MessageEvent = ExtendableEvent & { readonly data: unknown; readonly source: MessageSource | null; readonly ports: readonly MessagePort[] };

type Cookie = { readonly name?: string; readonly value?: string };

/** A cookie the worker asked to be told of was set. The browser lists deleted ones apart, which nothing reads. */
export type CookieChangeEvent = ExtendableEvent & { readonly changed: readonly Cookie[] };

/** The browser finds the phone back online (Background Sync), or tries again after a run that failed. */
export type SyncEvent = ExtendableEvent & { readonly tag: string };

type Listeners = { install: ExtendableEvent; activate: ExtendableEvent; fetch: FetchEvent; message: MessageEvent; cookiechange: CookieChangeEvent; sync: SyncEvent };

export type WorkerScope = {
  readonly location: { readonly origin: string };
  readonly navigator: { readonly onLine: boolean };
  readonly caches: CacheStorage;
  readonly crypto: { randomUUID(): string };
  readonly clients: { claim(): Promise<void>; matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly { postMessage(news: ShareNews): void }[]> };
  readonly registration: {
    /** Missing in Safari, where the worker hears of no cookie. */
    readonly cookies?: { subscribe(cookies: { name: string }[]): Promise<void> };
    /** Background Sync. Missing in Safari and Firefox, where no share is kept to be saved later. */
    readonly sync?: { register(tag: string): Promise<void> };
  };
  readonly cookieStore?: { get(name: string): Promise<Cookie | null> };
  skipWaiting(): Promise<void>;
  addEventListener<K extends keyof Listeners>(type: K, listener: (event: Listeners[K]) => void): void;
};
