import { createHash } from "node:crypto";
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WARM_EVERY_MS, WARM_PATHS } from "@/lib/save/warm";

import { bundleShareWorker } from "../../../scripts/build-share-worker.mjs";
import { FakeIndexedDb } from "@/lib/import/fake-indexed-db";

import { type FakeCache, FakeCacheStorage, ORIGIN } from "./fake-caches";
import { allOf, FIRST, keepFor, keepRecord, remember, REMEMBERED, SECOND, shareId } from "./fake-kept";
import { fileKey, INBOX_PREFIX, MAX_AGE_MS, MAX_AHEAD_MS, MAX_ENTRIES, MAX_FIELD_LENGTH, metaKey, readEntry, SHARE_CACHE } from "./inbox";

// The share worker as `pnpm build` writes it to public/sw.js, built here from
// src/lib/share/worker/ by the same function, and run in a worker-like global
// of its own: Node's Request, Response and URL, an in-memory Cache Storage,
// and nothing of a page (no window, no document). Events are dispatched by
// hand.

const { code: SOURCE, modules: MODULES } = await bundleShareWorker("production");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Listener = (event: unknown) => void;
type Worker = {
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
  /** What fetch events asked to be kept running for, by `waitUntil`. */
  kept: Promise<unknown>[];
};

/** `watches`: false for a browser with no cookie watch, as Safari is. `source`: the script, `pnpm build`'s unless a test says otherwise. */
function loadWorker({ storage = new FakeCacheStorage(), device = new FakeIndexedDb(), watches = true, source = SOURCE } = {}): Worker {
  const listeners = new Map<string, Listener>();
  // The network: the warm-ups' 204 unless a test says otherwise.
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  const skipWaiting = vi.fn();
  const claim = vi.fn(async () => {});
  const cookies = new Map<string, string>();
  const readCookie = vi.fn(async (name: string) => (cookies.has(name) ? { name, value: cookies.get(name) } : null));
  const subscribe = vi.fn(async () => {});
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    caches: storage,
    crypto: globalThis.crypto,
    clients: { claim },
    registration: watches ? { cookies: { subscribe } } : {},
    ...(watches ? { cookieStore: { get: readCookie } } : {}),
    skipWaiting,
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  };
  vm.runInNewContext(source, { self, caches: storage, indexedDB: device, fetch, Response, URL, Date, console }, { filename: "sw.js" });
  return { storage, listeners, fetch, skipWaiting, claim, device, cookies, readCookie, subscribe, kept: [] };
}

/** A navigation as the browser hands it to the worker. Request cannot be built with mode "navigate". */
function navigation(url: string, method: "GET" | "POST", body?: FormData, mode = "navigate") {
  const real = new Request(url, { method, body });
  return { url: real.url, method, mode, formData: () => real.formData(), real };
}

/** Dispatches a fetch event; returns the reply the worker gave, or null when it let the request through. */
async function dispatch(worker: Worker, request: unknown): Promise<Response | null> {
  let reply: Promise<Response> | null = null;
  worker.listeners.get("fetch")!({ request, respondWith: (value: Promise<Response>) => (reply = value), waitUntil: (value: Promise<unknown>) => worker.kept.push(value) });
  return reply ? await reply : null;
}

function form(fields: Record<string, string | Blob | (string | Blob)[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const one of Array.isArray(value) ? value : [value]) data.append(name, one);
  return data;
}

/** Dispatches an event the worker is kept running for, and resolves once all it asked for is done. */
async function run(worker: Worker, type: string, event: Record<string, unknown> = {}): Promise<void> {
  const kept: Promise<unknown>[] = [];
  worker.listeners.get(type)!({ ...event, waitUntil: (value: Promise<unknown>) => kept.push(value) });
  await Promise.all(kept);
}

const activate = (worker: Worker) => run(worker, "activate");

async function share(worker: Worker, fields: Record<string, string | Blob | (string | Blob)[]>) {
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

let worker: Worker;
const NOW = Date.parse("2026-12-06T10:00:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  worker = loadWorker();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a share", () => {
  it("is kept on the device and the window is sent to /share with a fresh id (Chrome's shape: the address in text)", async () => {
    const { id, meta, file } = await share(worker, { title: "A page", text: "https://example.com/a", url: "" });
    expect(meta).toEqual({ id, receivedAt: NOW, title: "A page", text: "https://example.com/a", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 });
    expect(file).toBeUndefined();
    // Only the warm-up, which carries nothing from the share (below).
    expect(worker.fetch.mock.calls.map(([url]) => url)).toEqual([`${ORIGIN}/api/capture`]);
  });

  it("keeps one picture as it came, for the page to make smaller", async () => {
    const picture = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    const { meta, file } = await share(worker, { file: picture, text: "shot.png" });
    expect(meta).toMatchObject({ problem: null, fileType: "image/png", fileSize: 3, fileCount: 1, text: "shot.png" });
    expect(file?.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await file!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("makes a new id for every share", async () => {
    const first = await share(worker, { text: "a" });
    const second = await share(worker, { text: "a" });
    expect(first.id).not.toBe(second.id);
  });

  it("ignores the empty file a form sends when no file was chosen", async () => {
    const { meta, file } = await share(worker, { text: "hello", file: new File([], "", { type: "application/octet-stream" }) });
    expect(meta).toMatchObject({ problem: null, fileCount: 0, text: "hello" });
    expect(file).toBeUndefined();
  });

  it.each([
    ["two pictures", { file: [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.png", { type: "image/png" })] }, "several_files"],
    ["a GIF", { file: new File(["a"], "a.gif", { type: "image/gif" }) }, "unsupported_type"],
    ["a HEIC photo", { file: new File(["a"], "a.heic", { type: "image/heic" }) }, "unsupported_type"],
    ["a picture over 50 MB", { file: new File([new Uint8Array(50 * 1024 * 1024 + 1)], "big.jpg", { type: "image/jpeg" }) }, "too_large"],
    ["text over 100,000 characters", { text: "a".repeat(MAX_FIELD_LENGTH + 1) }, "too_long"],
    ["a title over 100,000 characters", { title: "a".repeat(MAX_FIELD_LENGTH + 1) }, "too_long"],
    ["a field sent twice", { text: ["a", "b"] }, "unreadable"],
    ["a file in a text field", { url: new File(["a"], "a.txt", { type: "text/plain" }) }, "unreadable"],
    ["text in the file field", { file: "not a file" }, "unreadable"],
  ])("refuses %s, keeping only the reason", async (_what, fields, problem) => {
    const { meta, file } = await share(worker, { text: "words beside it", ...fields } as Record<string, string | Blob | (string | Blob)[]>);
    expect(meta).toMatchObject({ problem, title: "", text: "", url: "" });
    expect(file).toBeUndefined();
  });

  it("keeps a text field of exactly 100,000 characters", async () => {
    const { meta } = await share(worker, { text: "a".repeat(MAX_FIELD_LENGTH) });
    expect(meta.problem).toBeNull();
    expect(meta.text).toHaveLength(MAX_FIELD_LENGTH);
  });

  it("refuses a body that does not parse", async () => {
    const request = { url: `${ORIGIN}/share-target`, method: "POST", mode: "navigate", formData: () => Promise.reject(new TypeError("bad body")) };
    const reply = await dispatch(worker, request);
    const id = new URL(reply!.headers.get("location")!).searchParams.get("id");
    const meta = await (await (await worker.storage.open(SHARE_CACHE)).match(`${INBOX_PREFIX}${id}/meta`))!.json();
    expect(meta.problem).toBe("unreadable");
  });
});

// USE-172, decision 209: a share starts the function that will save it.
describe("the warm-ups at a share", () => {
  const WARM_UP = { method: "GET", credentials: "omit", cache: "no-store", priority: "low" };
  const PICTURE = () => new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
  const warmed = () => worker.fetch.mock.calls.map(([url]) => url);

  it("warms the save's path with a GET that carries no cookie and nothing from the share, whoever sent it", async () => {
    await share(worker, { title: "A made-up title", text: "https://example.com/made-up", url: "https://example.com/made-up" });
    expect(worker.fetch.mock.calls).toEqual([[`${ORIGIN}/api/capture`, WARM_UP]]);
    // No body, no headers and no address of the share's own.
    const [, init] = worker.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(Object.keys(init).sort()).toEqual(["cache", "credentials", "method", "priority"]);
  });

  it("warms the upload's path too when it keeps a picture", async () => {
    await share(worker, { file: PICTURE() });
    expect(worker.fetch.mock.calls).toEqual([
      [`${ORIGIN}/api/capture`, WARM_UP],
      [`${ORIGIN}/api/capture/upload`, WARM_UP],
    ]);
  });

  it.each([
    ["a picture it refuses", { file: new File(["a"], "a.gif", { type: "image/gif" }) }],
    ["two pictures", { file: [PICTURE(), PICTURE()] }],
  ])("warms only the save's path for %s", async (_what, fields) => {
    await share(worker, fields as Record<string, Blob | Blob[]>);
    expect(warmed()).toEqual([`${ORIGIN}/api/capture`]);
  });

  it("keeps the worker running until each warm-up is answered", async () => {
    let answer: (reply: Response) => void = () => {};
    worker.fetch.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    await share(worker, { text: "a made-up note" });
    expect(worker.kept).toHaveLength(1);
    let done = false;
    void Promise.all(worker.kept).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    answer(new Response(null, { status: 204 }));
    await Promise.all(worker.kept);
    expect(done).toBe(true);
  });

  it("warms each path at most once a minute while the worker runs, and again after a minute or a restart", async () => {
    await share(worker, { file: PICTURE() });
    vi.setSystemTime(NOW + WARM_EVERY_MS - 1);
    await share(worker, { file: PICTURE() });
    expect(warmed()).toHaveLength(2);
    vi.setSystemTime(NOW + WARM_EVERY_MS);
    await share(worker, { text: "a made-up note" });
    expect(warmed()).toEqual([`${ORIGIN}/api/capture`, `${ORIGIN}/api/capture/upload`, `${ORIGIN}/api/capture`]);
    // A worker that stopped and started again has forgotten.
    const restarted = (worker = loadWorker());
    await share(restarted, { text: "a made-up note" });
    expect(restarted.fetch).toHaveBeenCalledTimes(1);
  });

  it("counts a clock set back as a minute gone by", async () => {
    await share(worker, { text: "a" });
    vi.setSystemTime(NOW - 1000);
    await share(worker, { text: "b" });
    expect(warmed()).toHaveLength(2);
  });

  it("keeps the share and sends the window on when a warm-up fails", async () => {
    worker.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const { meta, file } = await share(worker, { file: PICTURE(), text: "shot.png" });
    expect(meta).toMatchObject({ problem: null, fileType: "image/png", text: "shot.png" });
    expect(file).toBeDefined();
    await expect(Promise.all(worker.kept)).resolves.toBeDefined();
  });
});

describe("what the worker leaves alone", () => {
  it.each([
    ["GET /share-target", navigation(`${ORIGIN}/share-target`, "GET")],
    ["POST /share-target/x", navigation(`${ORIGIN}/share-target/x`, "POST", form({ text: "a" }))],
    ["POST /share-targetx", navigation(`${ORIGIN}/share-targetx`, "POST", form({ text: "a" }))],
    ["POST /share-target with a query", navigation(`${ORIGIN}/share-target?x=1`, "POST", form({ text: "a" }))],
    ["POST /share-target on another origin", navigation("https://evil.example/share-target", "POST", form({ text: "a" }))],
    ["POST /share-target that is not a navigation", navigation(`${ORIGIN}/share-target`, "POST", form({ text: "a" }), "cors")],
    ["POST /share", navigation(`${ORIGIN}/share`, "POST", form({ text: "a" }))],
    ["GET /share that is not a navigation", navigation(`${ORIGIN}/share`, "GET", undefined, "cors")],
    ["GET /share/x", navigation(`${ORIGIN}/share/x`, "GET")],
    ["GET /shared", navigation(`${ORIGIN}/shared`, "GET")],
    ["GET /share on another origin", navigation("https://evil.example/share", "GET")],
    ["home", navigation(`${ORIGIN}/`, "GET")],
    ["an endpoint", navigation(`${ORIGIN}/api/capture`, "POST", form({ text: "a" }), "cors")],
  ])("%s", async (_what, request) => {
    expect(await dispatch(worker, request)).toBeNull();
    expect(await worker.storage.keys()).toEqual([]);
    expect(worker.fetch).not.toHaveBeenCalled();
  });
});

describe("pruning", () => {
  it("keeps at most three shares, the newest", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      vi.setSystemTime(NOW + i * 1000);
      ids.push((await share(worker, { text: `share ${i}` })).id);
    }
    const kept = (await worker.storage.open(SHARE_CACHE)).paths();
    expect(kept).toEqual(ids.slice(-MAX_ENTRIES).map((id) => `${INBOX_PREFIX}${id}/meta`).sort());
  });

  it("drops a share older than ten minutes, with its file, at the next share", async () => {
    const old = await share(worker, { file: new File(["a"], "a.png", { type: "image/png" }) });
    vi.setSystemTime(NOW + MAX_AGE_MS + 1);
    const next = await share(worker, { text: "new" });
    expect((await worker.storage.open(SHARE_CACHE)).paths()).toEqual([`${INBOX_PREFIX}${next.id}/meta`]);
    expect(old.id).not.toBe(next.id);
  });

  it("keeps a share dated up to a minute ahead", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    const ahead = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    await cache.put(metaKey(ahead), Response.json({ id: ahead, receivedAt: NOW + MAX_AHEAD_MS }));
    const next = await share(worker, { text: "new" });
    expect(cache.paths()).toEqual([metaKey(ahead), metaKey(next.id)].sort());
  });

  it("drops a share dated further ahead and anything that is not a share", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    const future = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    await cache.put(metaKey(future), Response.json({ id: future, receivedAt: NOW + MAX_AHEAD_MS + 1 }));
    await cache.put("/somewhere/else", new Response("x"));
    await cache.put(`${INBOX_PREFIX}not-an-id/meta`, new Response("x"));
    const next = await share(worker, { text: "new" });
    expect(cache.paths()).toEqual([`${INBOX_PREFIX}${next.id}/meta`]);
  });

  it("on activation, removes the inboxes of older worker versions and claims open pages", async () => {
    await worker.storage.open("tuckaway-share-v0");
    await worker.storage.open("unrelated");
    await activate(worker);
    expect((await worker.storage.keys()).sort()).toEqual([SHARE_CACHE, "unrelated"]);
    expect(worker.claim).toHaveBeenCalled();
  });

  it("takes over at once when installed", () => {
    worker.listeners.get("install")!({});
    expect(worker.skipWaiting).toHaveBeenCalled();
  });
});

// USE-388: a later version keeps shares to be saved later (decision 201,
// planned). Made up here as that version is planned to write them.
describe("a share kept to be saved later", () => {
  const KEPT = "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40";

  async function keepForLater(cache: FakeCache, receivedAt: number) {
    await cache.put(metaKey(KEPT), Response.json({ id: KEPT, receivedAt, waitingSince: receivedAt, somethingNewer: { made: "up" } }));
    await cache.put(fileKey(KEPT), new Response("a made-up picture"));
    await cache.put(`/share/record/${KEPT}`, Response.json({ made: "up" }));
    await cache.put("/share/state/account", Response.json({ made: "up" }));
    return [fileKey(KEPT), metaKey(KEPT), `/share/record/${KEPT}`, "/share/state/account"];
  }

  it("is left alone when the worker takes over, with its record and the remembered account, however old it is", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    const keys = await keepForLater(cache, NOW - 100 * MAX_AGE_MS);
    await activate(worker);
    expect(cache.paths()).toEqual(keys);
  });

  it("is left alone at every share, and doesn't count towards the three", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    const keys = await keepForLater(cache, NOW - 100 * MAX_AGE_MS);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      vi.setSystemTime(NOW + i * 1000);
      ids.push((await share(worker, { text: `share ${i}` })).id);
    }
    expect(cache.paths()).toEqual([...keys, ...ids.slice(-MAX_ENTRIES).map(metaKey)].sort());
  });
});

// USE-402.
describe("the record of a share that was kept", () => {
  it("goes when the worker takes over or at a share, once the time it is kept until has come", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    const longAgo = NOW - 30 * 24 * 60 * 60 * 1000;
    await keepRecord(cache, 1, FIRST, NOW, { until: NOW });
    await keepRecord(cache, 2, FIRST, longAgo, { until: NOW + 1 });
    await activate(worker);
    expect(cache.paths()).toEqual([`/share/record/${shareId(2)}`]);
    vi.setSystemTime(NOW + 1);
    const { id } = await share(worker, { text: "a" });
    expect(cache.paths()).toEqual([metaKey(id)]);
  });
});

// Added on home and not saved yet, in the same cache (USE-374, planned).
describe("an item from home that waits to be saved", () => {
  const home = (name: string) => `/share/home/5a6c4d3f-7e91-4ba2-8fb0-2e3f4a5b6c7d/${name}`;

  async function putAtHome(cache: FakeCache) {
    await cache.put(home("waits"), new Response("made up", { headers: { "x-tuckaway-until": String(NOW + 1000) } }));
    await cache.put(home("over"), new Response("made up", { headers: { "x-tuckaway-until": String(NOW) } }));
    await cache.put(home("no-time"), new Response("made up"));
    await cache.put(home("unreadable"), new Response("made up", { headers: { "x-tuckaway-until": "tomorrow" } }));
  }

  it("stays until its time when the worker takes over, and goes after it, or at once with no time that can be read", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    await putAtHome(cache);
    await activate(worker);
    expect(cache.paths()).toEqual([home("waits")]);
    vi.setSystemTime(NOW + 1000);
    await activate(worker);
    expect(cache.paths()).toEqual([]);
  });

  it("stays until its time at a share, and doesn't count towards the three", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    await putAtHome(cache);
    const ids = [];
    for (const text of ["a", "b", "c"]) ids.push((await share(worker, { text })).id);
    expect(cache.paths()).toEqual([home("waits"), ...ids.map(metaKey)].sort());
    vi.setSystemTime(NOW + 1000);
    await share(worker, { text: "d" });
    expect(cache.paths()).not.toContain(home("waits"));
  });
});

describe("a share that waits for \"Save or Discard\" when a new worker arrives", () => {
  it("is still there for the page, as the worker before this one kept it", async () => {
    const id = "3e6a2b1d-5c7f-4f80-9d9e-0c1d2e3f4a5b";
    const cache = await worker.storage.open(SHARE_CACHE);
    // Written out, not made with today's code: this is what is on a phone now.
    const kept = `{"id":"${id}","receivedAt":${NOW - MAX_AGE_MS},"title":"","text":"shot.png","url":"","problem":null,"fileType":"image/png","fileSize":3,"fileCount":1}`;
    await cache.put(`/share/inbox/${id}/file`, new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }));
    await cache.put(`/share/inbox/${id}/meta`, new Response(kept, { headers: { "content-type": "application/json" } }));
    worker.listeners.get("install")!({});
    await activate(worker);
    const entry = await readEntry(worker.storage.asCacheStorage(), id);
    expect(entry?.meta).toEqual(JSON.parse(kept));
    expect(new Uint8Array(await entry!.file!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe("the share page, passed on", () => {
  const ID = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

  it("passes the navigation to the network and its reply back unchanged, a redirect included", async () => {
    const fromServer = new Response(null, { status: 307, headers: { location: "/sign-in?next=x" } });
    worker.fetch.mockResolvedValue(fromServer);
    const request = navigation(`${ORIGIN}/share?id=${ID}`, "GET");
    expect(await dispatch(worker, request)).toBe(fromServer);
    expect(worker.fetch).toHaveBeenCalledWith(request);
  });

  it("answers a network failure with its own offline page: no script, nothing loaded, one hashed style block", async () => {
    worker.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const reply = (await dispatch(worker, navigation(`${ORIGIN}/share?id=${ID}`, "GET")))!;
    expect(reply.status).toBe(503);
    expect(reply.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(reply.headers.get("cache-control")).toBe("no-store");
    const html = await reply.text();
    const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
    expect(styles).toHaveLength(1);
    const hash = createHash("sha256").update(styles[0]).digest("base64");
    // Written out, so a change to the style block is a deliberate change here too.
    expect(hash).toBe("FdhhVejW32pONO1YvBPP3jfSyy+bMDPc+gRd9pselvU=");
    // Pinned in full: the one policy the server never sends (offlinePagePolicy in src/lib/security/headers.ts).
    expect(reply.headers.get("content-security-policy")).toBe(
      `default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
    expect(html).not.toMatch(/<script|<img|<link|<iframe|\son[a-z]+=|\sstyle=|url\(/i);
    expect(html).toContain("<title>Save · Tuckaway</title>");
    expect(html).toContain('<p class="status">Not saved</p>');
    expect(html).toContain(">This wasn&#39;t saved</h1>");
    expect(html).toContain("Your phone is offline. Connect to the internet, then tap Try again.");
    expect(html).toContain(`<a class="button" href="/share?id=${ID}">Try again</a>`);
    expect(html.match(/<a\b/g)).toHaveLength(1);
    // The app icon, then the word, not a link (src/components/app-icon.test.ts checks the icon).
    expect(html).toMatch(/<header><p class="bar"><svg [^>]*aria-hidden="true"[^>]*>(?:(?!<svg).)*<\/svg>Tuckaway<\/p><\/header>/);
    expect(html.match(/<svg\b/g)).toHaveLength(1);
    // The app's shared styles don't reach this page (USE-341). In Chrome: tests/built/static-pages.test.ts.
    const button = styles[0].split("}").find((rule) => rule.startsWith(".button{"));
    expect(button).toContain(";min-height:3.25rem;");
    expect(button).toContain(";border-radius:10px;");
    expect(styles[0]).toContain("}.button:active{background:var(--accent-hover)}@media (prefers-reduced-motion:no-preference){.button:active{scale:0.98}}");
  });

  // The page has no script to move focus or to fill a live region with, so
  // its markup and its style block do both (USE-360, docs/DESIGN.md "Android
  // share and install", "Focus and announcements"). TalkBack said nothing but
  // the page's title before.
  it("starts a screen reader at the offline page's heading, and tells it the heading and the reason by one alert that only it meets", async () => {
    worker.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const html = await (await dispatch(worker, navigation(`${ORIGIN}/share?id=${ID}`, "GET")))!.text();
    expect(html.match(/<h1[^>]*>/g)).toEqual(['<h1 tabindex="-1" autofocus>']);
    expect(html.match(/\sautofocus/g)).toHaveLength(1);
    const words = "This wasn&#39;t saved. Your phone is offline. Connect to the internet, then tap Try again.";
    // Last in the page, so nothing new stands between the heading and "Try again".
    expect(html).toMatch(new RegExp(`Try again</a><p class="alert" role="alert">${words}</p></main></body></html>$`));
    // The app icon is hidden from a screen reader, and the alert is the page's one role.
    expect(html.match(/role=|aria-[a-z]+="[^"]*"/g)).toEqual(['aria-hidden="true"', "role="]);
    // Hidden for the first 2 seconds, and shown from then on. While TalkBack may still be landing on the page, it would be lost:
    // up to 691ms late to take the page in, 550ms more to land, and 318ms to go on to the heading.
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
    const delay = /\.alert\{[^}]*animation:alert 0s (\d+)s both\}/.exec(style)?.[1];
    expect(delay).toBe("2");
    expect(Number(delay) * 1000).toBeGreaterThan(691 + 550 + 318);
    expect(style).toContain("@keyframes alert{from{visibility:hidden}}");
    expect(style.match(/visibility:/g)).toHaveLength(1);
    // Neither changes what is on screen.
    expect(style).toContain("h1:focus{outline:none}");
    expect(style).toMatch(/\.alert\{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset\(50%\)/);
  });

  it.each([`"><script>alert(1)</script>`, "../x", ID.toUpperCase(), ""])("puts no id but one of the worker's own shape into the offline page (%s)", async (id) => {
    worker.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const html = await (await dispatch(worker, navigation(`${ORIGIN}/share?id=${encodeURIComponent(id)}`, "GET")))!.text();
    expect(html).toContain('<a class="button" href="/share">Try again</a>');
    expect(html).not.toContain("<script");
  });
});

// USE-389. The rules themselves are in store.test.ts.
describe("a sign-out", () => {
  const ENDED = "__Host-tuckaway-session-ended";
  const DELETED = "__Host-tuckaway-account-deleted";
  const PAGE = { type: "window", url: `${ORIGIN}/settings` };

  /** What is kept for two accounts, the first signed in here, and one import record. */
  async function keepSome(on = worker) {
    const cache = await on.storage.open(SHARE_CACHE);
    const first = await keepFor(cache, FIRST, NOW);
    const second = await keepFor(cache, SECOND, NOW);
    await remember(cache, FIRST);
    on.device.imports.set("made-up", { importId: "made-up" });
    return { cache, first, second, all: [REMEMBERED, ...allOf(first), ...allOf(second)].sort(), left: allOf(second).sort() };
  }

  async function send(data: unknown, { source = PAGE, on = worker }: { source?: unknown; on?: Worker } = {}) {
    const answers: unknown[] = [];
    await run(on, "message", { data, source, ports: [{ postMessage: (answer: unknown) => answers.push(answer) }] });
    return answers;
  }

  async function setCookie(name: string, value: string, on = worker) {
    on.cookies.set(name, value);
    await run(on, "cookiechange", { changed: [{ name, value }], deleted: [] });
  }

  it("that a page tells of empties the account and this device's import records, and is answered once that is done", async () => {
    const { cache, left } = await keepSome();
    expect(await send({ type: "empty", account: FIRST, over: true })).toEqual([true]);
    expect(cache.paths()).toEqual(left);
    expect(worker.device.imports.size).toBe(0);
  });

  it.each([
    [ENDED, "out"],
    [ENDED, "1"],
    [ENDED, "stopped"],
    [DELETED, "1"],
    [DELETED, "unconfirmed"],
  ])("empties both with no page at all, when a reply sets %s=%s", async (name, value) => {
    const { cache, left } = await keepSome();
    await setCookie(name, value);
    expect(cache.paths()).toEqual(left);
    expect(worker.device.imports.size).toBe(0);
  });

  it("empties both in a worker the browser had stopped and starts for the cookie", async () => {
    const { cache, left } = await keepSome();
    const started = loadWorker({ storage: worker.storage, device: worker.device });
    await setCookie(ENDED, "out", started);
    expect(cache.paths()).toEqual(left);
    expect(started.device.imports.size).toBe(0);
  });

  // Two accounts' things are kept, and nothing says whose session it was.
  it.each([
    [ENDED, "out"],
    [ENDED, "stopped"],
    [DELETED, "1"],
    [DELETED, "unconfirmed"],
  ])("with no account remembered, empties everyone's when %s=%s says it is over for certain, and leaves the records that name an account", async (name, value) => {
    const { cache, first, second } = await keepSome();
    await keepFor(cache, null, NOW);
    await cache.delete(REMEMBERED);
    await setCookie(name, value);
    expect(cache.paths()).toEqual([first.record, second.record].sort());
    expect(worker.device.imports.size).toBe(0);
  });

  it("with no account remembered, empties no one's when the session ended from elsewhere, only what names no account and the import records", async () => {
    const { cache, all } = await keepSome();
    await keepFor(cache, null, NOW);
    await cache.delete(REMEMBERED);
    await setCookie(ENDED, "1");
    expect(cache.paths()).toEqual(all.filter((key) => key !== REMEMBERED));
    expect(worker.device.imports.size).toBe(0);
  });

  it("that a page tells of goes by the page's word on whether it is certain", async () => {
    const { cache, first, second, all } = await keepSome();
    await cache.delete(REMEMBERED);
    expect(await send({ type: "empty", account: null, over: false })).toEqual([true]);
    expect(cache.paths()).toEqual(all.filter((key) => key !== REMEMBERED));
    expect(await send({ type: "empty", account: null, over: true })).toEqual([true]);
    expect(cache.paths()).toEqual([first.record, second.record].sort());
  });

  it("still clears the import records when the shares can't be read, and leaves the page unanswered", async () => {
    await keepSome();
    vi.spyOn(worker.storage, "open").mockRejectedValue(new Error("made up"));
    const answers: unknown[] = [];
    await expect(run(worker, "message", { data: { type: "empty", account: null, over: true }, source: PAGE, ports: [{ postMessage: (answer: unknown) => answers.push(answer) }] })).rejects.toThrow("made up");
    expect(answers).toEqual([]);
    expect(worker.device.imports.size).toBe(0);
  });

  it.each([
    ["another cookie", "tuckaway-session-ended", "out"],
    ["another cookie of this site", "__Host-tuckaway-list-look", "1"],
    ["another value", ENDED, "0"],
    ["the other cookie's value", DELETED, "out"],
  ])("isn't %s", async (_what, name, value) => {
    const { cache, all } = await keepSome();
    await setCookie(name, value);
    expect(cache.paths()).toEqual(all);
    expect(worker.device.imports.size).toBe(1);
    expect(worker.readCookie).not.toHaveBeenCalled();
  });

  it("isn't a cookie that is deleted, or that is gone again by its turn: a session has started since, or the sign-in page did this already", async () => {
    const { cache, all } = await keepSome();
    await run(worker, "cookiechange", { changed: [], deleted: [{ name: ENDED }] });
    await run(worker, "cookiechange", { changed: [{ name: ENDED, value: "out" }], deleted: [] });
    expect(cache.paths()).toEqual(all);
    expect(worker.device.imports.size).toBe(1);
  });

  it.each([
    ["a page of another site", { type: "window", url: "https://evil.example/settings" }],
    ["a site whose address starts as this one's", { type: "window", url: `${ORIGIN}.evil.example/` }],
    ["another port of this host", { type: "window", url: "http://localhost:30001/" }],
    ["another worker", { type: "worker", url: `${ORIGIN}/x.js` }],
    ["no page", null],
  ])("isn't a message from %s", async (_what, source) => {
    const { cache, all } = await keepSome();
    for (const data of [{ type: "empty", account: FIRST, over: true }, { type: "empty", account: null, over: true }, { type: "account", account: SECOND }, { type: "forget" }]) expect(await send(data, { source })).toEqual([]);
    expect(cache.paths()).toEqual(all);
    expect(worker.device.imports.size).toBe(1);
  });

  it("isn't a message in any other form (messages.test.ts lists them)", async () => {
    const { cache, all } = await keepSome();
    expect(await send({ type: "empty" })).toEqual([]);
    expect(await send({ type: "empty", account: FIRST })).toEqual([]);
    expect(await send("empty")).toEqual([]);
    expect(cache.paths()).toEqual(all);
  });

  it("keeps everything when the same person signs in again, also when the reply finds the session ended", async () => {
    const { cache, all } = await keepSome();
    expect(await send({ type: "forget" })).toEqual([true]);
    await setCookie(ENDED, "1");
    expect(cache.paths()).toEqual(all.filter((key) => key !== REMEMBERED));
  });

  it("of another account that signs in is caught up on: only the first's records stay, and no import record goes", async () => {
    const { cache, first, second } = await keepSome();
    expect(await send({ type: "account", account: SECOND })).toEqual([true]);
    expect(cache.paths()).toEqual([first.record, ...allOf(second)].sort());
    expect(worker.device.imports.size).toBe(1);
  });

  it("does one thing at a time, in the order asked", async () => {
    const { cache } = await keepSome();
    const [, answered] = await Promise.all([send({ type: "forget" }), send({ type: "empty", account: null, over: false })]);
    // The first was done before the second looked: nobody was remembered by then.
    expect(answered).toEqual([true]);
    expect(cache.paths()).toHaveLength(8);
  });

  // "Sign in again", and a sign-out that is heard of while the phone still forgets who was signed in.
  it.each<[string, () => Promise<unknown>]>([
    ["a page's message", () => send({ type: "empty", account: null, over: false })],
    ["a cookie", () => setCookie(ENDED, "1")],
  ])("starts nothing for %s before it is done with what was asked first", async (_what, ask) => {
    const { cache, all } = await keepSome();
    let done = () => {};
    const held = new Promise<void>((resolve) => (done = resolve));
    const remove = cache.delete.bind(cache);
    const deletes = vi.spyOn(cache, "delete").mockImplementationOnce(async (key) => held.then(() => remove(key)));
    const reads = [vi.spyOn(cache, "match"), vi.spyOn(cache, "keys"), worker.readCookie];
    const first = send({ type: "forget" });
    const second = ask();
    await vi.waitFor(() => expect(deletes).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deletes).toHaveBeenCalledTimes(1);
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    done();
    await Promise.all([first, second]);
    // What is kept waited for the same person, because by then no account was remembered.
    expect(cache.paths()).toEqual(all.filter((key) => key !== REMEMBERED));
    expect(worker.device.imports.size).toBe(0);
  });

  it("makes no store where there is none", async () => {
    await send({ type: "empty", account: FIRST, over: true });
    await send({ type: "account", account: FIRST });
    await send({ type: "forget" });
    await setCookie(ENDED, "out");
    expect(await worker.storage.keys()).toEqual([]);
  });

  it("asks the browser for the two cookies by name, at every activation, and works on without a cookie watch", async () => {
    await activate(worker);
    expect(worker.subscribe.mock.calls).toEqual([[[{ name: ENDED }, { name: DELETED }]]]);
    worker.subscribe.mockRejectedValue(new Error("made up"));
    await expect(activate(worker)).resolves.toBeUndefined();
    await expect(activate(loadWorker({ watches: false }))).resolves.toBeUndefined();
  });

  it("sends nothing anywhere", async () => {
    await keepSome();
    await send({ type: "empty", account: FIRST, over: true });
    await setCookie(ENDED, "out");
    expect(worker.fetch).not.toHaveBeenCalled();
  });
});

// USE-402. The rule itself is in store.test.ts.
describe("a line that is dismissed on home", () => {
  const PAGE = { type: "window", url: `${ORIGIN}/` };
  const record = async (cache: FakeCache, n: number) => (await cache.match(`/share/record/${shareId(n)}`))?.json();

  async function send(data: unknown, source: unknown = PAGE) {
    const answers: unknown[] = [];
    await run(worker, "message", { data, source, ports: [{ postMessage: (answer: unknown) => answers.push(answer) }] });
    return answers;
  }

  it("is marked in that share's record alone, and the page is answered once that is done", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    await keepRecord(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    expect(await send({ type: "dismiss", id: shareId(1) })).toEqual([true]);
    expect(await record(cache, 1)).toMatchObject({ id: shareId(1), account: FIRST, dismissed: true });
    expect(await record(cache, 2)).toMatchObject({ dismissed: false });
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("isn't written back once a sign-out asked for before it has taken the record", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    await keepRecord(cache, 1, FIRST, NOW);
    await remember(cache, FIRST);
    await Promise.all([send({ type: "empty", account: FIRST, over: true }), send({ type: "dismiss", id: shareId(1) })]);
    expect(cache.paths()).toEqual([]);
  });

  it("makes no store where there is none, and isn't taken from another site", async () => {
    await send({ type: "dismiss", id: shareId(1) });
    expect(await worker.storage.keys()).toEqual([]);
    const cache = await worker.storage.open(SHARE_CACHE);
    await keepRecord(cache, 1, FIRST, NOW);
    expect(await send({ type: "dismiss", id: shareId(1) }, { type: "window", url: "https://example.com/" })).toEqual([]);
    expect(await record(cache, 1)).toMatchObject({ dismissed: false });
  });
});

describe("the script that is built", () => {
  it("is made of these modules and nothing else: no package, no server code and none of a page's", () => {
    expect([...MODULES].sort()).toEqual([
      "src/lib/auth/marker-cookies.ts",
      "src/lib/import/device-store.ts",
      "src/lib/save/warm.ts",
      "src/lib/security/cookie-mode.ts",
      "src/lib/security/headers.ts",
      "src/lib/share/messages.ts",
      "src/lib/share/store.ts",
      "src/lib/share/worker/emptying.ts",
      "src/lib/share/worker/entry.ts",
      "src/lib/share/worker/index.ts",
      "src/lib/share/worker/offline-page.ts",
      "src/lib/share/worker/queue.ts",
      "src/lib/share/worker/receive.ts",
      "src/lib/share/worker/warm.ts",
    ]);
  });

  // The two cookies have no `__Host-` prefix under `next dev` (src/lib/security/cookie-mode.ts).
  it("is the same for `pnpm dev` as for `pnpm build` but for the cookies' prefix, so every case here holds for both", async () => {
    const lines = (code: string) => code.split("\n");
    const built = lines(SOURCE);
    const { code } = await bundleShareWorker("development");
    const dev = lines(code);
    expect(dev).toHaveLength(built.length);
    const changed = dev.flatMap((line, at) => (line === built[at] ? [] : [[line, built[at]]]));
    expect(changed).toHaveLength(3);
    for (const [line, was] of changed) {
      expect(was).toMatch(/hostCookieName\(\w+, true\)|\(secure = true\)/);
      expect(line).toBe(was.replace("true", "false"));
    }
    const names = async (source: string) => {
      const worker = loadWorker({ source });
      await activate(worker);
      return worker.subscribe.mock.calls;
    };
    expect(await names(SOURCE)).toEqual([[[{ name: "__Host-tuckaway-session-ended" }, { name: "__Host-tuckaway-account-deleted" }]]]);
    expect(await names(code)).toEqual([[[{ name: "tuckaway-session-ended" }, { name: "tuckaway-account-deleted" }]]]);
  });

  it("is not built without a mode", async () => {
    await expect(bundleShareWorker(undefined)).rejects.toThrow("production or development");
  });

  it("is strict, loads no other script, and reads no cookie but the two it asks for by name", async () => {
    expect(SOURCE).toMatch(/^\/\/[^\n]*\n"use strict";/);
    expect(SOURCE).not.toMatch(/\bimportScripts\b|\bimport\s*\(|^\s*import\s/m);
    expect(SOURCE).not.toMatch(/headers\.get\(["']cookie/i);
    expect(SOURCE.match(/cookieStore\W+\w+/g)).toEqual(["cookieStore?.get"]);
    expect(SOURCE).not.toContain("auth-token");
    // A page's, in what is bundled of marker-cookies.ts, would throw here.
    expect(SOURCE).not.toContain("document.cookie");
    // What a worker doesn't have, and the build has to replace.
    expect(SOURCE).not.toMatch(/\bprocess\b|\brequire\(/);
  });

  it("answers five events: its installation, its activation, a navigation, a page's message and a cookie", () => {
    expect([...worker.listeners.keys()].sort()).toEqual(["activate", "cookiechange", "fetch", "install", "message"]);
  });

  it("keeps a share for ten minutes, or dated up to a minute ahead, at most three of them, and starts a function at most once a minute", () => {
    expect([MAX_AGE_MS, MAX_AHEAD_MS, MAX_ENTRIES, WARM_EVERY_MS]).toEqual([10 * 60 * 1000, 60_000, 3, 60_000]);
    expect(WARM_PATHS).toEqual({ capture: "/api/capture", upload: "/api/capture/upload" });
    expect([SHARE_CACHE, INBOX_PREFIX, MAX_FIELD_LENGTH]).toEqual(["tuckaway-share-v1", "/share/inbox/", 100_000]);
  });
});
