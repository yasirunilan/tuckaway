import { busyPagePolicy } from "@/lib/security/headers";
import { isShareId } from "@/lib/share/inbox";

import { BUSY_HEADING, BUSY_PARAGRAPH, BUSY_SHARE_PARAGRAPH, BUSY_SHARE_STATUS, BUSY_SIGN_OUT, BUSY_TAB_TITLE, BUSY_TRY_AGAIN } from "./busy-words";
import { SESSION_BUSY_HEADERS } from "./session-busy";

// The busy page (USE-162): what a page address shows while the session
// cannot be refreshed. The proxy draws it, as the service worker draws its
// offline page (src/lib/share/worker/offline-page.ts), with status 503 at the
// address that was asked for, so "Try again" is a plain reload. It is not an
// app document: no script at any address, the share address included, no image
// file, no font file, nothing of any account and nothing from the request.
// USE-208's service worker shows its own page for a share it keeps, telling
// busy by `X-Tuckaway-Busy`, so it needs no script here (the plan, 1e).
// The router never keeps a 503 that is not an RSC answer, so a link pressed
// inside the app loads the address as a new page and shows this one.
//
// It never checks by itself: every request that carries the kept cookie makes
// the proxy ask the sign-in service again, so a page that polled would use up
// the allowance it waits for.

/** The share page's path. */
export const SHARE_PAGE_PATH = "/share";

/**
 * The page's one style block: the offline page's, with the `pending` status,
 * the quiet "Sign out" button and its focus ring (docs/DESIGN.md, "Tuckaway is
 * busy", section 1). One `prefers-color-scheme` rule gives dark.
 */
export const BUSY_PAGE_STYLE =
  ":root{color-scheme:light dark;--background:#FAF7F2;--foreground:#1F1B16;--muted:#6B6257;--pending:#7A4F00;--accent:#2F5D50;--accent-hover:#264D42;--on-accent:#FFFFFF;--border:#E4DDD1;--sunken:#F1ECE3}" +
  "@media (prefers-color-scheme:dark){:root{--background:#1A1714;--foreground:#EFE9E0;--muted:#A99F92;--pending:#E0B565;--accent:#8FC7B4;--accent-hover:#A6D6C5;--on-accent:#12241E;--border:#3A342D;--sunken:#2E2924}}" +
  "body{margin:0;background:var(--background);color:var(--foreground);font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
  "header{border-bottom:1px solid var(--border)}" +
  ".bar,main{max-width:640px;margin:0 auto;padding:0 24px}.bar{padding:0 16px}@media (min-width:768px){.bar,main{padding:0}}" +
  ".bar{min-height:3.5rem;display:flex;align-items:center;gap:10px;font-family:Georgia,serif;font-size:1.125rem;font-weight:500}.bar svg{flex-shrink:0}" +
  "main{padding-top:48px;padding-bottom:24px}" +
  ".status{display:flex;align-items:center;gap:8px;margin:0 0 8px;color:var(--pending);font-size:0.875rem;font-weight:500;line-height:1.4}" +
  ".status svg{flex-shrink:0}" +
  "h1{margin:0;font-family:Georgia,serif;font-size:1.5rem;font-weight:500;line-height:1.25}" +
  ".body{margin:12px 0 0;color:var(--muted);font-size:0.9375rem;line-height:1.5}" +
  ".button{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:3.25rem;margin-top:24px;padding:0 16px;border-radius:10px;background:var(--accent);color:var(--on-accent);font-size:1rem;font-weight:500;text-decoration:none}" +
  "form{margin:24px 0 0}" +
  ".quiet{display:block;box-sizing:border-box;width:100%;min-height:3rem;margin:0;padding:0 16px;border:0;border-radius:10px;background:none;font:inherit;color:var(--accent);font-size:1rem;font-weight:500;cursor:pointer}" +
  ".button,.quiet{scroll-margin:8px}.button:focus-visible,.quiet:focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
  "html{-webkit-tap-highlight-color:transparent}" +
  ".button,.quiet{transition:background-color 100ms cubic-bezier(0.2,0,0,1),scale 100ms cubic-bezier(0.2,0,0,1)}" +
  ".button:active{background:var(--accent-hover)}" +
  ".quiet:active{background:var(--sunken)}" +
  "@media (prefers-reduced-motion:no-preference){.button:active,.quiet:active{scale:0.98}}";

/** The style block's SHA-256, base64, for the page's own policy. busy-page.test.ts checks it against the block. */
export const BUSY_PAGE_STYLE_HASH = "8P3uZ/CYAt/R1Q1WFKN8iX43Gxa/V07tFQvN00/X2/Q=";

/** The page's own policy, in place of the app's (src/lib/security/headers.ts). */
export const BUSY_PAGE_POLICY = busyPagePolicy(BUSY_PAGE_STYLE_HASH);

// The app icon before the wordmark, from docs/design/logo/icon.svg, as decoration (src/components/app-icon.tsx).
const APP_ICON =
  '<svg width="32" height="32" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
  '<rect width="48" height="48" rx="10.5" fill="#2F5D50"/>' +
  '<path fill="#FAF7F2" fill-rule="evenodd" d="M12 12H18A6 6 0 0 0 30 12H36A3 3 0 0 1 39 15V33A3 3 0 0 1 36 36H12A3 3 0 0 1 9 33V15A3 3 0 0 1 12 12Z M15 21H33V33H15Z M18 24H30V27L27 30H18Z"/></svg>';

// The app's clock icon (src/components/icons.tsx), with presentation
// attributes only: the policy allows no style attribute.
const CLOCK =
  '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  '<circle cx="10" cy="10" r="7.25"/><path d="M10 6v4l2.5 1.5"/></svg>';

function text(words: string): string {
  return words.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * The busy page's markup. `atShare`: the address is a share's
 * (`isShareAddress`), which adds "Not saved yet" and says what was shared is
 * kept on this device. The page never reads, prunes or deletes the share, so
 * it cannot know whether it is still held; "up to" keeps the line true when it
 * has gone.
 */
export function busyPage(atShare: boolean): string {
  const status = atShare ? `<p class="status">${CLOCK}${text(BUSY_SHARE_STATUS)}</p>` : "";
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${text(BUSY_TAB_TITLE)}</title><style>${BUSY_PAGE_STYLE}</style></head>` +
    `<body><header><p class="bar">${APP_ICON}Tuckaway</p></header><main>` +
    `${status}<h1>${text(BUSY_HEADING)}</h1><p class="body">${text(atShare ? BUSY_SHARE_PARAGRAPH : BUSY_PARAGRAPH)}</p>` +
    // An empty href loads the same address again, with its query.
    `<a class="button" href="">${text(BUSY_TRY_AGAIN)}</a>` +
    // A plain form post: Sign out works while busy (src/app/api/sign-out/route.ts).
    `<form method="post" action="/api/sign-out"><button class="quiet" type="submit">${text(BUSY_SIGN_OUT)}</button></form>` +
    "</main></body></html>"
  );
}

/**
 * Whether an address is a share's: the share page with exactly one `id` of
 * the inbox's shape and no `missed` (the plan's addendum, 2). The service
 * worker keeps each share it receives, then opens `/share?id=<id>`, so only
 * there was something kept. The share target's fallback sends people to
 * `/share?missed=1` when no worker caught the share, and a bare `/share` says
 * nothing; the share lines would be false at both. Only the id's shape is
 * read, never written into the page. Takes a path the proxy has already freed
 * of trailing slashes.
 */
export function isShareAddress(pathname: string, query: URLSearchParams): boolean {
  if (pathname !== SHARE_PAGE_PATH || query.has("missed")) return false;
  const ids = query.getAll("id");
  return ids.length === 1 && isShareId(ids[0]);
}

/** The busy page as the proxy sends it: 503, its own policy, never cached. `HEAD` gets the same headers and no body. */
export function busyPageResponse(pathname: string, query: URLSearchParams, method: string): Response {
  const headers = { ...SESSION_BUSY_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": BUSY_PAGE_POLICY };
  return new Response(method === "HEAD" ? null : busyPage(isShareAddress(pathname, query)), { status: 503, headers });
}
