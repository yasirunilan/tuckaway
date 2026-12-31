import vm from "node:vm";

import { expect, vi } from "vitest";

import { FakeIndexedDb } from "@/lib/import/fake-indexed-db";

import { bundleShareWorker } from "../../../scripts/build-share-worker.mjs";
import { FakeCacheStorage, ORIGIN } from "./fake-caches";
import { INBOX_PREFIX, SHARE_CACHE } from "./inbox";

// The share worker as `pnpm build` writes it to public/sw.js, built here from
// src/lib/share/worker/ by the same function, and run in a worker-like global
// of its own: Node's Request, Response and URL, an in-memory Cache Storage,
// and nothing of a page (no window, no document). Events are dispatched by
// hand. For sw.test.ts and sw-kept.test.ts.

export const { code: SOURCE, modules: MODULES } = await bundleShareWorker("production");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Listener = (event: unknown) => void;
export type Worker = {
  storage: FakeCacheStorage;
  listeners: Map<string, Listener>;
  fetch: ReturnType<typeof vi.fn>;
  skipWaiting: ReturnType<typeof vi.fn>;
  claim: ReturnType<typeof vi.fn>;
  device: FakeIndexedDb;
  /** The cookies this worker can read, by name. A browser never shows it one that script can't read. */
  cookies: Map<string, string>;
  readCookie: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  /** The phone's connection, as the browser tells it to the worker. */
  phone: { onLine: boolean };
  /** The tags the browser was asked to start the worker for, once back online. */
  synced: string[];
  register: ReturnType<typeof vi.fn>;
  /** What every open page was told, in order. */
  told: Record<string, unknown>[];
  /** How long the worker waited each time, in milliseconds. No test waits for it. */
  waits: number[];
  /** What happens while the worker waits out this many milliseconds, before that time is up. Each once. */
  meanwhile: Map<number, () => Promise<unknown>>;
  /** What fetch events asked to be kept running for, by `waitUntil`. */
  kept: Promise<unknown>[];
};

/** `watches`: false for a browser with no cookie watch, as Safari is; `syncs`: for one with no Background Sync, as Firefox is. `source`: the script, `pnpm build`'s unless a test says otherwise. */
export function loadWorker({ storage = new FakeCacheStorage(), device = new FakeIndexedDb(), watches = true, syncs = true, source = SOURCE } = {}): Worker {
  const listeners = new Map<string, Listener>();
  // The network: the warm-ups' 204 unless a test says otherwise.
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  const skipWaiting = vi.fn();
  const claim = vi.fn(async () => {});
  const cookies = new Map<string, string>();
  const readCookie = vi.fn(async (name: string) => (cookies.has(name) ? { name, value: cookies.get(name) } : null));
  const subscribe = vi.fn(async () => {});
  const phone = { onLine: true };
  const synced: string[] = [];
  const register = vi.fn(async (tag: string) => void synced.push(tag));
  const told: Record<string, unknown>[] = [];
  const waits: number[] = [];
  const meanwhile: Worker["meanwhile"] = new Map();
  // One open page outside the worker's scope, as home and Settings are: a browser gives those only to a worker that asks for them too.
  const matchAll = async ({ includeUncontrolled }: { includeUncontrolled: boolean }) => (includeUncontrolled ? [{ postMessage: (news: Record<string, unknown>) => told.push(structuredClone(news)) }] : []);
  const wait = (work: () => void, ms: number) => {
    waits.push(ms);
    const first = meanwhile.get(ms);
    meanwhile.delete(ms);
    if (first) return void first().then(work, work);
    return setTimeout(work, 0);
  };
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    caches: storage,
    crypto: globalThis.crypto,
    clients: { claim, matchAll },
    navigator: phone,
    registration: { ...(watches ? { cookies: { subscribe } } : {}), ...(syncs ? { sync: { register } } : {}) },
    ...(watches ? { cookieStore: { get: readCookie } } : {}),
    skipWaiting,
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  };
  vm.runInNewContext(source, { self, caches: storage, crypto: globalThis.crypto, indexedDB: device, fetch, Response, URL, Date, console, AbortSignal, setTimeout: wait }, { filename: "sw.js" });
  return { storage, listeners, fetch, skipWaiting, claim, device, cookies, readCookie, subscribe, phone, synced, register, told, waits, meanwhile, kept: [] };
}

/** A navigation as the browser hands it to the worker. Request cannot be built with mode "navigate". */
export function navigation(url: string, method: "GET" | "POST", body?: FormData, mode = "navigate") {
  const real = new Request(url, { method, body });
  return { url: real.url, method, mode, formData: () => real.formData(), real };
}

/** Dispatches a fetch event; returns the reply the worker gave, or null when it let the request through. */
export async function dispatch(worker: Worker, request: unknown): Promise<Response | null> {
  let reply: Promise<Response> | null = null;
  worker.listeners.get("fetch")!({ request, respondWith: (value: Promise<Response>) => (reply = value), waitUntil: (value: Promise<unknown>) => worker.kept.push(value) });
  return reply ? await reply : null;
}

export function form(fields: Record<string, string | Blob | (string | Blob)[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const one of Array.isArray(value) ? value : [value]) data.append(name, one);
  return data;
}

/** Dispatches an event the worker is kept running for, and resolves once all it asked for is done. */
export async function run(worker: Worker, type: string, event: Record<string, unknown> = {}): Promise<void> {
  const kept: Promise<unknown>[] = [];
  worker.listeners.get(type)!({ ...event, waitUntil: (value: Promise<unknown>) => kept.push(value) });
  await Promise.all(kept);
}

export const activate = (worker: Worker) => run(worker, "activate");

/** Posts a message as the page at `source` does, and gives back what the worker answered on its port. */
export async function post(worker: Worker, data: unknown, source: unknown = { type: "window", url: `${ORIGIN}/` }): Promise<unknown[]> {
  const answers: unknown[] = [];
  await run(worker, "message", { data, source, ports: [{ postMessage: (answer: unknown) => answers.push(answer) }] });
  return answers;
}

/** Whether a request of the worker's is its look whether the connection works, and not a save (worker/reach.ts). */
export const isLook = (init?: RequestInit) => init?.method === "HEAD";

export async function share(worker: Worker, fields: Record<string, string | Blob | (string | Blob)[]>) {
  const reply = await dispatch(worker, navigation(`${ORIGIN}/share-target`, "POST", form(fields)));
  expect(reply).not.toBeNull();
  expect(reply!.status).toBe(303);
  const to = new URL(reply!.headers.get("location")!);
  expect(to.origin).toBe(ORIGIN);
  expect(to.pathname).toBe("/share");
  const id = to.searchParams.get("id")!;
  expect(id).toMatch(UUID);
  expect([...to.searchParams.keys()]).toEqual(["id"]);
  // Exactly the address the share page compares its own load with (USE-212, src/lib/share/arrival.ts).
  expect(reply!.headers.get("location")).toBe(`${ORIGIN}/share?id=${id}`);
  const cache = await worker.storage.open(SHARE_CACHE);
  const meta = await (await cache.match(`${INBOX_PREFIX}${id}/meta`))?.json();
  const file = await cache.match(`${INBOX_PREFIX}${id}/file`);
  return { id, meta, file };
}
