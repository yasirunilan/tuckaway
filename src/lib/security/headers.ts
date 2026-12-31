// The browser's own rules for what a page of this app may run, load, send and
// be shown inside (threat 17, and framing). This module is the only place a
// directive is written. It imports nothing from the app, because
// `next.config.ts` loads it by relative path before the app is built.
//
// Two callers send the app's policy:
// - `src/proxy.ts` sends the policy with a fresh nonce on every reply it
//   handles, and puts the same value on the request so that Next.js stamps
//   the nonce on every script it renders for that page.
// - `next.config.ts` sends the fixed form (no nonce, so no script at all), the
//   companion headers and HSTS on every reply, including the paths the proxy never
//   sees (`/_next/static/`, `/_next/image`, `/favicon.ico`). On a reply the
//   proxy handled, the proxy's policy replaces the fixed one.

export const CSP_HEADER = "Content-Security-Policy";

/** The setting the storage origin is read from. Named in errors; its value never is. */
export const STORAGE_URL_SETTING = "NEXT_PUBLIC_SUPABASE_URL";

export class StorageOriginError extends Error {
  constructor(reason: string) {
    super(`${STORAGE_URL_SETTING} is not a usable storage address: ${reason}. See .env.example.`);
    this.name = "StorageOriginError";
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// What an origin may look like once parsed. Anything else could add a source
// or a directive to the policy, so it is refused rather than escaped.
const ORIGIN_SHAPE = /^https?:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[::1\])(?::\d{1,5})?$/;

/**
 * The Supabase origin, for `connect-src`, from the
 * deployment's setting. Only the origin is used, so a path or query in the
 * setting cannot reach the policy. Unset or blank gives null: the policy is
 * then built without it (a build with no settings, as in CI). Anything set
 * that is not a plain `https` origin, or `http` on a local address, throws.
 */
export function storageOrigin(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new StorageOriginError("it is not an absolute address");
  }
  if (url.username !== "" || url.password !== "") throw new StorageOriginError("it carries a user name or password");
  if (url.protocol === "http:") {
    if (!LOCAL_HOSTS.has(url.hostname)) throw new StorageOriginError("http is allowed only for a local address; use https");
  } else if (url.protocol !== "https:") {
    throw new StorageOriginError("it must start with https://");
  }
  if (!ORIGIN_SHAPE.test(url.origin)) throw new StorageOriginError("its host name has characters a policy cannot hold");
  return url.origin;
}

// A nonce is base64 from the proxy. Checked here so that a value from anywhere
// else cannot add a source to the policy.
const NONCE_SHAPE = /^[A-Za-z0-9+/]{22,}={0,2}$/;

/**
 * Cloudflare's origin, for the security check's widget (USE-103): its script,
 * and the frame it draws the check in. Pre-clearance stays off, so nothing on
 * a page of the app's own sends a request there.
 */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

export type PolicyOptions = {
  /** The per-request nonce, or null for the fixed form, which allows no script. */
  nonce: string | null;
  storageOrigin: string | null;
  /** `next dev` only. Never true in a production build. */
  development: boolean;
  /**
   * The security check is on (a site key is set; USE-103). Its two sources
   * go on every page the proxy draws, not only the three with the widget:
   * moving between pages in the app keeps the first page's policy.
   */
  turnstile: boolean;
};

/** The Content-Security-Policy value. */
export function contentSecurityPolicy({ nonce, storageOrigin: storage, development, turnstile }: PolicyOptions): string {
  if (nonce !== null && !NONCE_SHAPE.test(nonce)) throw new Error("A policy nonce must be base64 of at least 16 bytes.");
  const extra = storage === null ? [] : [storage];

  // With a nonce, only script the server stamped runs, and what that script
  // loads ('strict-dynamic'). 'self' is ignored by browsers that understand
  // 'strict-dynamic' and is there for those that do not. Without a nonce
  // (the fixed form) no script runs at all. Development adds 'unsafe-eval',
  // which React uses there to rebuild server error stacks.
  const script = nonce === null ? ["'none'"] : ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"];
  // Cloudflare's script, for browsers that do not understand
  // 'strict-dynamic'. The others load it because the app's own script adds
  // it, with the nonce.
  const check = turnstile && nonce !== null;
  if (check) script.push(TURNSTILE_ORIGIN);
  if (development && nonce !== null) script.push("'unsafe-eval'");
  // Development's error overlay and badge add <style> elements without a
  // nonce (seen in Chrome). A production page has none: Tailwind is one file
  // and next/font serves its own.
  const style = development ? ["'self'", "'unsafe-inline'"] : ["'self'"];

  const directives: [string, string[]][] = [
    ["default-src", ["'self'"]],
    ["script-src", script],
    ["style-src", style],
    // blob: is the add sheet's preview and the row shown while a picture
    // uploads, the share page's preview of a shared picture (on its saved
    // row too), the second step's QR code, and an item page's picture drawn
    // from the bytes of its own check (USE-130). Development's badge draws a
    // data: image; production has none.
    // A saved picture comes from the app's own image route (USE-130), so
    // storage's origin is not here: nothing on a page loads from storage.
    ["img-src", ["'self'", "blob:", ...(development ? ["data:"] : [])]],
    // The sign-in page's request for a code goes straight to the sign-in
    // service, on the Supabase origin (USE-31); everything else to the app.
    ["connect-src", ["'self'", ...extra]],
    ["font-src", ["'self'"]],
    ["object-src", ["'none'"]],
    // The security check's own frame (USE-103); no other frame.
    ["frame-src", check ? [TURNSTILE_ORIGIN] : ["'none'"]],
    // The share target's service worker, /sw.js. A worker from blob: or from
    // storage is still refused (threats 17 and 99).
    ["worker-src", ["'self'"]],
    ["frame-ancestors", ["'none'"]],
    ["base-uri", ["'none'"]],
    ["form-action", ["'self'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");
}

/**
 * Sent with the policy on every reply, from `next.config.ts`.
 *
 * - nosniff: without it a reply of the app's own that is not script could be
 *   run as script under 'self'.
 * - X-Frame-Options: the framing rule for browsers that ignore frame-ancestors.
 * - Referrer-Policy same-origin: no referrer leaves the app. Not no-referrer:
 *   under it a browser sends `Origin: null` on the app's own POST requests,
 *   and the origin checks of the endpoints and of server actions refuse that.
 * - Permissions-Policy: features the app does not use, switched off.
 */
export const COMPANION_HEADERS: readonly { key: string; value: string }[] = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  // Only names Chrome recognises: for any other it logs an error on every
  // page (USE-205). So not `browsing-topics`: Google has removed the Topics
  // API from Chrome, and Chrome 159 no longer knows the name. A Chrome that
  // still has the API (151 does) leaves it to the browser's own setting; no
  // script of the app's own calls it.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
];

/**
 * Sent with a stored picture by the image route, GET /api/items/[id]/image
 * (USE-130, threat 208). The bytes are the owner's upload, served from the
 * app's own origin, so they must never be taken for a page or a script here:
 *
 * - nosniff: the browser keeps to the type the route read from the bytes.
 * - A policy that, should the file ever be opened as a document, lets it run,
 *   load and frame nothing, in a sandbox with no origin of its own.
 * - CORP same-origin: no other site may embed it.
 *
 * A header the proxy sets replaces a route handler's own, so the proxy sets
 * this policy itself on a GET it passes on to the image route, and leaves
 * Cache-Control to the route; tests/built/image-route.test.ts checks the reply.
 */
export const IMAGE_REPLY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  [CSP_HEADER]: "default-src 'none'; img-src 'self'; sandbox",
};

/**
 * The busy page's policy (USE-162; src/lib/auth/busy-page.ts), in place of
 * the app's: nothing loads, no script runs, the page's one style block is
 * allowed by its hash and nothing else, and its one form posts to this site.
 * `styleHash` is that block's SHA-256, base64; busy-page.test.ts checks it.
 */
export function busyPagePolicy(styleHash: string): string {
  return `default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

/**
 * The policy of the share worker's own page (USE-22, USE-404;
 * src/lib/share/worker/offline-page.ts), which the worker builds on the
 * device and the server never sends: nothing loads, there is no form, and the
 * page's one style block and its one script are allowed by their hashes.
 * Each is that block's SHA-256, base64; src/lib/share/sw.test.ts checks them.
 */
export function offlinePagePolicy(styleHash: string, scriptHash: string): string {
  return `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

/**
 * HTTPS only, for two years, for the app's host and every name under it (the
 * owner's decision of 9 December 2026, USE-94). The app sends it itself
 * because Vercel's own header on a custom domain has no `includeSubDomains`.
 * It covers names under the app's host, not its siblings or the parent
 * domain. No `preload`: that would need its own decision from the owner, and
 * it is hard to undo.
 *
 * Not under `next dev`: browsers ignore it over `http`, but a development
 * server on `https://localhost` would pin `localhost` and every `*.localhost`
 * name to HTTPS for two years.
 */
export const HSTS_HEADER: { key: string; value: string } = { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" };

/**
 * Every header `next.config.ts` sends on every path: the fixed policy, the
 * companions and, outside development, HSTS. The fixed policy runs no script,
 * so it never has the security check's sources either.
 */
export function fixedSecurityHeaders(options: Omit<PolicyOptions, "nonce" | "turnstile">): { key: string; value: string }[] {
  return [
    { key: CSP_HEADER, value: contentSecurityPolicy({ ...options, nonce: null, turnstile: false }) },
    ...COMPANION_HEADERS,
    ...(options.development ? [] : [HSTS_HEADER]),
  ];
}
