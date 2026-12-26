// A test gate in the built app's own process for "Tuckaway is busy"
// (USE-162). The local sign-in service never turns a session refresh away:
// it limits refreshes only per address that a header names, which nothing
// sends on this computer. So tests/built/start-app.ts can load this file into
// the server with `--import`, before Next.js, and the gate gives the server
// the hosted service's refusal itself.
//
// It wraps `globalThis.fetch` and touches one call only: a POST to
// `/auth/v1/token` with `grant_type=refresh_token`. Everything else passes
// through untouched. At each refresh it reads `<folder>/mode`:
//   - no file: the refresh goes on to the local service (open);
//   - `refuse`: answered as the hosted service turns a refresh away for its
//     allowance, and never passed on;
//   - `unreachable`: fails as a fetch does when the service can't be reached;
//   - `bucket <name>`: plays the hosted service's refresh allowance for the
//     server's one address (USE-225): 30 at once, then one every 2 seconds.
//     A refresh within it goes on to the local service; one past it is
//     answered as `refuse` answers. Each new name starts a full allowance.
// Each refresh adds one line to `<folder>/calls`: `429`, `unreachable` or the
// service's status. Never a token, a body or a cookie.
//
// It also counts, in `<folder>/others`, the calls the refresh guard (USE-225)
// must not cause: one line `user` for each `/auth/v1/user`, `logout` for each
// `/auth/v1/logout` and `keys` for each fetch of the key set. They pass
// through untouched.
//
// It installs itself only when TUCKAWAY_TEST_SIGN_IN_GATE names the folder,
// and then writes `<folder>/loaded`, so the starter can tell it is in place.
// It imports nothing from the app.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The setting that names the gate's folder. */
export const GATE_SETTING = "TUCKAWAY_TEST_SIGN_IN_GATE";

/**
 * The hosted sign-in service's answer to a refresh over its allowance, as the
 * auth library asks for it (with its API version header): the library reads
 * the code from the body only with the version header on the answer.
 */
export const REFUSAL = Object.freeze({
  status: 429,
  headers: Object.freeze({ "content-type": "application/json", "x-supabase-api-version": "2024-01-01", "x-sb-error-code": "over_request_rate_limit" }),
  body: JSON.stringify({ code: "over_request_rate_limit", message: "Request rate limit reached" }),
});

/**
 * @param {Parameters<typeof fetch>[0]} input
 * @param {RequestInit | undefined} init
 */
function isRefresh(input, init) {
  const request = input instanceof Request ? input : null;
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  if (method !== "POST") return false;
  let address;
  try {
    address = new URL(request ? request.url : String(input));
  } catch {
    return false;
  }
  return address.pathname.endsWith("/auth/v1/token") && address.searchParams.get("grant_type") === "refresh_token";
}

/** The calls counted in `others`, by the path's end. */
const COUNTED = Object.freeze({ "/auth/v1/user": "user", "/auth/v1/logout": "logout", "/auth/v1/.well-known/jwks.json": "keys" });

/**
 * @param {Parameters<typeof fetch>[0]} input
 * @returns {string | null}
 */
function counted(input) {
  let address;
  try {
    address = new URL(input instanceof Request ? input.url : String(input));
  } catch {
    return null;
  }
  for (const [end, name] of Object.entries(COUNTED)) if (address.pathname.endsWith(end)) return name;
  return null;
}

/** @param {string} folder */
function modeIn(folder) {
  try {
    return readFileSync(path.join(folder, "mode"), "utf8").trim();
  } catch {
    return "open";
  }
}

/**
 * `inner` with the gate in front of its session refreshes.
 *
 * @param {typeof fetch} inner
 * @param {string} folder
 * @returns {typeof fetch}
 */
export function gatedFetch(inner, folder) {
  const record = (/** @type {string} */ line) => appendFileSync(path.join(folder, "calls"), `${line}\n`);
  /** The allowance `bucket` plays, for the name it was started under. */
  let allowance = { name: "", tokens: 0, at: 0 };
  /** @param {string} name */
  const withinAllowance = (name) => {
    const now = Date.now();
    if (allowance.name !== name) allowance = { name, tokens: 30, at: now };
    allowance.tokens = Math.min(30, allowance.tokens + (now - allowance.at) / 2000);
    allowance.at = now;
    if (allowance.tokens < 1) return false;
    allowance.tokens -= 1;
    return true;
  };
  return async (input, init) => {
    if (!isRefresh(input, init)) {
      const name = counted(input);
      if (name) appendFileSync(path.join(folder, "others"), `${name}\n`);
      return inner(input, init);
    }
    const mode = modeIn(folder);
    if (mode === "refuse" || (mode.startsWith("bucket ") && !withinAllowance(mode))) {
      record(String(REFUSAL.status));
      return new Response(REFUSAL.body, { status: REFUSAL.status, headers: REFUSAL.headers });
    }
    if (mode === "unreachable") {
      record("unreachable");
      throw new TypeError("fetch failed");
    }
    const response = await inner(input, init);
    record(String(response.status));
    return response;
  };
}

const folder = process.env[GATE_SETTING];
if (folder) {
  const original = globalThis.fetch;
  globalThis.fetch = gatedFetch((input, init) => original(input, init), folder);
  writeFileSync(path.join(folder, "loaded"), "");
}
