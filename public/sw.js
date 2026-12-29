// Tuckaway's service worker. Its one job is the Android share target: it
// catches what another app shares, keeps it on this device, and sends the
// window to the signed-in page at /share, which saves it through the same
// endpoints as the add sheet. Nothing shared is sent anywhere from here.
//
// Registered with scope /share, so it starts only for /share and
// /share-target and never sees any other page or endpoint. It handles exactly
// two navigations and lets everything else through untouched. It imports
// nothing, caches no reply of the app and reads no cookie.
//
// The one request it makes of its own is a warm-up (USE-172, decision 209):
// at a share, a GET to the save's path, and to the upload's when the share
// holds a picture, so the function that saves it starts while the share page
// loads. It carries nothing from the share and no cookie, whoever sent the
// share, and goes at most once a minute for each path while this worker runs.
//
// The cache name, its keys and the limits are repeated in
// src/lib/share/inbox.ts, and the warm-up's paths and minute in
// src/lib/save/warm.ts; src/lib/share/sw.test.ts checks that they agree.
// See docs/ARCHITECTURE.md, "Installable app and share target".

"use strict";

const SHARE_CACHE = "tuckaway-share-v1";
const INBOX_PREFIX = "/share/inbox/";
const SHARE_TARGET_PATH = "/share-target";
const SHARE_PAGE_PATH = "/share";
// A shared item waits on the device for the page to save it. A few at most,
// for a few minutes at most (threat 100).
const MAX_ENTRIES = 3;
const MAX_AGE_MS = 10 * 60 * 1000;
// What the page's shrinking step will try to decode. Past this it is not a screenshot.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FIELD_LENGTH = 100000;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const TEXT_FIELDS = ["title", "text", "url"];
const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WARM_PATHS = { capture: "/api/capture", upload: "/api/capture/upload" };
const WARM_EVERY_MS = 60_000;

// The page shown when /share cannot be loaded because the device is offline.
// It is built here, never by the server, and carries its own policy: no
// script, nothing loaded, and only this one style block, by its hash.
//
// So a screen reader is told by the markup and the style alone (USE-360):
// `autofocus` starts it at the heading, and the alert, which only a screen
// reader meets, is hidden for the page's first 2 seconds. An alert that is
// there from the start is lost: TalkBack is still landing on the page then,
// and each landing drops a line of more than 30 characters that waits to be
// spoken. The delays in QA's log and in TalkBack's public source make 1,559ms
// at the worst, worked out and not measured on this page.
const OFFLINE_STYLE =
  ":root{color-scheme:light dark;--background:#FAF7F2;--foreground:#1F1B16;--muted:#6B6257;--danger:#A3271F;--accent:#2F5D50;--accent-hover:#264D42;--on-accent:#FFFFFF;--border:#E4DDD1}" +
  "@media (prefers-color-scheme:dark){:root{--background:#1A1714;--foreground:#EFE9E0;--muted:#A99F92;--danger:#F2A69E;--accent:#8FC7B4;--accent-hover:#A6D6C5;--on-accent:#12241E;--border:#3A342D}}" +
  "body{margin:0;background:var(--background);color:var(--foreground);font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
  "header{border-bottom:1px solid var(--border)}" +
  ".bar,main{max-width:640px;margin:0 auto;padding:0 24px}.bar{padding:0 16px}@media (min-width:768px){.bar,main{padding:0}}" +
  ".bar{min-height:3.5rem;display:flex;align-items:center;gap:10px;font-family:Georgia,serif;font-size:1.125rem;font-weight:500}.bar svg{flex-shrink:0}" +
  "main{padding-top:48px;padding-bottom:24px}" +
  ".status{display:flex;align-items:center;min-height:40px;margin:0;color:var(--danger);font-size:0.875rem;font-weight:500;line-height:1.4}" +
  "h1{margin:8px 0 0;font-family:Georgia,serif;font-size:1.5rem;font-weight:500;line-height:1.25}" +
  ".body{margin:12px 0 0;color:var(--muted);font-size:0.9375rem;line-height:1.5}" +
  ".button{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:3.25rem;margin-top:24px;padding:0 16px;border-radius:10px;background:var(--accent);color:var(--on-accent);font-size:1rem;font-weight:500;text-decoration:none}" +
  ".button{scroll-margin:8px}.button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
  "h1:focus{outline:none}" +
  ".alert{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;animation:alert 0s 2s both}" +
  "@keyframes alert{from{visibility:hidden}}" +
  "html{-webkit-tap-highlight-color:transparent}" +
  ".button{transition:background-color 100ms cubic-bezier(0.2,0,0,1),scale 100ms cubic-bezier(0.2,0,0,1)}" +
  ".button:active{background:var(--accent-hover)}" +
  "@media (prefers-reduced-motion:no-preference){.button:active{scale:0.98}}";
// The app icon before the wordmark, from docs/design/logo/icon.svg, as decoration (src/components/app-icon.tsx).
const OFFLINE_ICON =
  '<svg width="32" height="32" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
  '<rect width="48" height="48" rx="10.5" fill="#2F5D50"/>' +
  '<path fill="#FAF7F2" fill-rule="evenodd" d="M12 12H18A6 6 0 0 0 30 12H36A3 3 0 0 1 39 15V33A3 3 0 0 1 36 36H12A3 3 0 0 1 9 33V15A3 3 0 0 1 12 12Z M15 21H33V33H15Z M18 24H30V27L27 30H18Z"/></svg>';
const OFFLINE_POLICY =
  "default-src 'none'; style-src 'sha256-FdhhVejW32pONO1YvBPP3jfSyy+bMDPc+gRd9pselvU='; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function metaKey(id) {
  return INBOX_PREFIX + id + "/meta";
}

function fileKey(id) {
  return INBOX_PREFIX + id + "/file";
}

/** The id in an inbox key, or null for any other key. */
function idOfKey(url) {
  const path = new URL(url, self.location.origin).pathname;
  if (!path.startsWith(INBOX_PREFIX)) return null;
  const [id] = path.slice(INBOX_PREFIX.length).split("/");
  return ID_SHAPE.test(id) ? id : null;
}

/**
 * Drops entries older than MAX_AGE_MS (or dated in the future, or unreadable)
 * and keeps the newest `keep`. A file without its description goes too.
 */
async function prune(cache, now, keep) {
  const ids = new Map();
  const strays = [];
  for (const request of await cache.keys()) {
    const id = idOfKey(request.url);
    if (id === null) strays.push(request);
    else ids.set(id, null);
  }
  for (const request of strays) await cache.delete(request);
  for (const id of ids.keys()) {
    const response = await cache.match(metaKey(id));
    let receivedAt = NaN;
    try {
      receivedAt = response ? Number((await response.json()).receivedAt) : NaN;
    } catch {
      receivedAt = NaN;
    }
    ids.set(id, receivedAt);
  }
  const live = [...ids].filter(([, at]) => Number.isFinite(at) && at <= now && now - at <= MAX_AGE_MS).sort((a, b) => b[1] - a[1]);
  const kept = new Set(live.slice(0, Math.max(0, keep)).map(([id]) => id));
  for (const id of ids.keys()) {
    if (kept.has(id)) continue;
    await cache.delete(metaKey(id));
    await cache.delete(fileKey(id));
  }
}

/**
 * What a share carried, checked, and the one file if it may be kept. A
 * problem replaces the content: the page then says why nothing was saved.
 */
async function read(request) {
  const entry = { title: "", text: "", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 };
  const refuse = (code) => {
    if (entry.problem === null) entry.problem = code;
  };
  let file = null;
  try {
    const form = await request.formData();
    for (const name of TEXT_FIELDS) {
      const values = form.getAll(name);
      if (values.length > 1 || values.some((value) => typeof value !== "string")) refuse("unreadable");
      else if ((values[0] ?? "").length > MAX_FIELD_LENGTH) refuse("too_long");
      else entry[name] = values[0] ?? "";
    }
    // A form's empty file field is sent as a nameless, empty file, which some
    // parsers turn into an empty string: either way nothing was chosen.
    const values = form.getAll("file").filter((value) => value !== "" && !(typeof value !== "string" && value.size === 0 && value.name === ""));
    if (values.some((value) => typeof value === "string")) refuse("unreadable");
    const files = values.filter((value) => typeof value !== "string");
    entry.fileCount = files.length;
    if (files.length > 1) refuse("several_files");
    else if (files.length === 1) {
      const [only] = files;
      entry.fileType = only.type;
      entry.fileSize = only.size;
      if (!IMAGE_TYPES.includes(only.type)) refuse("unsupported_type");
      else if (only.size > MAX_FILE_BYTES) refuse("too_large");
      else file = only;
    }
  } catch {
    refuse("unreadable");
  }
  if (entry.problem !== null) {
    entry.title = "";
    entry.text = "";
    entry.url = "";
    file = null;
  }
  return { entry, file };
}

// When this worker last warmed each path. A worker that stops forgets.
const warmedAt = new Map();

/**
 * A GET to one of the save's paths, which starts the function behind it and
 * does nothing else (src/lib/capture/warm-up.ts). Never with a cookie, and
 * never with anything from a share. Its reply and any failure are ignored,
 * and it never throws: the share goes on as it would anyway.
 */
function warm(path) {
  const now = Date.now();
  const last = warmedAt.get(path);
  // A clock set back counts as a minute gone by.
  if (last !== undefined && last <= now && now - last < WARM_EVERY_MS) return Promise.resolve();
  warmedAt.set(path, now);
  return Promise.resolve()
    .then(() => fetch(new URL(path, self.location.origin).href, { method: "GET", credentials: "omit", cache: "no-store", priority: "low" }))
    .then(
      () => undefined,
      () => undefined,
    );
}

/**
 * A share: keep it on the device and send the window to the page that saves
 * it. `keep` holds the worker open for a warm-up begun here.
 */
async function receive(request, keep) {
  const now = Date.now();
  const id = self.crypto.randomUUID();
  const { entry, file } = await read(request);
  // A picture to keep: the page will upload it.
  if (file) keep(warm(WARM_PATHS.upload));
  try {
    const cache = await self.caches.open(SHARE_CACHE);
    await prune(cache, now, MAX_ENTRIES - 1);
    if (file) await cache.put(fileKey(id), new Response(file, { headers: { "content-type": file.type } }));
    await cache.put(metaKey(id), new Response(JSON.stringify({ id, receivedAt: now, ...entry }), { headers: { "content-type": "application/json" } }));
  } catch {
    // Nothing could be kept. The page finds no entry and says nothing was saved.
  }
  return Response.redirect(new URL(SHARE_PAGE_PATH + "?id=" + id, self.location.origin).href, 303);
}

function offlinePage(id) {
  // Only an id of the fixed shape goes into the page; anything else gets the bare address.
  const again = typeof id === "string" && ID_SHAPE.test(id) ? SHARE_PAGE_PATH + "?id=" + id : SHARE_PAGE_PATH;
  const heading = "This wasn&#39;t saved";
  const reason = "Your phone is offline. Connect to the internet, then tap Try again.";
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Save · Tuckaway</title><style>" +
    OFFLINE_STYLE +
    '</style></head><body><header><p class="bar">' +
    OFFLINE_ICON +
    "Tuckaway</p></header><main>" +
    '<p class="status">Not saved</p><h1 tabindex="-1" autofocus>' +
    heading +
    '</h1><p class="body">' +
    reason +
    "</p>" +
    '<a class="button" href="' +
    again +
    '">Try again</a><p class="alert" role="alert">' +
    heading +
    ". " +
    reason +
    "</p></main></body></html>";
  return new Response(html, {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": OFFLINE_POLICY, "cache-control": "no-store" },
  });
}

/** The share page, from the server as usual; only a network failure is answered here. */
async function passOn(request, url) {
  try {
    return await fetch(request);
  } catch {
    return offlinePage(url.searchParams.get("id"));
  }
}

self.addEventListener("install", () => {
  // The first share after the first visit is caught without a second visit.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      // An inbox of an older version of this worker is not read by anything.
      for (const name of await self.caches.keys()) {
        if (name.startsWith("tuckaway-share-") && name !== SHARE_CACHE) await self.caches.delete(name);
      }
      await prune(await self.caches.open(SHARE_CACHE), Date.now(), MAX_ENTRIES);
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.mode !== "navigate") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === "POST" && url.pathname === SHARE_TARGET_PATH && url.search === "") {
    // Started before the share is read, so the save's function starts while it is kept and its page loads.
    event.waitUntil(warm(WARM_PATHS.capture));
    event.respondWith(receive(request, (warming) => event.waitUntil(warming)));
  } else if (request.method === "GET" && url.pathname === SHARE_PAGE_PATH) {
    event.respondWith(passOn(request, url));
  }
});
