// The live sign-in service's version, read at every backup run that gets past
// the account list (USE-290, decision 229). Several protections rest on the
// order in which the sign-in service does its steps, which the team reads in
// its source for one release. Supabase can move the live service to a newer
// release at any time, so the run compares the version the service reports
// with the one the team last read, and reports the result in its own field,
// `signInVersion`, beside the backup's outcome, which it never changes.
//
// The request goes to the project's own sign-in service, at the address of a
// setting (trust boundary 3), with the publishable key only: the call is tied
// to no account, so the secret key never goes with it (CLAUDE.md rule 2). The
// reply is untrusted (rule 4): only a version of the plain form below gets
// through, and nothing else from it, not its status, a header or any text,
// reaches the field, the log or the ping.

import { z } from "zod";

import { UNREADABLE } from "./triggers";

/** The last release the team read, on 23 December 2026. The README names it too (sign-in-version.test.ts). */
export const READ_SIGN_IN_VERSION = "v2.200.0";

/** The live version is the one the team last read. */
export const SIGN_IN_VERSION_OK = "ok";
/** A 200 reply that holds no plain version. */
export const NOT_A_VERSION = "not_a_version";

/** The read's own time, body included, unless the run has less left. */
export const SIGN_IN_VERSION_TIMEOUT_MS = 5_000;
/** The service's reply is about 100 bytes; a longer one is not read further. */
export const HEALTH_REPLY_MAX_BYTES = 4096;

// `v`, then three numbers of up to four digits with no leading zero. `$` in a
// JavaScript pattern is the end of the text, so a trailing newline fails.
const VERSION_PART = "v(?:0|[1-9]\\d{0,3})\\.(?:0|[1-9]\\d{0,3})\\.(?:0|[1-9]\\d{0,3})";
const VERSION = new RegExp(`^${VERSION_PART}$`);
const FIELD = new RegExp(`^(?:${SIGN_IN_VERSION_OK}|${UNREADABLE}|${NOT_A_VERSION}|moved:${VERSION_PART}->${VERSION_PART})$`);

/** What the service's health reply is read for: its `version`, and nothing else of it. */
const healthReply = z.object({ version: z.string().regex(VERSION) });

/**
 * Whether `value` is a `signInVersion` field in its fixed form, at most 40
 * characters: what the log line and the ping take, and nothing else.
 */
export function isSignInVersionField(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && FIELD.test(value);
}

/** The field for a live version read in its plain form: `ok`, or `moved:<read>-><live>`, an older release included. */
export function signInVersionField(live: string): string {
  return live === READ_SIGN_IN_VERSION ? SIGN_IN_VERSION_OK : `moved:${READ_SIGN_IN_VERSION}->${live}`;
}

/** `<url>/auth/v1/health`, or null for a setting that is missing or is not a plain http(s) address. */
export function healthAddress(url: string | undefined): URL | null {
  if (!url || url.length > 2048) return null;
  let base: URL;
  try {
    base = new URL(url.trim());
  } catch {
    return null;
  }
  if ((base.protocol !== "https:" && base.protocol !== "http:") || base.username !== "" || base.password !== "" || base.search !== "" || base.hash !== "") return null;
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/auth/v1/health`;
  return base;
}

/** The body's bytes, or null once it is longer than `limit`. */
async function bodyUpTo(response: Response, limit: number): Promise<Uint8Array | null> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The field for a 200 reply's body: its version compared, or `not_a_version`. */
function fieldOfBody(bytes: Uint8Array): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return NOT_A_VERSION;
  }
  const reply = healthReply.safeParse(parsed);
  return reply.success ? signInVersionField(reply.data.version) : NOT_A_VERSION;
}

export type SignInVersionRead = {
  /** `NEXT_PUBLIC_SUPABASE_URL`. */
  url: string | undefined;
  /** `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, a public value: the only credential sent. */
  publishableKey: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Reads the live version and returns the `signInVersion` field. Never
 * throws. One deadline covers the whole call, the body included: a reply
 * whose headers come and whose body then stalls is `unreadable` by then too.
 */
export async function readSignInVersion({ url, publishableKey, fetchImpl = fetch, timeoutMs = SIGN_IN_VERSION_TIMEOUT_MS }: SignInVersionRead): Promise<string> {
  const target = healthAddress(url);
  if (!target || !publishableKey) return UNREADABLE;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<string>((resolve) => {
    timer = setTimeout(
      () => {
        controller.abort();
        resolve(UNREADABLE);
      },
      Math.max(0, timeoutMs),
    );
  });
  const read = async (): Promise<string> => {
    try {
      const response = await fetchImpl(target, {
        method: "GET",
        headers: { apikey: publishableKey },
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        return UNREADABLE;
      }
      const bytes = await bodyUpTo(response, HEALTH_REPLY_MAX_BYTES);
      return bytes === null ? UNREADABLE : fieldOfBody(bytes);
    } catch {
      return UNREADABLE;
    }
  };
  try {
    return await Promise.race([read(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
