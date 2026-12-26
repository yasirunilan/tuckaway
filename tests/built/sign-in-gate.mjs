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
//   - `unreachable`: fails as a fetch does when the service can't be reached.
// Each refresh adds one line to `<folder>/calls`: `429`, `unreachable` or the
// service's status. Never a token, a body or a cookie.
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
  return async (input, init) => {
    if (!isRefresh(input, init)) return inner(input, init);
    const mode = modeIn(folder);
    if (mode === "refuse") {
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
