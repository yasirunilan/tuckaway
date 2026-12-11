import type { SupabaseClient } from "@supabase/supabase-js";

import { isSameOrigin } from "@/lib/auth/origin";
import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { refusedRequest, type TakeRequest } from "@/lib/limits/requests";

import type { SearchLogger } from "./log";
import { parseSearch, QUERY_MESSAGES, type QueryCode } from "./query";
import { searchItems, type Meaning } from "./search";

/**
 * The largest valid request, written the longest way JSON allows: 200
 * characters, each as two `\uXXXX` escapes of six bytes, is 2,400 bytes, plus
 * the field name and punctuation. 4,096 leaves room and is still small.
 */
export const MAX_BODY_BYTES = 4096;

export type SearchDeps = {
  /** Who is asking, or null. This is the gate: the proxy's check is not relied on. */
  authenticate(): Promise<{ userId: string; supabase: SupabaseClient } | null>;
  /**
   * Count this request against the account's search limits (USE-116), with
   * the caller's own client. The first database call of every search.
   */
  takeRequest: TakeRequest;
  /** The meaning half: off, misconfigured, or a model and its settings. Read for each request. */
  meaning(): Meaning;
  log: SearchLogger;
  /**
   * Writes the line for a result that can't be read (USE-136): an item's id
   * and a fixed code, which a search line never holds.
   */
  writeLine(line: string): void;
  now(): number;
  /** Keeps `task` running after the reply is sent. In the app this is Next.js `after`. */
  defer(task: Promise<unknown>): void;
  /**
   * Whether the session has ended, asked only before a server error is sent:
   * an ended session is answered as signed out (src/lib/auth/session-ended.ts).
   */
  sessionEnded?(): Promise<boolean>;
};

const HTTP_MESSAGES = {
  forbidden_origin: "This request did not come from the app.",
  unsupported_media_type: "Send the request as application/json.",
  body_too_large: "The request is too large.",
  server_error: "The search could not be run. Try again.",
} as const;

type ErrorCode = keyof typeof HTTP_MESSAGES | QueryCode;

// One person's results, and they change with every save.
const NO_STORE = { "cache-control": "private, no-store" };

// Every refusal has a fixed code and a fixed message. Nothing from the
// request, least of all the query, is ever put into a reply.
function refuse(status: number, code: ErrorCode): Response {
  const message = code in HTTP_MESSAGES ? HTTP_MESSAGES[code as keyof typeof HTTP_MESSAGES] : QUERY_MESSAGES[code as QueryCode];
  return Response.json({ error: code, message }, { status, headers: NO_STORE });
}

function isJson(request: Request): boolean {
  const type = request.headers.get("content-type") ?? "";
  return type.split(";")[0].trim().toLowerCase() === "application/json";
}

type Body = { ok: true; value: unknown } | { ok: false; code: "body_too_large" | "invalid_json" | "empty_request" };

/**
 * Read at most MAX_BODY_BYTES. The size is counted while reading, because the
 * Content-Length header is the sender's claim and may be missing or wrong.
 * The same reading as the capture endpoints do, with a much smaller limit.
 */
async function readJsonBody(request: Request): Promise<Body> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, code: "body_too_large" };
  if (!request.body) return { ok: false, code: "empty_request" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return { ok: false, code: "body_too_large" };
    }
    chunks.push(value);
  }
  if (size === 0) return { ok: false, code: "empty_request" };

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    return { ok: false, code: "invalid_json" };
  }
  if (text.trim() === "") return { ok: false, code: "empty_request" };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, code: "invalid_json" };
  }
}

/** The day the usage counter is kept under. The database's clock runs in UTC. */
function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * `POST /api/search`: the signed-in user's items that match `q`, best first.
 *
 * A POST, not a GET: the query is personal data, and a query in an address
 * is written to request logs and browser history. The body is `{ "q": text }`
 * and nothing else. No field names a user, an item, a limit or a model.
 *
 * The checks run in the capture endpoints' order: who (401), from where
 * (403), for which account (409), how many (429, USE-116), what format
 * (415), what size (413), what content (400). The reply never says whether the meaning half ran.
 */
export async function handleSearch(request: Request, deps: SearchDeps): Promise<Response> {
  return signedOutIfEnded(await search(request, deps), deps.sessionEnded);
}

async function search(request: Request, deps: SearchDeps): Promise<Response> {
  const started = deps.now();
  const ms = () => Math.max(0, deps.now() - started);
  const refused = (status: number, code: ErrorCode) => {
    deps.log({ event: "search", outcome: code, ms: ms() });
    return refuse(status, code);
  };
  try {
    const who = await deps.authenticate();
    if (!who) {
      deps.log({ event: "search", outcome: "unauthorized", ms: ms() });
      return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });
    }
    // A cookie is attached by the browser to requests from any site, and a
    // search can cost a model call, so the request must prove it came from
    // the app's own pages.
    if (!isSameOrigin(request)) return refused(403, "forbidden_origin");
    // The page says which account it was drawn for. If the session is now
    // another account's, it gets no rows at all: they would be drawn under
    // the first account's (see page-account.ts).
    const changed = accountChanged(request, who.userId);
    if (changed) {
      deps.log({ event: "search", outcome: "account_changed", ms: ms() });
      return changed;
    }
    // Before anything is read or asked: a search over the account's limits
    // does no other database work and calls no model (USE-116).
    const verdict = await deps.takeRequest(who.supabase, "search");
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      deps.log({ event: "search", outcome: verdict.outcome, ms: ms() });
      return turnedAway;
    }
    if (!isJson(request)) return refused(415, "unsupported_media_type");

    const body = await readJsonBody(request);
    if (!body.ok) return refused(body.code === "body_too_large" ? 413 : 400, body.code);
    const parsed = parseSearch(body.value);
    if (!parsed.ok) return refused(400, parsed.code);

    let meaning: Meaning;
    try {
      meaning = deps.meaning();
    } catch {
      // Wrong settings switch the meaning half off; they never switch search off.
      meaning = { state: "config_error" };
    }
    // A query embedding that missed the deadline is counted when it ends,
    // after the reply if need be, and says so in a line of its own. If the
    // host cannot keep work alive after a reply (`after` throws without
    // `waitUntil`), the count is left to run unowned and may be lost; the
    // search itself still answers.
    const defer = (counting: Promise<"ok" | "failed">) => {
      const task = counting.then((counted) => deps.log({ event: "search", outcome: "late_count", counted }));
      try {
        deps.defer(task);
      } catch {
        deps.log({ event: "search", outcome: "defer_failed" });
      }
    };
    const run = await searchItems(who.supabase, who.userId, parsed.query, { meaning, today: utcDay(deps.now()), defer, writeLine: deps.writeLine });
    deps.log({ event: "search", outcome: "ok", embed: run.embed, counted: run.counted ?? undefined, results: run.page.items.length, ms: ms() });
    // `owner` lets the page check, once more, that these rows are for the
    // account it is showing. It is the caller's own id and nothing else.
    return Response.json({ ...run.page, owner: who.userId }, { status: 200, headers: NO_STORE });
  } catch {
    // The error is not logged: it could quote a row or the query.
    deps.log({ event: "search", outcome: "server_error", ms: ms() });
    return refuse(500, "server_error");
  }
}
