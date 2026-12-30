import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { BudgetSettings } from "@/lib/ai/budget";
import { isSameOrigin } from "@/lib/auth/origin";
import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { readPerItem } from "@/lib/budget/pace";
import { readOwnBudget, toBudgetStatus, type BudgetStatus } from "@/lib/budget/status";
import type { DataBudget } from "@/lib/limits/data-budget";
import { isWritePaceRefusal } from "@/lib/limits/write-pace";
import { namesBearerScheme } from "@/lib/tokens/format";

import { readImportsWaiting } from "./backlog";
import { importLogLine, type ImportLogFields } from "./log";
import { IMPORT_VALIDATION_MESSAGES, importIdFromPath, parseCreateImport, parseEmptyBody, type ParsedImport } from "./schema";

// The two import endpoints (USE-24). Both belong to a signed-in session and
// nothing else: a capture token can add items, never start or check an
// import. Both use the caller's own client, so row-level security, the column
// grants and the database functions' own filters decide what is reached. No
// service key is involved, and nothing a person chose, such as a file name,
// is ever sent here.

export type ImportDeps = {
  /** Who is asking, or null. This is the gate: the proxy's check is not relied on. */
  authenticate(): Promise<{ userId: string; supabase: SupabaseClient } | null>;
  log(line: string): void;
  now(): number;
  /** The daily AI ceilings and prices. Rejects when a setting is wrong. */
  budget(): BudgetSettings | Promise<BudgetSettings>;
  /**
   * The caller's image allowance (USE-166), read with their own client
   * (`data_budget_for_me`), or null when it could not be read. Never throws.
   * Absent: the check carries none.
   */
  dataBudget?(supabase: SupabaseClient): Promise<DataBudget | null>;
  /**
   * Whether the session has ended, asked only before a server error is sent:
   * an ended session is answered as signed out (src/lib/auth/session-ended.ts).
   */
  sessionEnded?(): Promise<boolean>;
};

/** The reply, and whether the route should start one worker run after it. */
export type ImportReply = { response: Response; startsRun: boolean };

/** `{"id":"<uuid>","skipAi":false}` is under 70 bytes. */
export const MAX_BODY_BYTES = 1024;
// One insert or one function call. A database that has not answered by now
// gets a fixed failure instead of a request that hangs.
export const BACKEND_TIMEOUT_MS = 5000;

const NO_STORE = { "cache-control": "private, no-store" };
const UNIQUE_VIOLATION = "23505";
/** The database's code for an account that has started too many imports with nothing kept from them (USE-395). */
const IMPORT_LIMIT = "TI006";

const MESSAGES = {
  ...IMPORT_VALIDATION_MESSAGES,
  forbidden_origin: "This request did not come from the app.",
  unknown_parameter: "The request has a parameter that is not accepted.",
  unsupported_media_type: "Send the request as application/json.",
  body_too_large: "The request is too large.",
  id_conflict: "This id cannot be used. Start again with a new id.",
  import_limit: "Too many imports were started in the last 8 days.",
  // One reply for an id that is not well formed, one that never existed and
  // another account's.
  not_found: "There is nothing at this address.",
  server_error: "The import could not be reached. Try again.",
} as const;

type Code = keyof typeof MESSAGES;

function reply(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

// Every refusal has a fixed code and a fixed message. Nothing from the
// request or the database is ever put into a reply.
function refuse(status: number, code: Code): Response {
  return reply(status, { error: code, message: MESSAGES[code] });
}

function isJson(request: Request): boolean {
  const type = request.headers.get("content-type") ?? "";
  return type.split(";")[0].trim().toLowerCase() === "application/json";
}

/** Read at most MAX_BODY_BYTES, counted while reading: Content-Length is only the sender's claim. */
async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; code: "body_too_large" | "invalid_json" }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, code: "body_too_large" };
  if (!request.body) return { ok: false, code: "invalid_json" };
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
  try {
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) };
  } catch {
    return { ok: false, code: "invalid_json" };
  }
}

type Who = { userId: string; supabase: SupabaseClient };
type Checked<T> = { ok: true; who: Who; input: T } | { ok: false; response: Response; outcome: string };

/**
 * The checks both endpoints make before anything is read, in order: no
 * capture token, a session, the app's own origin, the account the page was
 * drawn for, no query parameter, JSON, size, and a body of the right shape.
 */
async function check<T>(request: Request, deps: ImportDeps, parse: (body: unknown) => ParsedImport<T>): Promise<Checked<T>> {
  const unauthorized = () => ({ ok: false as const, response: Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE }), outcome: "unauthorized" });
  // A capture token is for adding items. It never reaches a session's
  // endpoints, even beside a valid cookie. Another scheme, such as Basic
  // added by a reverse proxy, is not ours and is ignored.
  if (namesBearerScheme(request.headers.get("authorization"))) return unauthorized();
  const who = await deps.authenticate();
  // The same body the proxy sends, so a signed-out caller sees one reply
  // whichever of the two turned it away.
  if (!who) return unauthorized();
  // A cookie is attached by the browser to requests from any site, so the
  // request must prove it came from the app's own pages.
  if (!isSameOrigin(request)) return { ok: false, response: refuse(403, "forbidden_origin"), outcome: "forbidden_origin" };
  const changed = accountChanged(request, who.userId);
  if (changed) return { ok: false, response: changed, outcome: "account_changed" };
  if (new URL(request.url).search !== "") return { ok: false, response: refuse(400, "unknown_parameter"), outcome: "unknown_parameter" };
  if (!isJson(request)) return { ok: false, response: refuse(415, "unsupported_media_type"), outcome: "unsupported_media_type" };
  const body = await readJson(request);
  if (!body.ok) return { ok: false, response: refuse(body.code === "body_too_large" ? 413 : 400, body.code), outcome: body.code };
  const parsed = parse(body.value);
  if (!parsed.ok) return { ok: false, response: refuse(400, parsed.code), outcome: parsed.code };
  return { ok: true, who, input: parsed.value };
}

function storedSkipAi(row: unknown): boolean | null {
  const value = (row as { skip_ai?: unknown } | null)?.skip_ai;
  return typeof value === "boolean" ? value : null;
}

/**
 * `POST /api/imports`, body `{ id, skipAi? }`: start an import. The reply says
 * the batch's "don't analyze" as the database fixed it. A repeat of the same
 * request answers 200 with the first one's; an id that is another account's
 * answers 409 and nothing else. An account that has started 100 in the last
 * 8 days, with nothing kept from any of them, gets 429 `import_limit`. One
 * whose large writes are over their pace (USE-398) gets the busy answer.
 */
export async function handleCreateImport(request: Request, deps: ImportDeps): Promise<Response> {
  return signedOutIfEnded(await createImport(request, deps), deps.sessionEnded);
}

async function createImport(request: Request, deps: ImportDeps): Promise<Response> {
  const started = deps.now();
  const log = (fields: Omit<ImportLogFields, "event" | "ms">) => deps.log(importLogLine({ event: "import_create", ...fields, ms: Math.max(0, deps.now() - started) }));
  try {
    const checked = await check(request, deps, parseCreateImport);
    if (!checked.ok) {
      log({ outcome: checked.outcome });
      return checked.response;
    }
    const { who, input } = checked;
    const row: { id: string; skip_ai?: boolean } = { id: input.id };
    if (input.skipAi !== undefined) row.skip_ai = input.skipAi;

    const { data, error } = await who.supabase.from("imports").insert(row).select("id, skip_ai").abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS)).single();
    if (!error) {
      const skipAi = storedSkipAi(data);
      if (skipAi === null) throw new Error("unexpected row");
      log({ importId: input.id, outcome: "created" });
      return reply(201, { id: input.id, skipAi });
    }
    if (error.code === IMPORT_LIMIT) {
      log({ outcome: "import_limit" });
      return refuse(429, "import_limit");
    }
    if (isWritePaceRefusal(error)) {
      log({ outcome: "write_pace" });
      return sessionBusyResponse();
    }
    // The error is not passed on or logged: it can quote the row.
    if (error.code !== UNIQUE_VIOLATION) throw new Error("insert failed");

    // Row-level security shows the row only to its owner, so finding it
    // means this is a repeat of the caller's own request.
    const existing = await who.supabase.from("imports").select("id, skip_ai").eq("id", input.id).abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS)).maybeSingle();
    if (existing.error) throw new Error("lookup failed");
    const skipAi = storedSkipAi(existing.data);
    if (skipAi === null) {
      log({ outcome: "id_conflict" });
      return refuse(409, "id_conflict");
    }
    log({ importId: input.id, outcome: "duplicate" });
    return reply(200, { id: input.id, skipAi });
  } catch {
    log({ outcome: "server_error" });
    return refuse(500, "server_error");
  }
}

const checkRow = z.object({
  pending: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  run: z.boolean(),
});

/**
 * `POST /api/imports/{id}/check`, body `{}`: the batch's items by status. The
 * import screen asks every 30 seconds while it is open. When the database
 * counted this check, which it does only while the batch has a pending item
 * and at most 300 times a day (threat 104), the route starts one worker run
 * after the reply. Whether it did is not in the reply.
 *
 * While items wait, the reply also carries `budget` (see `BudgetStatus`):
 * the caller's own spend today and whether their daily AI ceiling, or AI
 * credit that has run out, has paused reading, and until when, with the
 * import pace (USE-56). While paused, the pause of imports at 80% included,
 * or while the ceiling's settings are wrong, no run is started: it would
 * claim this user's jobs only to hand them back. `budget` is null when
 * nothing waits or it could not be read. `importsWaiting`, while this
 * import's items wait: every imported image of the caller's still waiting,
 * earlier imports' included, for the estimate; null when nothing of this
 * import waits or it could not be read. `dataBudget`, while items wait: the
 * caller's own image allowance (USE-166). While it is reached no run is
 * started either: the worker would hand this user's images back until it
 * starts again. Null when nothing waits or it could not be read.
 *
 * `skipAi` is the batch's "don't analyze" as it is now. Turning the owner's
 * setting on turns it on for a batch in progress (USE-54), and the page shows
 * that while it is open. Read with the caller's session, so only their own
 * batch is ever found; null when it could not be read.
 */
export async function handleCheckImport(request: Request, id: unknown, deps: ImportDeps): Promise<ImportReply> {
  const reply = await checkImport(request, id, deps);
  return { ...reply, response: await signedOutIfEnded(reply.response, deps.sessionEnded) };
}

async function checkImport(request: Request, id: unknown, deps: ImportDeps): Promise<ImportReply> {
  const started = deps.now();
  const log = (fields: Omit<ImportLogFields, "event" | "ms">) => deps.log(importLogLine({ event: "import_check", ...fields, ms: Math.max(0, deps.now() - started) }));
  const answer = (response: Response, startsRun = false): ImportReply => ({ response, startsRun });
  try {
    const checked = await check(request, deps, parseEmptyBody);
    if (!checked.ok) {
      log({ outcome: checked.outcome });
      return answer(checked.response);
    }
    // Nothing from the request is logged: the id is the caller's own text.
    const importId = importIdFromPath(id);
    if (!importId) {
      log({ outcome: "not_found" });
      return answer(refuse(404, "not_found"));
    }
    const [{ data, error }, batch] = await Promise.all([
      checked.who.supabase.rpc("check_import", { p_import_id: importId }).abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS)),
      checked.who.supabase.from("imports").select("skip_ai").eq("id", importId).abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS)).maybeSingle(),
    ]);
    if (error) throw new Error("check failed");
    // The counts are the answer; the batch's choice is extra, and missing it is no news.
    const skipAi = batch.error ? null : storedSkipAi(batch.data);
    const rows = z.array(checkRow).safeParse(data);
    if (!rows.success) throw new Error("unexpected rows");
    const row = rows.data[0];
    if (!row) {
      // Another account's import and one that never existed: the same answer.
      log({ outcome: "not_found" });
      return answer(refuse(404, "not_found"));
    }
    let startsRun = row.run;
    let budget: BudgetStatus | null = null;
    let importsWaiting: number | null = null;
    let dataBudget: DataBudget | null = null;
    let paused = false;
    if (row.pending > 0) {
      const { supabase, userId } = checked.who;
      // Only now: the import is the caller's own, and something of it waits.
      // Read beside the budget, with the caller's own session (USE-56).
      const waitingRead = readImportsWaiting(supabase);
      const allowanceRead = deps.dataBudget ? deps.dataBudget(supabase).catch(() => null) : Promise.resolve(null);
      let settings: BudgetSettings | null = null;
      try {
        settings = await deps.budget();
      } catch {
        // Wrong settings stop paid calls; a run would claim nothing.
        paused = true;
      }
      if (settings) {
        const now = deps.now();
        const [own, perItem] = await Promise.all([
          readOwnBudget(supabase, settings, BACKEND_TIMEOUT_MS),
          readPerItem(supabase, userId, settings.typicalImageTokens, now, BACKEND_TIMEOUT_MS),
        ]);
        // Unread, the run still starts: the worker checks the ceiling itself
        // before every paid call.
        if (own) {
          budget = toBudgetStatus(own, settings, now, perItem);
          // "imports" too: a run would only claim this user's imports and
          // give them back (threat 104).
          paused = budget.paused !== null;
        }
      }
      const waiting = await waitingRead;
      dataBudget = await allowanceRead;
      if (dataBudget?.reached) paused = true;
      // The larger of the two: an image read between the two reads is still
      // counted, and this import's own are never left out.
      importsWaiting = waiting === null ? null : Math.max(waiting, row.pending);
      if (paused) startsRun = false;
    }
    log({ importId, outcome: startsRun ? "run" : paused && row.run ? "paused" : "counted", pending: row.pending });
    return answer(reply(200, { pending: row.pending, ready: row.ready, failed: row.failed, budget, importsWaiting, skipAi, dataBudget }), startsRun);
  } catch {
    log({ outcome: "server_error" });
    return answer(refuse(500, "server_error"));
  }
}
