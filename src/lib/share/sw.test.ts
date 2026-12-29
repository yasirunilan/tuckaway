import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WARM_EVERY_MS, WARM_PATHS } from "@/lib/save/warm";

import { FakeCacheStorage, ORIGIN } from "./fake-caches";
import { INBOX_PREFIX, MAX_AGE_MS, MAX_ENTRIES, MAX_FIELD_LENGTH, SHARE_CACHE } from "./inbox";

// public/sw.js, run in a worker-like global of its own: Node's Request,
// Response and URL, an in-memory Cache Storage, and nothing of a page (no
// window, no document). Events are dispatched by hand.

const SOURCE = readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Listener = (event: unknown) => void;
type Worker = {
  storage: FakeCacheStorage;
  listeners: Map<string, Listener>;
  fetch: ReturnType<typeof vi.fn>;
  skipWaiting: ReturnType<typeof vi.fn>;
  claim: ReturnType<typeof vi.fn>;
  /** What fetch events asked to be kept running for, by `waitUntil`. */
  kept: Promise<unknown>[];
};

function loadWorker(): Worker {
  const storage = new FakeCacheStorage();
  const listeners = new Map<string, Listener>();
  // The network: the warm-ups' 204 unless a test says otherwise.
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  const skipWaiting = vi.fn();
  const claim = vi.fn(async () => {});
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    caches: storage,
    crypto: globalThis.crypto,
    clients: { claim },
    skipWaiting,
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  };
  vm.runInNewContext(SOURCE, { self, caches: storage, fetch, Response, URL, Date, console }, { filename: "sw.js" });
  return { storage, listeners, fetch, skipWaiting, claim, kept: [] };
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

  it("drops a share dated in the future and anything that is not a share", async () => {
    const cache = await worker.storage.open(SHARE_CACHE);
    const future = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
    await cache.put(`${INBOX_PREFIX}${future}/meta`, Response.json({ id: future, receivedAt: NOW + 60_000 }));
    await cache.put("/somewhere/else", new Response("x"));
    await cache.put(`${INBOX_PREFIX}not-an-id/meta`, new Response("x"));
    const next = await share(worker, { text: "new" });
    expect(cache.paths()).toEqual([`${INBOX_PREFIX}${next.id}/meta`]);
  });

  it("on activation, removes the inboxes of older worker versions and claims open pages", async () => {
    await worker.storage.open("tuckaway-share-v0");
    await worker.storage.open("unrelated");
    let done: Promise<unknown> = Promise.resolve();
    worker.listeners.get("activate")!({ waitUntil: (value: Promise<unknown>) => (done = value) });
    await done;
    expect((await worker.storage.keys()).sort()).toEqual([SHARE_CACHE, "unrelated"]);
    expect(worker.claim).toHaveBeenCalled();
  });

  it("takes over at once when installed", () => {
    worker.listeners.get("install")!({});
    expect(worker.skipWaiting).toHaveBeenCalled();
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
    // Pinned in full: the one policy written outside src/lib/security/headers.ts.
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

describe("the worker and the page agree", () => {
  it.each([
    ["SHARE_CACHE", JSON.stringify(SHARE_CACHE)],
    ["INBOX_PREFIX", JSON.stringify(INBOX_PREFIX)],
    ["MAX_ENTRIES", String(MAX_ENTRIES)],
    ["MAX_AGE_MS", "10 * 60 * 1000"],
    ["MAX_FIELD_LENGTH", String(MAX_FIELD_LENGTH)],
  ])("on %s", (name, value) => {
    expect(SOURCE).toContain(`const ${name} = ${value};`);
  });

  it("on the ten minutes", () => {
    expect(MAX_AGE_MS).toBe(10 * 60 * 1000);
  });

  it("on the warm-ups' paths and minute", () => {
    expect(SOURCE).toContain(`const WARM_PATHS = { capture: ${JSON.stringify(WARM_PATHS.capture)}, upload: ${JSON.stringify(WARM_PATHS.upload)} };`);
    expect(SOURCE).toContain("const WARM_EVERY_MS = 60_000;");
    expect(WARM_EVERY_MS).toBe(60_000);
  });

  it("imports nothing and reads no cookie", () => {
    expect(SOURCE).not.toMatch(/\bimportScripts\b|\bimport\s*\(|^\s*import\s/m);
    expect(SOURCE).not.toMatch(/document\.cookie|cookieStore|headers\.get\(["']cookie/i);
  });
});
