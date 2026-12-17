import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isSameOrigin } from "@/lib/auth/origin";
import { ACCOUNT_CHANGED_BODY, PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { decodeCursor, isCursorTime, isUuid, toCursorTime } from "@/lib/items/cursor";
import { imageRoute } from "@/lib/items/image-url";
import type { DataBudget } from "@/lib/limits/data-budget";
import { refusedRequest, type TakeRequest } from "@/lib/limits/requests";
import { namesBearerScheme } from "@/lib/tokens/format";

import { allowanceFor, utcDay, type DayCount } from "./allowance";
import { LINK_BATCH } from "./limits";
import { exportLogLine, type ExportLogFields } from "./log";
import { buildPlan } from "./plan";
import { ExportTooLargeError, readExportWeek, readItemsPage, readOwnImages, readPlanItems, readStoredFiles, recordExportImages } from "./read";

// The three export endpoints (USE-46). The browser builds the export; these
// only hand it a plan, the item records in pages, and the addresses of
// the owner's own images in small batches. Each belongs to a signed-in
// session and nothing else, reads with the caller's own client, and holds
// nothing after it answers. No service key is involved.
//
// Every endpoint checks, in order: no capture token (401), a session (401),
// that the request came from the app's own pages (403, on GET too: these
// replies carry the whole archive), that it names the account the page was
// drawn for (409, required here), the account's request limits (429,
// USE-116), then its query and body (400, 413, 415).

export type ExportDeps = {
  /** Who is asking, or null. This is the gate: the proxy's check is not relied on. */
  authenticate(): Promise<{ userId: string; supabase: SupabaseClient } | null>;
  /**
   * Count this request against the account's export limits (USE-116), with
   * the caller's own client. Every export request counts: the plan, each
   * page of records and each batch of links.
   */
  takeRequest: TakeRequest;
  /**
   * The caller's image allowance (USE-166), read with their own client
   * (`data_budget_for_me`), or null when it could not be read. Never throws.
   * Absent: the plan carries none.
   */
  dataBudget?(supabase: SupabaseClient): Promise<DataBudget | null>;
  /** EXPORT_WEEKLY_IMAGE_CAP, or null when the setting is wrong. */
  weeklyImageCap(): number | null;
  log(line: string): void;
  now(): number;
  /**
   * Whether the request's session is one the database refuses (ended, or
   * not past the authenticator app), asked only before a server error is
   * sent: it is then answered as signed out (src/lib/auth/session-ended.ts).
   */
  sessionEnded?(): Promise<boolean>;
};

/** `{"ids":[20 uuids]}` is under 800 bytes. */
export const MAX_BODY_BYTES = 2048;

const NO_STORE = { "cache-control": "private, no-store" };

export const MESSAGES = {
  forbidden_origin: "This request did not come from the app.",
  unknown_parameter: "The request has a parameter that is not accepted.",
  invalid_cursor: "The cursor is not valid. Start the export again.",
  unsupported_media_type: "Send the request as application/json.",
  body_too_large: "The request is too large.",
  invalid_json: "The request body is not valid JSON.",
  invalid_request: "The request is not one this endpoint takes.",
  too_large: "This library is too large to export here.",
  export_limit: "The weekly image export limit is reached.",
  server_error: "The export could not be read. Try again.",
} as const;

type Code = keyof typeof MESSAGES;
type Who = { userId: string; supabase: SupabaseClient };

function refuse(status: number, code: Code, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error: code, message: MESSAGES[code], ...extra }, { status, headers: NO_STORE });
}

/**
 * The request proves it came from the app's own pages. A browser sends no
 * `Origin` on a same-origin GET, but always sends `Sec-Fetch-Site`, which a
 * page cannot set; so a GET may pass on that alone. Anything else, and every
 * POST, must carry an `Origin` that names this host.
 */
function fromOwnPages(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (request.method === "GET" && site === "same-origin" && request.headers.get("origin") === null) return true;
  return isSameOrigin(request);
}

type Checked = { who: Who } | { response: Response; outcome: string };

async function check(request: Request, deps: ExportDeps): Promise<Checked> {
  const unauthorized = { response: Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE }), outcome: "unauthorized" };
  // A capture token is for adding items. It never reaches a session's
  // endpoints, even beside a valid cookie.
  if (namesBearerScheme(request.headers.get("authorization"))) return unauthorized;
  const who = await deps.authenticate();
  if (!who) return unauthorized;
  if (!fromOwnPages(request)) return { response: refuse(403, "forbidden_origin"), outcome: "forbidden_origin" };
  // Required here, not optional: a reply holds the whole archive, and must
  // never be drawn under another account's page (threat 119). Nothing from
  // the header is put into the reply.
  if (request.headers.get(PAGE_ACCOUNT_HEADER) !== who.userId) {
    return { response: Response.json(ACCOUNT_CHANGED_BODY, { status: 409, headers: NO_STORE }), outcome: "account_changed" };
  }
  // The first database call: over the account's limits, nothing is read,
  // counted or signed (USE-116).
  const verdict = await deps.takeRequest(who.supabase, "export");
  const turnedAway = refusedRequest(verdict);
  if (turnedAway) return { response: turnedAway, outcome: verdict.outcome };
  return { who };
}

/** The shared shape: check, answer, one log line, and `owner` in every reply that carries data. */
async function handle(request: Request, deps: ExportDeps, event: ExportLogFields["event"], answer: (who: Who) => Promise<{ response: Response; fields: Omit<ExportLogFields, "event" | "ms"> }>): Promise<Response> {
  const started = deps.now();
  const log = (fields: Omit<ExportLogFields, "event" | "ms">) => deps.log(exportLogLine({ event, ...fields, ms: Math.max(0, deps.now() - started) }));
  try {
    const checked = await check(request, deps);
    if ("response" in checked) {
      log({ outcome: checked.outcome });
      return checked.response;
    }
    const { response, fields } = await answer(checked.who);
    log(fields);
    return response;
  } catch (error) {
    if (error instanceof ExportTooLargeError) {
      log({ outcome: "too_large" });
      return refuse(413, "too_large");
    }
    // The error is not logged: a database error can quote a row.
    log({ outcome: "server_error" });
    // A session the database refuses gets the signed-out answer, never a server error.
    return signedOutIfEnded(refuse(500, "server_error"), deps.sessionEnded);
  }
}

function ok(body: Record<string, unknown>, owner: string): Response {
  // `owner` lets the page check, once more, that the reply is for the
  // account it is building. It is the caller's own id and nothing else.
  return Response.json({ ...body, owner }, { status: 200, headers: NO_STORE });
}

/** The cap, logging once per request when the setting is wrong; a wrong setting exports no images. */
function capOf(deps: ExportDeps, event: ExportLogFields["event"]): number {
  const cap = deps.weeklyImageCap();
  if (cap === null) {
    deps.log(exportLogLine({ event, outcome: "cap_config_error" }));
    return 0;
  }
  return cap;
}

/**
 * `GET /api/export`: what the export will hold. Item and image counts, the
 * image bytes, the parts with the ids of the images in each, the image items
 * whose file storage does not have, and how many images the weekly cap still
 * allows. `asOf` is when the plan was made; the items pages read nothing
 * saved after it. `dataBudget`: the caller's own image allowance (USE-166),
 * so the page can say before starting whether the images may be exported
 * now; null when it could not be read.
 */
export function handlePlan(request: Request, deps: ExportDeps): Promise<Response> {
  return handle(request, deps, "export_plan", async (who) => {
    if (new URL(request.url).search !== "") return { response: refuse(400, "unknown_parameter"), fields: { outcome: "unknown_parameter" } };
    const now = deps.now();
    const asOf = toCursorTime(new Date(now).toISOString());
    if (!asOf) throw new Error("clock");
    const today = utcDay(now);
    const cap = capOf(deps, "export_plan");
    const [items, files, week, dataBudget] = await Promise.all([
      readPlanItems(who.supabase, who.userId, asOf),
      readStoredFiles(who.supabase, who.userId),
      readExportWeek(who.supabase, who.userId, today),
      deps.dataBudget ? deps.dataBudget(who.supabase).catch(() => null) : Promise.resolve(null),
    ]);
    const plan = buildPlan(who.userId, items, files);
    const allowance = allowanceFor(week, cap, plan.images, today);
    return {
      response: ok(
        {
          asOf,
          items: plan.items,
          images: plan.images,
          bytes: plan.bytes,
          missingIds: plan.missingIds,
          parts: plan.parts,
          imageAllowance: { left: allowance.left, fullExportFrom: allowance.fullExportFrom, cap, today, week },
          dataBudget,
        },
        who.userId,
      ),
      fields: { outcome: "ok", items: plan.items, images: plan.images, parts: plan.parts.length },
    };
  });
}

/**
 * `GET /api/export/items?asOf=...&cursor=...`: one page of item records,
 * oldest first. `asOf` is the plan's; `cursor` is the last page's
 * `nextCursor`. Nothing else is accepted, and neither can name a user: whose
 * rows are read is decided by the session alone.
 */
export function handleItems(request: Request, deps: ExportDeps): Promise<Response> {
  return handle(request, deps, "export_items", async (who) => {
    const params = new URL(request.url).searchParams;
    for (const name of params.keys()) {
      if (name !== "asOf" && name !== "cursor") return { response: refuse(400, "unknown_parameter"), fields: { outcome: "unknown_parameter" } };
    }
    const asOf = params.getAll("asOf");
    const cursors = params.getAll("cursor");
    if (asOf.length !== 1 || !isCursorTime(asOf[0]) || cursors.length > 1) return { response: refuse(400, "invalid_cursor"), fields: { outcome: "invalid_cursor" } };
    const cursor = cursors.length === 1 ? decodeCursor(cursors[0]) : null;
    if (cursors.length === 1 && !cursor) return { response: refuse(400, "invalid_cursor"), fields: { outcome: "invalid_cursor" } };
    // A record that can't be read gets its own line, with its id: this
    // endpoint's line stays without one.
    const page = await readItemsPage(who.supabase, who.userId, asOf[0], cursor, deps.log);
    return { response: ok({ items: page.items, nextCursor: page.nextCursor }, who.userId), fields: { outcome: "ok", items: page.items.length } };
  });
}

const linksBody = z.strictObject({
  ids: z
    .array(z.string().refine(isUuid))
    .min(1)
    .max(LINK_BATCH)
    .refine((ids) => new Set(ids).size === ids.length),
});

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

/**
 * `POST /api/export/links`, body `{ ids }`: 1 to 20 item ids, lower-case,
 * no repeats. Answers `{ links: [{ id, link }] }` for those that are the
 * caller's own image items, each `link` the item's image route (USE-130),
 * which the page fetches with its session. Another account's id, an unknown
 * or deleted one and a note's are simply absent, the same for every reason.
 * A POST, because it counts: the images found are added to the caller's
 * weekly export count before any address is given, in the same locked step
 * that checks the cap, and a batch that would pass the cap gets 429 and no
 * addresses.
 */
export function handleLinks(request: Request, deps: ExportDeps): Promise<Response> {
  return handle(request, deps, "export_links", async (who) => {
    const refused = (status: number, code: Code) => ({ response: refuse(status, code), fields: { outcome: code } });
    if (new URL(request.url).search !== "") return refused(400, "unknown_parameter");
    if (!isJson(request)) return refused(415, "unsupported_media_type");
    const body = await readJson(request);
    if (!body.ok) return refused(body.code === "body_too_large" ? 413 : 400, body.code);
    const parsed = linksBody.safeParse(body.value);
    if (!parsed.success) return refused(400, "invalid_request");

    const own = await readOwnImages(who.supabase, who.userId, parsed.data.ids);
    if (own.length === 0) return { response: ok({ links: [] }, who.userId), fields: { outcome: "ok", linked: 0 } };

    const cap = capOf(deps, "export_links");
    // Checked and counted in one locked step, so batches sent at the same
    // moment cannot pass the cap together (threat 120).
    if (!(await recordExportImages(who.supabase, own.length, cap))) {
      const today = utcDay(deps.now());
      const week: DayCount[] = await readExportWeek(who.supabase, who.userId, today);
      // The owner's own counts, so the screen can say from which day the rest fits.
      return { response: refuse(429, "export_limit", { allowance: { cap, today, week }, owner: who.userId }), fields: { outcome: "export_limit" } };
    }
    // Each image is then fetched through the app's own image route with the
    // session (USE-130): no link to storage is made.
    const links = own.map((file) => ({ id: file.id, link: imageRoute(file.id) }));
    return { response: ok({ links }, who.userId), fields: { outcome: "ok", linked: links.length } };
  });
}
