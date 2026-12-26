import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { BudgetStatus } from "@/lib/budget/status";
import { RequestCountError, RequestKindUnknownError, type RequestVerdict } from "@/lib/limits/requests";
import { recordRequests } from "@/lib/limits/requests-testing";

import { MAX_URL_LENGTH, parseCapture } from "@/lib/capture/schema";
import { bytesForDatabase, newWrappedCandidate, openAccountKey, sealText } from "@/lib/crypto";

import { toItem } from "./client";
import { ItemsBackendError, listItems, readRows, type ItemStatusRow } from "./list";
import { askStatus } from "./live";
import type { SeenRow } from "./opened";
import { handleStatus, type StatusDeps } from "./status-handler";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = Date.parse("2026-12-25T18:30:00.000Z");
const SENTINEL = "secret-note-text-7d41";

/** The database's rows: whose each is, and what the read gives for it. */
type Stored = ItemStatusRow & { owner: string };

const READY_ROW: SeenRow = { status: "ready", title: "A made-up page title", titleFrom: "title", site: "example.com", notAnalyzed: false, unreadable: false, heading: "A made-up page title" };
const FAILED_ROW: SeenRow = { status: "failed", title: "example.com/made-up", titleFrom: "link", site: "example.com", notAnalyzed: false, unreadable: false, heading: "example.com" };
const STORED: Stored[] = [
  { id: id(1), owner: A, status: "pending", savedAt: "2026-12-25T18:29:50.000000Z" },
  { id: id(2), owner: A, status: "ready", savedAt: "2026-12-25T18:20:00.000000Z", row: READY_ROW },
  { id: id(3), owner: A, status: "failed", savedAt: "2026-12-25T18:10:00.000000Z", row: FAILED_ROW },
  { id: id(11), owner: B, status: "pending", savedAt: "2026-12-25T18:29:00.000000Z" },
  { id: id(12), owner: B, status: "ready", savedAt: "2026-12-25T18:00:00.000000Z", row: { ...READY_ROW, title: "B's made-up title" } },
  { id: id(13), owner: B, status: "failed", savedAt: "2026-12-25T17:00:00.000000Z", row: FAILED_ROW },
];

const PAUSED: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2026-12-26T00:00:00.000Z" };

type Options = { signedIn?: boolean; verdict?: RequestVerdict | Error; rows?: Error; budget?: BudgetStatus | null; ended?: boolean };

/** A stand-in for the endpoint's world: the session's user is A, and the read answers as row-level security would, with A's rows only. */
function fakeDeps(options: Options = {}) {
  const events: string[] = [];
  const lines: string[] = [];
  const counted = recordRequests(options.verdict instanceof Error ? undefined : options.verdict, events);
  const supabase = {} as SupabaseClient;
  const deps: StatusDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: A, supabase }),
    takeRequest: async (client, kind) => {
      if (options.verdict instanceof Error) {
        events.push("take_request");
        throw options.verdict;
      }
      return counted.take(client, kind);
    },
    rows: async (client, userId, ids) => {
      events.push(`rows:${ids.length}`);
      expect(client).toBe(supabase);
      if (options.rows) throw options.rows;
      return STORED.filter((row) => row.owner === userId && ids.includes(row.id)).map((row): ItemStatusRow => {
        const { id, status, savedAt } = row;
        return row.row ? { id, status, savedAt, row: row.row } : { id, status, savedAt };
      });
    },
    budget: async () => (events.push("budget"), options.budget === undefined ? PAUSED : options.budget),
    log: (line) => lines.push(line),
    now: () => NOW,
    ...(options.ended === undefined ? {} : { sessionEnded: async () => options.ended! }),
  };
  return { deps, events, lines, kinds: counted.kinds };
}

const ask = (ids: string[] | string, headers: Record<string, string> = {}) =>
  new Request(`https://tuckaway.example/api/items/status${typeof ids === "string" ? ids : `?${ids.map((value) => `id=${value}`).join("&")}`}`, { headers });

describe("GET /api/items/status (USE-336): the gate, in the list's order", () => {
  it("answers 401 with no session, and counts and reads nothing", async () => {
    const { deps, events } = fakeDeps({ signedIn: false });
    const response = await handleStatus(ask([id(1)]), deps);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(events).toEqual([]);
  });

  it("answers 403 to a cross-site request before counting it", async () => {
    const { deps, events } = fakeDeps();
    const response = await handleStatus(ask([id(1)], { "sec-fetch-site": "cross-site" }), deps);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("forbidden_origin");
    expect(events).toEqual([]);
  });

  it("answers 409 account_changed to a page drawn for another account, before counting it", async () => {
    const { deps, events } = fakeDeps();
    const response = await handleStatus(ask([id(1)], { "x-tuckaway-account": B, "sec-fetch-site": "same-origin" }), deps);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("account_changed");
    expect(events).toEqual([]);
  });

  it("counts the ask as its own kind, status, before anything is read", async () => {
    const { deps, events, kinds } = fakeDeps();
    const response = await handleStatus(ask([id(1)], { "x-tuckaway-account": A, "sec-fetch-site": "same-origin" }), deps);
    expect(response.status).toBe(200);
    expect(kinds).toEqual(["status"]);
    expect(events).toEqual(["take_request", "rows:1", "budget"]);
  });

  it("over the limit, answers 429 slow_down with Retry-After, and reads nothing", async () => {
    const { deps, events, lines } = fakeDeps({ verdict: { outcome: "slow_down", retryAfter: 9 } });
    const response = await handleStatus(ask([id(1)]), deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("9");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).error).toBe("slow_down");
    expect(events).toEqual(["take_request"]);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "items", event: "status", outcome: "slow_down", ms: 0 }]);
  });

  it("answers 401 when the database refused the session at the count", async () => {
    const { deps, events } = fakeDeps({ verdict: { outcome: "signed_out" } });
    expect((await handleStatus(ask([id(1)]), deps)).status).toBe(401);
    expect(events).toEqual(["take_request"]);
  });

  it("answers a fixed 503 not_ready when the database doesn't know the kind yet, and reads nothing", async () => {
    const { deps, events, lines } = fakeDeps({ verdict: new RequestKindUnknownError() });
    const response = await handleStatus(ask([id(1)]), deps);
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "not_ready", message: "This isn't available yet. Load the page again later." });
    expect(events).toEqual(["take_request"]);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["not_ready"]);
  });

  it("answers 500 when the count fails any other way, and reads nothing", async () => {
    const { deps, events } = fakeDeps({ verdict: new RequestCountError() });
    const response = await handleStatus(ask([id(1)]), deps);
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("server_error");
    expect(events).toEqual(["take_request"]);
  });

  const upper = id(1).replace("0000-4000-8000", "0000-4000-800A").toUpperCase();
  it.each([
    ["no id", "", "invalid_ids"],
    ["no parameter at all", "?", "invalid_ids"],
    ["26 ids", `?${Array.from({ length: 26 }, (_, n) => `id=${id(n + 1)}`).join("&")}`, "invalid_ids"],
    ["an id twice", `?id=${id(1)}&id=${id(1)}`, "invalid_ids"],
    ["an upper-case id", `?id=${upper}`, "invalid_ids"],
    ["an id that is not a UUID", "?id=not-an-id", "invalid_ids"],
    ["an empty id", "?id=", "invalid_ids"],
    ["an id with a filter in it", `?id=${id(1)},user_id.neq.${A}`, "invalid_ids"],
    ["an unknown parameter", `?id=${id(1)}&user=${B}`, "unknown_parameter"],
    ["a parameter that names a user", `?user_id=${B}`, "unknown_parameter"],
  ])("answers 400 to %s, after counting it, and reads nothing", async (_what, query, code) => {
    const { deps, events } = fakeDeps();
    const response = await handleStatus(ask(query), deps);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).error).toBe(code);
    expect(events).toEqual(["take_request"]);
  });

  it("takes 25 ids", async () => {
    const { deps, events } = fakeDeps();
    const response = await handleStatus(ask(Array.from({ length: 25 }, (_, n) => id(n + 1))), deps);
    expect(response.status).toBe(200);
    expect(events).toContain("rows:25");
  });

  it("answers 500 when the read fails, and logs nothing from the error", async () => {
    const { deps, lines } = fakeDeps({ rows: new Error(`relation ${SENTINEL} failed`) });
    const response = await handleStatus(ask([id(1)]), deps);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain(SENTINEL);
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });

  it("answers as signed out when the read failed because the session ended", async () => {
    const { deps } = fakeDeps({ rows: new ItemsBackendError(), ended: true });
    expect((await handleStatus(ask([id(1)]), deps)).status).toBe(401);
  });
});

describe("GET /api/items/status (USE-336): the reply", () => {
  it("holds each asked row's id, state and save time, a finished row's row, the server's time and the caller's own id, and the ceiling while a row waits: nothing else, never cached", async () => {
    const { deps } = fakeDeps();
    const response = await handleStatus(ask([id(1), id(2), id(3)]), deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body).toEqual({
      items: [
        { id: id(1), status: "pending", savedAt: "2026-12-25T18:29:50.000000Z" },
        { id: id(2), status: "ready", savedAt: "2026-12-25T18:20:00.000000Z", row: READY_ROW },
        { id: id(3), status: "failed", savedAt: "2026-12-25T18:10:00.000000Z", row: FAILED_ROW },
      ],
      now: "2026-12-25T18:30:00.000Z",
      budget: PAUSED,
      owner: A,
    });
    // Both shapes, exactly (po111): a waiting entry, and a finished one with a row of SeenRow's keys.
    expect(Object.keys(body.items[0]).sort()).toEqual(["id", "savedAt", "status"]);
    for (const finished of body.items.slice(1)) {
      expect(Object.keys(finished).sort()).toEqual(["id", "row", "savedAt", "status"]);
      expect(Object.keys(finished.row).sort()).toEqual(["heading", "notAnalyzed", "site", "status", "title", "titleFrom", "unreadable"]);
    }
  });

  it("leaves the ceiling out, unread, when no asked row waits", async () => {
    const { deps, events } = fakeDeps();
    const body = await (await handleStatus(ask([id(2), id(3)]), deps)).json();
    expect(Object.keys(body).sort()).toEqual(["items", "now", "owner"]);
    expect(events).not.toContain("budget");
  });

  it("sends a ceiling that could not be read as null", async () => {
    const { deps } = fakeDeps({ budget: null });
    expect((await (await handleStatus(ask([id(1)]), deps)).json()).budget).toBeNull();
  });

  it("answers another account's ids, pending, ready or failed, exactly as made-up ids: left out", async () => {
    const theirs = await (await handleStatus(ask([id(11), id(12), id(13)]), fakeDeps().deps)).text();
    const madeUp = await (await handleStatus(ask([id(91), id(92), id(93)]), fakeDeps().deps)).text();
    expect(theirs).toBe(madeUp);
    expect(JSON.parse(theirs).items).toEqual([]);
    // Mixed with the caller's own, only theirs come back.
    const mixed = await (await handleStatus(ask([id(11), id(2), id(12)]), fakeDeps().deps)).json();
    expect(mixed.items.map((item: { id: string }) => item.id)).toEqual([id(2)]);
  });
});

describe("GET /api/items/status (USE-336): the log", () => {
  it("writes one line for an answered ask: how many were asked about and how many still wait, never an id", async () => {
    const { deps, lines } = fakeDeps();
    await handleStatus(ask([id(1), id(2), id(11)]), deps);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "items", event: "status", outcome: "ok", asked: 3, waiting: 1, ms: 0 }]);
    for (const n of [1, 2, 11]) expect(lines.join("\n")).not.toContain(id(n));
    expect(lines.join("\n")).not.toContain(A);
  });

  it.each([
    ["an unknown parameter", `?id=${id(1)}&title=${SENTINEL}`],
    ["a bad id", `?id=${SENTINEL}`],
  ])("writes only its fixed outcome for %s", async (_what, query) => {
    const { deps, lines } = fakeDeps();
    await handleStatus(ask(query), deps);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(SENTINEL);
    expect(lines[0]).not.toContain(id(1));
    expect(Object.keys(JSON.parse(lines[0])).sort()).toEqual(["event", "ms", "outcome", "source"]);
  });
});

// --- The read (`readRows`) -------------------------------------------------

/** The account's key, made up, as the database would hand it to the session. */
const stored = newWrappedCandidate(A);
const KEY_ROW = { kek_id: stored.kekId, wrapped: bytesForDatabase(stored.wrapped) };
const key = openAccountKey(A, stored);
const seal = (field: Parameters<typeof sealText>[1], item: string, value: string) => sealText(key, field, item, value);

/**
 * A stand-in for the user's database client: `items` answers with `rows`,
 * whatever the query, and `account_keys` with the key. It records each query
 * and each key read.
 */
function client(rows: unknown, options: { error?: unknown } = {}) {
  const seen = { tables: [] as string[], select: [] as string[], filters: [] as string[], timed: 0, keyReads: 0 };
  const items = {
    select: (columns: string) => (seen.select.push(columns), items),
    eq: (column: string, value: string) => (seen.filters.push(`${column}=${value}`), items),
    in: (column: string, values: string[]) => (seen.filters.push(`${column} in ${values.join(",")}`), items),
    or: () => items,
    order: () => items,
    limit: () => items,
    abortSignal: async () => ((seen.timed += 1), { data: rows, error: options.error ?? null }),
  };
  const keys = { select: () => keys, eq: () => keys, abortSignal: () => keys, maybeSingle: async () => ((seen.keyReads += 1), { data: KEY_ROW, error: null }) };
  const supabase = { from: (table: string) => (seen.tables.push(table), table === "items" ? items : keys) } as unknown as SupabaseClient;
  return { supabase, seen };
}

/** A database row of `items`, with its titles, for `n`. */
function storedRow(n: number, change: Record<string, unknown> = {}, content: Record<string, unknown> | null = null) {
  return { id: id(n), kind: "link", status: "ready", source_url_sealed: null, user_note_sealed: null, skip_ai: false, created_at: "2026-12-25T18:00:00+00:00", file_path: null, small_file_path: null, item_content: content, ...change };
}

describe("readRows (USE-336)", () => {
  it("reads the asked rows with the list's own columns, by the session's user, with a time limit", async () => {
    const { supabase, seen } = client([storedRow(1, { status: "pending" })]);
    expect(await readRows(supabase, A, [id(1), id(2)])).toEqual([{ id: id(1), status: "pending", savedAt: "2026-12-25T18:00:00.000000Z" }]);
    expect(seen.tables).toEqual(["items"]);
    expect(seen.filters).toEqual([`user_id=${A}`, `id in ${id(1)},${id(2)}`]);
    expect(seen.timed).toBe(1);
    // The list's select, word for word.
    const list = client([]);
    await listItems(list.supabase, A, null);
    expect(seen.select).toEqual(list.seen.select);
  });

  it("never opens a waiting row's sealed columns, nor reads the key for it", async () => {
    const lines: string[] = [];
    const sealed = storedRow(1, { status: "pending", source_url_sealed: seal("items.source_url", id(1), `https://example.com/${SENTINEL}`) }, { title_sealed: "not even sealed", owner_title_sealed: null });
    const { supabase, seen } = client([sealed]);
    const rows = await readRows(supabase, A, [id(1)], (line) => lines.push(line));
    expect(rows).toEqual([{ id: id(1), status: "pending", savedAt: "2026-12-25T18:00:00.000000Z" }]);
    expect(seen.keyReads).toBe(0);
    expect(lines).toEqual([]);
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
  });

  // Each finished row against the row the list draws for the same database row.
  const n = 7;
  it.each([
    ["titled", storedRow(n, { source_url_sealed: seal("items.source_url", id(n), "https://example.com/made-up") }, { title_sealed: seal("item_content.title", id(n), "A made-up page title"), owner_title_sealed: null }), "title"],
    ["titled by its owner", storedRow(n, {}, { title_sealed: seal("item_content.title", id(n), "The AI's title"), owner_title_sealed: seal("item_content.owner_title", id(n), "The owner's title") }), "title"],
    ["untitled", storedRow(n, { source_url_sealed: seal("items.source_url", id(n), "https://example.com/made-up/path") }), "link"],
    ["a note", storedRow(n, { kind: "note", user_note_sealed: seal("items.user_note", id(n), `A made-up note ${"that runs on ".repeat(40)}${SENTINEL}`) }), "note"],
    ["an image", storedRow(n, { kind: "image", file_path: `${A}/${id(n)}.webp`, small_file_path: `${A}/${id(n)}-small.webp` }), "kind"],
    ["not analyzed", storedRow(n, { skip_ai: true, source_url_sealed: seal("items.source_url", id(n), "https://example.com/made-up") }), "link"],
    ["failed", storedRow(n, { status: "failed", source_url_sealed: seal("items.source_url", id(n), "https://example.com/made-up") }), "link"],
    // USE-209: a link its page couldn't be read for shows the title its sharing app sent, as a title; once read, it doesn't.
    ["failed, titled by its sharing app", storedRow(n, { status: "failed", read_failure: "gone", source_url_sealed: seal("items.source_url", id(n), "https://example.com/made-up"), shared_title_sealed: seal("items.shared_title", id(n), "A made-up shared title") }), "title"],
    ["read, with a title its sharing app sent", storedRow(n, { source_url_sealed: seal("items.source_url", id(n), "https://example.com/made-up"), shared_title_sealed: seal("items.shared_title", id(n), "A made-up shared title") }), "link"],
    ["can't be shown", storedRow(n, { source_url_sealed: seal("items.source_url", id(8), "https://example.com/another-item") }), "kind"],
  ])("gives a finished %s row exactly as the list draws it, and only what a row shows", async (_what, row, titleFrom) => {
    const lines: string[] = [];
    const [answer] = await readRows(client([row]).supabase, A, [id(n)], (line) => lines.push(line));
    const [drawn] = (await listItems(client([row]).supabase, A, null, 30, () => {})).items;
    expect(answer).toEqual({
      id: id(n),
      status: row.status,
      savedAt: "2026-12-25T18:00:00.000000Z",
      row: { status: drawn.status, title: drawn.title, titleFrom, site: drawn.site, notAnalyzed: drawn.notAnalyzed, unreadable: drawn.unreadable, heading: drawn.heading },
    });
    // No address, picture link or note beyond what the row's title shows: a note's title is its first 300 characters.
    const text = JSON.stringify(answer);
    expect(text).not.toContain("https://");
    expect(text).not.toContain("/api/items");
    expect(text).not.toContain(".webp");
    expect(text).not.toContain(SENTINEL);
    // A row that can't be opened writes the list's own content line, once.
    expect(lines).toHaveLength(drawn.unreadable ? 1 : 0);
  });

  it("gives a link its page couldn't be read for the title its sharing app sent, and one that was read its address (USE-209)", async () => {
    const shared = { source_url_sealed: seal("items.source_url", id(n), "https://example.com/made-up"), shared_title_sealed: seal("items.shared_title", id(n), "A made-up shared title") };
    const [failed] = await readRows(client([storedRow(n, { status: "failed", read_failure: "gone", ...shared })]).supabase, A, [id(n)]);
    expect(failed.row).toMatchObject({ status: "failed", title: "A made-up shared title", titleFrom: "title", heading: "A made-up shared title" });
    const [read] = await readRows(client([storedRow(n, shared)]).supabase, A, [id(n)]);
    expect(read.row).toMatchObject({ status: "ready", title: "example.com/made-up", titleFrom: "link", heading: "example.com" });
  });

  it.each([
    ["an error, carrying nothing from it", { data: null, error: { message: SENTINEL } }],
    ["a row that wasn't asked for", { data: [storedRow(5)], error: null }],
    ["a row twice", { data: [storedRow(1), storedRow(1)], error: null }],
    ["a state it doesn't know", { data: [storedRow(1, { status: "uploading" })], error: null }],
    ["a time that isn't one", { data: [storedRow(1, { created_at: "yesterday" })], error: null }],
    ["no list", { data: null, error: null }],
  ])("fails on %s", async (_what, answer) => {
    const failure = await readRows(client(answer.data, { error: answer.error }).supabase, A, [id(1)]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ItemsBackendError);
    expect(String((failure as Error).message)).not.toContain(SENTINEL);
  });

  it.each([
    ["no ids", []],
    ["26 ids", Array.from({ length: 26 }, (_, n) => id(n + 1))],
    ["an id that isn't one", ["x"]],
  ])("asks nothing for %s", async (_what, ids) => {
    const { supabase, seen } = client([]);
    await expect(readRows(supabase, A, ids)).rejects.toBeInstanceOf(ItemsBackendError);
    expect(seen.tables).toEqual([]);
  });
});

// --- The largest rows, from the database to what the page draws ------------

/** The longest link capture keeps: an http address whose host fills its 2,048 characters, in 63-letter labels. */
const LONGEST_HOST = [...Array.from({ length: 31 }, (_, n) => String.fromCharCode(97 + (n % 26)).repeat(63)), "z".repeat(56)].join(".");
const longestLink = (() => {
  const parsed = parseCapture({ kind: "link", url: `http://${LONGEST_HOST}` });
  if (!parsed.ok || parsed.value.kind !== "link") throw new Error("capture refused the longest link");
  return parsed.value.url;
})();
/** Letters outside the Basic Multilingual Plane, two UTF-16 units each: the most units a title's code points can take. */
const wide = (count: number) => String.fromCodePoint(0x1d400).repeat(count);
const codePoints = (text: string | null) => (text === null ? null : Array.from(text).length);

describe("the largest finished rows, from the database to what the page draws (USE-336)", () => {
  it("starts from the longest link capture keeps", () => {
    expect(longestLink).toBe(`http://${LONGEST_HOST}/`);
    expect(longestLink).toHaveLength(MAX_URL_LENGTH);
    expect(parseCapture({ kind: "link", url: `http://a${LONGEST_HOST}` })).toEqual({ ok: false, code: "url_too_long" });
  });

  const n = 9;
  const address = () => seal("items.source_url", id(n), longestLink);
  // What each row shows at its largest: [site, title's code points, heading's code points].
  it.each([
    ["an untitled link with the longest host", storedRow(n, { source_url_sealed: address() }), [2040, 301, null]],
    ["that link, titled at the title's cap", storedRow(n, { source_url_sealed: address() }, { title_sealed: seal("item_content.title", id(n), wide(300)), owner_title_sealed: null }), [2040, 300, 300]],
    ["that link, titled far past the cap", storedRow(n, { source_url_sealed: address() }, { title_sealed: seal("item_content.title", id(n), wide(5000)), owner_title_sealed: null }), [2040, 301, null]],
    ["that link, titled by its owner at the cap", storedRow(n, { source_url_sealed: address() }, { title_sealed: seal("item_content.title", id(n), wide(5000)), owner_title_sealed: seal("item_content.owner_title", id(n), wide(300)) }), [2040, 300, 300]],
    ["that link, not analyzed", storedRow(n, { skip_ai: true, source_url_sealed: address() }, { title_sealed: seal("item_content.title", id(n), wide(5000)), owner_title_sealed: null }), [2040, 301, null]],
    ["that link, failed", storedRow(n, { status: "failed", source_url_sealed: address() }), [2040, 301, null]],
    ["a note at its longest", storedRow(n, { kind: "note", user_note_sealed: seal("items.user_note", id(n), wide(10_000)) }), [null, 301, 4]],
  ] as const)("%s turns, drawn as a load of home draws it", async (_what, row, [site, title, heading]) => {
    const [answer] = await readRows(client([row]).supabase, A, [id(n)]);
    const [listed] = (await listItems(client([row]).supabase, A, null, 30, () => {})).items;
    // Each as the page reads it: the answer through its own check, the list's row through the list's.
    const read = await askStatus(async () => Response.json({ items: [answer], now: new Date(NOW).toISOString(), owner: A }), [id(n)], A);
    const drawn = toItem(JSON.parse(JSON.stringify(listed)));
    expect(read).not.toBe("failed");
    expect(drawn).not.toBeNull();
    if (read === "failed" || typeof read === "string" || !("items" in read) || !drawn) return;
    const [seen] = read.items;
    expect(seen).toMatchObject({ id: id(n), status: row.status });
    if (!("row" in seen)) throw new Error("the answer has no row");
    const shown = seen.row;
    // Where the title came from isn't drawn: the list's row doesn't carry it.
    expect(shown).toEqual({ status: drawn.status, title: drawn.title, titleFrom: shown.titleFrom, site: drawn.site, notAnalyzed: drawn.notAnalyzed, unreadable: drawn.unreadable, heading: drawn.heading });
    // At their largest: the whole host, and the title and heading at their caps.
    expect([shown.site?.length ?? null, codePoints(shown.title), codePoints(shown.heading)]).toEqual([site, title, heading]);
  });
});
