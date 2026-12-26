import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { RequestCountError } from "@/lib/limits/requests";
import { allowEveryRequest, recordRequests } from "@/lib/limits/requests-testing";

import { fetchAgain, fetchFirst, fetchMore } from "./client";
import { keysTable, sealRow } from "./detail-testing";
import { handleList, type ItemsDeps } from "./handlers";
import { startList } from "./list-state";
import type { ListItem } from "./summary";

const USER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
// Imported images still waiting to be read are folded into home's import row (USE-24).
const FOLDED = "import_id.is.null,status.neq.pending";

type Recorded = { filters: string[]; limit?: number; asked: number };

/** A stand-in for the user's database client that records the query and answers with `rows`. */
function fakeDeps(rows: unknown[] | Error, signedIn = true, errorCode?: string): { deps: ItemsDeps; seen: Recorded; lines: string[] } {
  const seen: Recorded = { filters: [], asked: 0 };
  const lines: string[] = [];
  const query = {
    select: () => query,
    eq: (column: string, value: string) => (seen.filters.push(`${column}=${value}`), query),
    order: () => query,
    limit: (count: number) => ((seen.limit = count), query),
    or: (filter: string) => (seen.filters.push(filter), query),
    abortSignal: async () => {
      seen.asked += 1;
      return rows instanceof Error ? { data: null, error: { message: "relation secret_note_text failed", code: errorCode } } : { data: rows, error: null };
    },
  };
  const supabase = { from: (table: string) => (table === "account_keys" ? keysTable() : query) } as unknown as SupabaseClient;
  const deps: ItemsDeps = {
    authenticate: async () => (signedIn ? { userId: USER, supabase } : null),
    takeRequest: allowEveryRequest,
    log: (line) => lines.push(line),
    budget: async () => null,
    dataBudget: async () => null,
    importBacklog: async () => null,
  };
  return { deps, seen, lines };
}

// A note as the database stores it: sealed with the account's key (USE-143).
const row = (n: number) =>
  sealRow({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    kind: "note",
    status: "ready",
    source_url: null,
    user_note: `note ${n}`,
    skip_ai: true,
    created_at: `2026-12-05T09:00:${String(59 - n).padStart(2, "0")}.000000+00:00`,
    file_path: null,
    small_file_path: null,
    item_content: null,
  });

const get = (query = "", headers: Record<string, string> = {}) => new Request(`https://tuckaway.example/api/items${query}`, { headers });

describe("GET /api/items", () => {
  it("answers 401 with no session and asks the database nothing", async () => {
    const { deps, seen } = fakeDeps([row(1)], false);
    const response = await handleList(get(), deps);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(seen.asked).toBe(0);
  });

  it("returns a page for the session's user, never cached", async () => {
    const { deps, seen } = fakeDeps([row(1), row(2)]);
    const response = await handleList(get(), deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body.items.map((item: { title: string }) => item.title)).toEqual(["note 1", "note 2"]);
    expect(body.nextCursor).toBeNull();
    expect(seen.filters).toEqual([`user_id=${USER}`, FOLDED]);
  });

  // USE-115: the list asks for small copies only, so looking at it does not
  // use up the free egress. No small copy, no address: the row's placeholder.
  it("gives an image row its small copy's address when it has one, and none otherwise: never the original's", async () => {
    const picture = (n: number, small: (id: string) => string | null) => {
      const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      return { ...row(n), id, kind: "image", user_note_sealed: null, file_path: `${USER}/${id}.webp`, small_file_path: small(id) };
    };
    const rows = [
      picture(1, (id) => `${USER}/${id}.small.webp`),
      picture(2, (id) => `${USER}/${id}.small.jpg`),
      picture(3, () => null),
      // Not the name the app gives this item's copy: never asked for.
      picture(4, () => `${USER}/00000000-0000-4000-8000-000000000001.small.webp`),
      picture(5, (id) => `22222222-2222-4222-8222-222222222222/${id}.small.webp`),
    ];
    const body = await (await handleList(get(), fakeDeps(rows).deps)).json();
    expect(body.items.map((item: { thumbUrl: string | null }) => item.thumbUrl)).toEqual([
      "/api/items/00000000-0000-4000-8000-000000000001/image?size=small",
      "/api/items/00000000-0000-4000-8000-000000000002/image?size=small",
      null,
      null,
      null,
    ]);
    expect(JSON.stringify(body)).not.toMatch(/file_path|\.small\.|\.webp/);
  });

  it("sends the caller's AI ceiling status with a later page only while a row on it waits to be read (USE-38)", async () => {
    const more = `?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${ID}`)}`;
    const paused = { spentUsd: 0.31, ceilingUsd: 0.3, paused: "user" as const, resumesAt: "2026-12-07T00:00:00.000Z" };
    let reads = 0;
    const ready = fakeDeps([row(1)]);
    ready.deps.budget = async () => (reads++, paused);
    expect((await (await handleList(get(more), ready.deps)).json()).budget).toBeNull();
    expect(reads).toBe(0);

    const waiting = fakeDeps([{ ...row(1), status: "pending", skip_ai: false }]);
    waiting.deps.budget = async () => (reads++, paused);
    expect((await (await handleList(get(more), waiting.deps)).json()).budget).toEqual(paused);
    expect(reads).toBe(1);
  });

  // Home shown again asks for its first page (USE-154), and gets what home loads with.
  it("sends the first page with the imported images that wait and the AI ceiling, whatever waits", async () => {
    const backlog = { waiting: 3, total: 10, latest: "2026-12-05T09:00:00+00:00" };
    const status = { spentUsd: 0.1, ceilingUsd: 0.3, paused: null, resumesAt: null };
    const asked: { of: string; supabase: unknown; pace?: unknown }[] = [];
    const { deps } = fakeDeps([row(1)]);
    deps.importBacklog = async (supabase) => (asked.push({ of: "backlog", supabase }), backlog);
    deps.budget = async (supabase, pace) => (asked.push({ of: "budget", supabase, pace: { userId: pace?.userId, when: await pace?.when } }), status);
    const who = await deps.authenticate();
    expect(await (await handleList(get(), deps)).json()).toMatchObject({ items: [{ title: "note 1" }], nextCursor: null, importBacklog: backlog, budget: status, owner: USER });
    // Both with the caller's own client; the import pace for the caller, because images wait.
    expect(asked).toEqual([
      { of: "backlog", supabase: who?.supabase },
      { of: "budget", supabase: who?.supabase, pace: { userId: USER, when: true } },
    ]);

    deps.importBacklog = async () => null;
    expect((await (await handleList(get(), deps)).json()).importBacklog).toBeNull();
    expect(asked.at(-1)).toMatchObject({ pace: { when: false } });
  });

  // USE-166: every reply says whether the rows' pictures will load.
  it("sends the caller's image allowance with the first page and with every later one, read with their own client", async () => {
    const allowance = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true };
    const asked: unknown[] = [];
    const { deps } = fakeDeps([row(1)]);
    deps.dataBudget = async (supabase) => (asked.push(supabase), allowance);
    const who = await deps.authenticate();
    expect((await (await handleList(get(), deps)).json()).dataBudget).toEqual(allowance);
    const more = `?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${ID}`)}`;
    expect((await (await handleList(get(more), deps)).json()).dataBudget).toEqual(allowance);
    expect(asked).toEqual([who?.supabase, who?.supabase]);

    // Not read: the rows still come, with nothing about the allowance.
    deps.dataBudget = async () => null;
    const body = await (await handleList(get(), deps)).json();
    expect(body.items).toHaveLength(1);
    expect(body.dataBudget).toBeNull();
  });

  it("leaves the import row out, and logs a fixed line, when it could not be read: that is not none", async () => {
    const { deps, lines } = fakeDeps([row(1)]);
    const when: unknown[] = [];
    deps.importBacklog = async () => undefined;
    deps.budget = async (_supabase, pace) => (when.push(await pace?.when), null);
    const response = await handleList(get(), deps);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items).toHaveLength(1);
    expect("importBacklog" in body).toBe(false);
    // The row may be kept, so its estimate is still read.
    expect(when).toEqual([true]);
    expect(lines).toEqual(['{"source":"items","event":"list","outcome":"import_backlog_unread"}']);
  });

  // Decision 214: Back compares the count with the one home's rows were read
  // under, so the count must never be newer than the rows.
  it("reads the imported images that wait before the rows, and the rest beside them", async () => {
    const { deps } = fakeDeps([row(1)]);
    const order: string[] = [];
    let read = () => {};
    deps.importBacklog = () => (order.push("backlog asked"), new Promise((resolve) => (read = () => (order.push("backlog read"), resolve(null)))));
    deps.budget = async () => (order.push("budget asked"), null);
    deps.dataBudget = async () => (order.push("allowance asked"), null);
    const supabase = (await deps.authenticate())!.supabase as unknown as { from: (table: string) => unknown };
    const from = supabase.from;
    supabase.from = (table) => (order.push(`${table} asked`), from(table));

    const answer = handleList(get(), deps);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["backlog asked", "budget asked", "allowance asked"]);
    read();
    const response = await answer;
    expect(response.status).toBe(200);
    expect(order.slice(3, 5)).toEqual(["backlog read", "items asked"]);
  });

  it("sends no import row with a later page, and does not read it", async () => {
    const { deps } = fakeDeps([row(1)]);
    deps.importBacklog = async () => {
      throw new Error("not for a later page");
    };
    const body = await (await handleList(get(`?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${ID}`)}`), deps)).json();
    expect("importBacklog" in body).toBe(false);
  });

  it("hands out a cursor when there is another page, and never the extra row", async () => {
    const { deps, seen } = fakeDeps(Array.from({ length: 31 }, (_unused, n) => row(n)));
    const body = await (await handleList(get(), deps)).json();
    expect(seen.limit).toBe(31);
    expect(body.items).toHaveLength(30);
    // In the cursor's one form, not as the database printed the time.
    expect(body.nextCursor).toBe(`2026-12-05T09:00:30.000000Z~${row(29).id}`);
    expect((await handleList(get(`?cursor=${encodeURIComponent(body.nextCursor)}`), deps)).status).toBe(200);
  });

  it("starts after the cursor and still reads only the session's user", async () => {
    const { deps, seen } = fakeDeps([]);
    const at = "2026-12-05T09:00:00.000000Z";
    const response = await handleList(get(`?cursor=${encodeURIComponent(`${at}~${ID}`)}`), deps);
    expect(response.status).toBe(200);
    expect(seen.filters).toEqual([`user_id=${USER}`, FOLDED, `created_at.lt."${at}",and(created_at.eq."${at}",id.lt.${ID})`]);
  });

  it.each([
    ["a parameter naming a user", "?user_id=22222222-2222-4222-8222-222222222222"],
    ["a parameter naming an item", `?id=${ID}`],
    ["a filter in the database API's own syntax", "?user_id=neq.x"],
    ["a page size", "?limit=100000"],
    ["a cursor beside a stray parameter", `?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${ID}`)}&select=*`],
  ])("refuses %s before reading anything", async (_what, query) => {
    const { deps, seen } = fakeDeps([row(1)]);
    const response = await handleList(get(query), deps);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("unknown_parameter");
    expect(seen.asked).toBe(0);
  });

  it.each([
    ["a cursor that carries a filter", `?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${ID}),user_id.neq.${USER}`)}`],
    ["a short cursor that carries a filter", `?cursor=${encodeURIComponent("2099-01-01T00:00:00.000000Z~0),id.not.is.null")}`],
    ["a cursor in another way of writing a time", `?cursor=${encodeURIComponent(`2026-12-05T09:00:00+00:00~${ID}`)}`],
    // The database refuses each of these dates; they used to get as far as it and come back as a 500.
    ...["0000-01-01T00:00:00Z", "2026-02-30T00:00:00Z", "2026-04-31T13:00:00Z", "2027-02-29T13:00:00Z", "2026-12-05T13:00:00+23:59", "2026-12-05T13:00:00-16:00"].map(
      (time) => [`a cursor with the impossible time ${time}`, `?cursor=${encodeURIComponent(`${time}~00000000-0000-4000-8000-000000000000`)}`] as [string, string],
    ),
    ...["0000-01-01T00:00:00.000000Z", "2026-02-30T00:00:00.000000Z", "2026-04-31T13:00:00.000000Z", "2027-02-29T13:00:00.000000Z"].map(
      (time) => [`a cursor with the impossible time ${time}`, `?cursor=${encodeURIComponent(`${time}~00000000-0000-4000-8000-000000000000`)}`] as [string, string],
    ),
    ["a cursor that is not one", "?cursor=next"],
    ["an empty cursor", "?cursor="],
    ["two cursors", `?cursor=a&cursor=b`],
  ])("refuses %s before reading anything", async (_what, query) => {
    const { deps, seen } = fakeDeps([row(1)]);
    const response = await handleList(get(query), deps);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("invalid_cursor");
    expect(seen.asked).toBe(0);
  });

  it("refuses a request the browser marks as coming from another site", async () => {
    const { deps, seen } = fakeDeps([row(1)]);
    expect((await handleList(get("", { "sec-fetch-site": "cross-site" }), deps)).status).toBe(403);
    expect(seen.asked).toBe(0);
    expect((await handleList(get("", { "sec-fetch-site": "same-origin" }), deps)).status).toBe(200);
  });

  it("answers a database failure with a fixed reply and logs nothing from it", async () => {
    const { deps, lines } = fakeDeps(new Error("down"));
    const response = await handleList(get(), deps);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("server_error");
    expect(text + lines.join()).not.toContain("secret_note_text");
    expect(lines).toEqual(['{"source":"items","event":"list","outcome":"server_error"}']);
  });

  it.each(["22007", "22008", "22009", "22P02"])("answers 400, not 500, when the database itself refuses the cursor's values (%s)", async (code) => {
    const { deps, lines } = fakeDeps(new Error("refused"), true, code);
    const response = await handleList(get(`?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${ID}`)}`), deps);
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("invalid_cursor");
    expect(text).not.toContain("secret_note_text");
    // One fixed line, since reaching the database means the cursor check has a hole.
    expect(lines).toEqual(['{"source":"items","event":"list","outcome":"cursor_refused_by_database"}']);
  });

  it("still answers 500 for the same database codes when no cursor was sent, and for other codes with one", async () => {
    expect((await handleList(get(), fakeDeps(new Error("refused"), true, "22007").deps)).status).toBe(500);
    const withCursor = get(`?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${ID}`)}`);
    expect((await handleList(withCursor, fakeDeps(new Error("refused"), true, "42501").deps)).status).toBe(500);
    expect((await handleList(withCursor, fakeDeps(new Error("refused")).deps)).status).toBe(500);
  });

  it("answers rows of an unexpected shape with the same fixed reply", async () => {
    const { deps } = fakeDeps([{ ...row(1), kind: "<script>" }]);
    expect((await handleList(get(), deps)).status).toBe(500);
  });
});

describe("GET /api/items: the account a page was drawn for", () => {
  const ACCOUNT = "x-tuckaway-account";
  const OTHER = "22222222-2222-4222-8222-222222222222";

  it("says whose rows a page holds", async () => {
    const { deps } = fakeDeps([row(1)]);
    expect((await (await handleList(get(), deps)).json()).owner).toBe(USER);
  });

  it("answers as before when the header names the signed-in account, or is absent", async () => {
    const { deps, seen } = fakeDeps([row(1)]);
    expect((await handleList(get("", { [ACCOUNT]: USER }), deps)).status).toBe(200);
    expect((await handleList(get(), deps)).status).toBe(200);
    expect(seen.asked).toBe(2);
  });

  it.each([
    ["another account's id", OTHER],
    ["the signed-in id with something after it", `${USER}0`],
    ["an empty value", ""],
    ["something that is not an id", "*"],
  ])("refuses a request that names %s before reading anything", async (_what, named) => {
    const { deps, seen, lines } = fakeDeps([row(1)]);
    const response = await handleList(get("", { [ACCOUNT]: named }), deps);
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: "account_changed", message: "This page was loaded for a different account. Load it again." });
    expect(text).not.toContain("note 1");
    expect(seen.asked).toBe(0);
    expect(lines).toEqual([]);
  });

  it("never reads for the named account: the header is not a way in", async () => {
    const { deps, seen } = fakeDeps([row(1)]);
    await handleList(get("", { [ACCOUNT]: OTHER }), deps);
    await handleList(get("", { [ACCOUNT]: USER }), deps);
    // Every read that did happen was for the session's own user.
    expect(seen.filters).toEqual([`user_id=${USER}`, FOLDED]);
  });

  it("answers a signed-out request 401 whatever the header says", async () => {
    const { deps } = fakeDeps([row(1)], false);
    expect((await handleList(get("", { [ACCOUNT]: USER }), deps)).status).toBe(401);
  });
});

describe("fetchMore", () => {
  const item = { id: ID, kind: "link", status: "ready", title: "t", site: "example.com", notAnalyzed: false, createdAt: "2026-12-05T09:00:00Z", thumbUrl: null, unreadable: false, heading: "t" };
  const reply = (body: unknown, status = 200) => async () => Response.json(body, { status });
  const OTHER = "22222222-2222-4222-8222-222222222222";

  it("brings back the wait when \"Show more\" is turned away for the account's request limits (USE-116)", async () => {
    const slowed = async () => Response.json({ error: "slow_down", message: "m", retryAfter: 25 }, { status: 429, headers: { "retry-after": "25" } });
    expect(await fetchMore(slowed, "c", USER)).toMatchObject({ slowDown: { retryAfter: 25, forTheDay: false } });
  });

  // USE-162: Show more's own line, and the same page asked for again on a press.
  it("is busy when \"Show more\" gets the busy answer, and not when it gets a plain 503", async () => {
    const busy = async () => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } });
    expect(await fetchMore(busy, "c", USER)).toBe("session_busy");
    expect(await fetchMore(reply({ error: "server_error" }, 503), "c", USER)).toBeNull();
  });

  it("asks for the page after the cursor, naming the account the page was drawn for", async () => {
    let asked = "";
    let named: string | null = null;
    const page = await fetchMore(
      async (url, init) => {
        asked = url;
        named = new Headers(init.headers).get("x-tuckaway-account");
        return Response.json({ items: [item], nextCursor: "c2", owner: USER });
      },
      "2026-12-05T09:00:00+00:00~x",
      USER,
    );
    expect(asked).toBe("/api/items?cursor=2026-12-05T09%3A00%3A00%2B00%3A00~x");
    expect(named).toBe(USER);
    expect(page).toEqual({ items: [item], nextCursor: "c2" });
  });

  it("keeps nothing of a row that can't be read, whatever the reply holds (USE-136)", async () => {
    const carried = { ...item, kind: "image", unreadable: true, title: "made-up title", site: "made-up.example", thumbUrl: `/api/items/${ID}/image` };
    const page = await fetchMore(async () => Response.json({ items: [carried], nextCursor: null, owner: USER }), "c", USER);
    expect(page).toEqual({ items: [{ ...carried, title: "", site: null, thumbUrl: null, unreadable: true, heading: "This item can't be shown" }], nextCursor: null });
    // Only `true` is that state.
    const truthy = await fetchMore(async () => Response.json({ items: [{ ...item, unreadable: "yes" }], nextCursor: null, owner: USER }), "c", USER);
    expect(truthy).toEqual({ items: [item], nextCursor: null });
  });

  // Since USE-115 a row's picture is its small copy only, never the original.
  it("keeps a picture's address only when it is the row's own small copy's route (USE-130, USE-115)", async () => {
    const own = `/api/items/${ID}/image?size=small`;
    for (const [thumbUrl, kept] of [
      [own, own],
      [`/api/items/${ID}/image`, null],
      [`/api/items/${USER}/image?size=small`, null],
      [`/api/items/${ID}/image?size=big`, null],
      [`${own}&x=1`, null],
      ["http://127.0.0.1:54321/storage/v1/object/sign/items/u/i.webp?token=t", null],
      ["https://evil.example/pixel.gif", null],
      ["javascript:alert(1)", null],
    ] as const) {
      const page = await fetchMore(reply({ items: [{ ...item, thumbUrl }], nextCursor: null, owner: USER }), "c", USER);
      expect(page && typeof page === "object" && "items" in page ? page.items[0].thumbUrl : "no page").toBe(kept);
    }
  });

  it("says so when the session has ended, apart from every other failure", async () => {
    expect(await fetchMore(reply({ error: "unauthorized", message: "Sign in first." }, 401), "c", USER)).toBe("signed_out");
  });

  it("says so when the server refuses the page for another account", async () => {
    expect(await fetchMore(reply({ error: "account_changed" }, 409), "c", USER)).toBe("account_changed");
    // Another 409 is only a failure.
    expect(await fetchMore(reply({ error: "something_else" }, 409), "c", USER)).toBeNull();
    expect(await fetchMore(async () => new Response("<html>", { status: 409 }), "c", USER)).toBeNull();
  });

  // The second check, should a reply for another account ever arrive as a 200.
  it.each([
    ["another account's", OTHER],
    ["no one's", undefined],
    ["a list of accounts", [USER]],
  ])("hands on no rows from a reply that is %s", async (_what, owner) => {
    const result = await fetchMore(reply({ items: [{ ...item, title: "someone else's item" }], nextCursor: "c2", owner }), "c", USER);
    expect(result).toBe("account_changed");
  });

  // USE-313: the words the item page's first frame shows, or none, which draws the title bar.
  it("takes a row's heading only as words within a title's bound, and as none otherwise", async () => {
    const wide = "\u{1F600}".repeat(300);
    for (const [sent, kept] of [
      ["A heading", "A heading"],
      [wide, wide],
      ["a".repeat(300), "a".repeat(300)],
      ["a".repeat(301), null],
      [`${wide}a`, null],
      ["", null],
      ["   ", null],
      [7, null],
      [{ text: "A heading" }, null],
      [["A heading"], null],
      [null, null],
      [undefined, null],
    ] as const) {
      const page = await fetchMore(reply({ items: [{ ...item, heading: sent }], nextCursor: null, owner: USER }), "c", USER);
      expect(page, JSON.stringify(sent)).toEqual({ items: [{ ...item, heading: kept }], nextCursor: null });
    }
  });

  it("is null for a refusal, a broken reply, an unknown kind or a dropped connection", async () => {
    expect(await fetchMore(reply({ error: "invalid_cursor" }, 400), "c", USER)).toBeNull();
    expect(await fetchMore(reply({ error: "server_error" }, 500), "c", USER)).toBeNull();
    expect(await fetchMore(reply({ items: "none", owner: USER }), "c", USER)).toBeNull();
    expect(await fetchMore(reply({ items: [{ ...item, kind: "script" }], owner: USER }), "c", USER)).toBeNull();
    expect(await fetchMore(reply({ items: [{ ...item, status: "uploading" }], owner: USER }), "c", USER)).toBeNull();
    // USE-172: the statuses that exist only in the browser never come from the server.
    expect(await fetchMore(reply({ items: [{ ...item, status: "saving" }], owner: USER }), "c", USER)).toBeNull();
    expect(await fetchMore(reply({ items: [{ ...item, status: "not_saved" }], owner: USER }), "c", USER)).toBeNull();
    expect(
      await fetchMore(
        async () => {
          throw new TypeError("Failed to fetch");
        },
        "c",
        USER,
      ),
    ).toBeNull();
  });
});

describe("fetchFirst (USE-154)", () => {
  const item = { id: ID, kind: "note", status: "ready", title: "t", site: null, notAnalyzed: false, createdAt: "2026-12-05T09:00:00Z", thumbUrl: null, unreadable: false, heading: "t" };
  const backlog = { waiting: 3, total: 10, latest: "2026-12-05T09:00:00+00:00" };
  const status = { spentUsd: 0.1, ceilingUsd: 0.3, paused: null, resumesAt: null };
  const body = { items: [item], nextCursor: null, owner: USER };

  it("asks for the first page, naming the account the page was drawn for", async () => {
    const asked: [string, string | null][] = [];
    const page = await fetchFirst(async (url, init) => {
      asked.push([url, new Headers(init.headers).get("x-tuckaway-account")]);
      return Response.json({ ...body, importBacklog: backlog, budget: status });
    }, USER);
    expect(asked).toEqual([["/api/items", USER]]);
    expect(page).toEqual({ items: [item], nextCursor: null, importBacklog: backlog, budget: status });
  });

  it("takes the image allowance only when every field is usable (USE-166)", async () => {
    const allowance = { usedBytes: 120_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: false };
    expect(await fetchFirst(async () => Response.json({ ...body, dataBudget: allowance }), USER)).toEqual({ items: [item], nextCursor: null, dataBudget: allowance });
    for (const sent of [null, "reached", { ...allowance, reached: "yes" }, { ...allowance, usedBytes: -1 }, { ...allowance, budgetBytes: 0 }, { ...allowance, resetsAt: "soon" }]) {
      expect(await fetchFirst(async () => Response.json({ ...body, dataBudget: sent }), USER)).toEqual({ items: [item], nextCursor: null });
    }
  });

  it.each([
    ["none wait", null, { importBacklog: null }],
    ["it is missing", undefined, {}],
    ["it is not one", "3", {}],
    ["a count is not one", { ...backlog, waiting: -1 }, {}],
    ["a count is not whole", { ...backlog, total: 1.5 }, {}],
    ["its time is missing", { waiting: 3, total: 10 }, {}],
  ])("takes the waiting imported images field by field: %s", async (_what, sent, kept) => {
    expect(await fetchFirst(async () => Response.json({ ...body, importBacklog: sent }), USER)).toEqual({ items: [item], nextCursor: null, ...kept });
  });

  it("hands on nothing for another account", async () => {
    expect(await fetchFirst(async () => Response.json({ ...body, owner: "22222222-2222-4222-8222-222222222222" }), USER)).toBe("account_changed");
    expect(await fetchFirst(async () => Response.json({ error: "account_changed" }, { status: 409 }), USER)).toBe("account_changed");
  });
});

describe("fetchAgain (USE-154)", () => {
  /** A note saved `n` minutes after nine: the higher the number, the newer. */
  const at = (n: number): ListItem => ({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, kind: "note", status: "ready", title: `t${n}`, site: null, notAnalyzed: false, createdAt: `2026-12-05T09:${String(n).padStart(2, "0")}:00Z`, thumbUrl: null, unreadable: false, heading: `t${n}` });
  const notes = (...ns: number[]) => ns.map(at);
  const backlog = { waiting: 3, total: 10, latest: "2026-12-05T09:00:00+00:00" };
  /** Answers each request with the next of `replies`, and keeps the addresses asked for. */
  function server(...replies: Record<string, unknown>[]) {
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      const { status = 200, ...body } = replies.shift() ?? { status: 500 };
      return Response.json({ owner: USER, ...body }, { status: status as number });
    };
    return { asked, fetcher };
  }
  const held = (importBacklog: typeof backlog | null | undefined, ...ns: number[]) => startList(USER, { items: notes(...ns), nextCursor: null, importBacklog });

  it("reads on once an imported image has been read since the rows held were, and hands on one long page", async () => {
    const fewer = { ...backlog, waiting: 2 };
    const { asked, fetcher } = server(
      { items: notes(9, 8), nextCursor: "after 8", importBacklog: fewer },
      { items: notes(7, 6), nextCursor: "after 6" },
      { items: notes(5, 4), nextCursor: "after 4" },
    );
    expect(await fetchAgain(fetcher, USER, held(backlog, 9, 6, 4))).toEqual({ items: notes(9, 8, 7, 6, 5, 4), nextCursor: "after 4", importBacklog: fewer });
    expect(asked).toEqual(["/api/items", "/api/items?cursor=after%208", "/api/items?cursor=after%206"]);
  });

  // Decision 214, Done when 1: the same images still wait, so none has come in below.
  it("reads the first page only while the same imported images wait, however many rows are held below it", async () => {
    const { asked, fetcher } = server({ items: notes(9, 8), nextCursor: "after 8", importBacklog: { ...backlog } });
    expect(await fetchAgain(fetcher, USER, held(backlog, 9, 6, 4, 2))).toEqual({ items: notes(9, 8), nextCursor: "after 8", importBacklog: backlog });
    expect(asked).toEqual(["/api/items"]);
  });

  it("reads on when the reply says nothing of the imported images that wait", async () => {
    const { asked, fetcher } = server({ items: notes(9, 8), nextCursor: "after 8" }, { items: notes(7, 6, 5, 4), nextCursor: "after 4" });
    expect(await fetchAgain(fetcher, USER, held(backlog, 9, 4))).toEqual({ items: notes(9, 8, 7, 6, 5, 4), nextCursor: "after 4" });
    expect(asked).toHaveLength(2);
  });

  it("stops at the last page", async () => {
    const { asked, fetcher } = server({ items: notes(9, 8), nextCursor: "after 8", importBacklog: null }, { items: notes(7), nextCursor: null });
    expect(await fetchAgain(fetcher, USER, held(backlog, 9, 4))).toEqual({ items: notes(9, 8, 7), nextCursor: null, importBacklog: null });
    expect(asked).toHaveLength(2);
  });

  it("reads the first page only when no imported image waited, or nothing is held below it", async () => {
    for (const list of [held(null, 9, 8, 4), held(backlog, 9, 8), held(backlog)]) {
      const { asked, fetcher } = server({ items: notes(9, 8), nextCursor: "after 8", importBacklog: null });
      expect(await fetchAgain(fetcher, USER, list)).toEqual({ items: notes(9, 8), nextCursor: "after 8", importBacklog: null });
      expect(asked).toEqual(["/api/items"]);
    }
  });

  it("reads on until it meets the rows held, when more than a page was saved meanwhile", async () => {
    const { asked, fetcher } = server(
      { items: notes(9, 8), nextCursor: "after 8", importBacklog: null },
      { items: notes(7, 6), nextCursor: "after 6" },
      { items: notes(5, 4), nextCursor: "after 4" },
    );
    expect(await fetchAgain(fetcher, USER, held(null, 5, 4, 3))).toEqual({ items: notes(9, 8, 7, 6, 5, 4), nextCursor: "after 4", importBacklog: null });
    expect(asked).toHaveLength(3);
  });

  it("never reads more than five pages", async () => {
    const { asked, fetcher } = server(...[20, 18, 16, 14, 12, 10].map((n) => ({ items: notes(n, n - 1), nextCursor: `after ${n - 1}` })));
    const read = await fetchAgain(fetcher, USER, held(backlog, 20, 1));
    expect(read).toMatchObject({ items: notes(20, 19, 18, 17, 16, 15, 14, 13, 12, 11), nextCursor: "after 11" });
    expect(asked).toHaveLength(5);
  });

  it.each([
    ["the session ended", { status: 401 }, "signed_out"],
    ["the session is another account's", { status: 409, error: "account_changed" }, "account_changed"],
    ["the server failed", { status: 500 }, null],
  ])("hands on no page, not even the first, when %s on a later one", async (_what, reply, result) => {
    const { asked, fetcher } = server({ items: notes(9, 8), nextCursor: "after 8", importBacklog: null }, reply);
    expect(await fetchAgain(fetcher, USER, held(backlog, 9, 4))).toBe(result);
    expect(asked).toHaveLength(2);
  });
});

describe("GET /api/items: the account's request limits (USE-116)", () => {
  it("counts \"Show more\" as the item page's data, after the session, origin and account checks", async () => {
    const { deps, seen } = fakeDeps([]);
    const requests = recordRequests();
    deps.takeRequest = requests.take;
    expect((await handleList(get("?cursor=x", { "sec-fetch-site": "cross-site" }), deps)).status).toBe(403);
    expect((await handleList(get("", { "x-tuckaway-account": "22222222-2222-4222-8222-222222222222" }), deps)).status).toBe(409);
    expect(requests.kinds).toEqual([]);
    expect((await handleList(get(), deps)).status).toBe(200);
    expect(requests.kinds).toEqual(["item"]);
    expect(seen.asked).toBe(1);
  });

  it("answers 429 slow_down with Retry-After over a limit, and reads nothing", async () => {
    const { deps, seen, lines } = fakeDeps([]);
    deps.takeRequest = recordRequests({ outcome: "slow_down", retryAfter: 33 }).take;
    const response = await handleList(get(), deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("33");
    expect((await response.json()).error).toBe("slow_down");
    expect(seen.asked).toBe(0);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["slow_down"]);
  });

  it("answers signed out, and reads nothing, when the database refused the session before counting", async () => {
    const { deps, seen } = fakeDeps([]);
    deps.takeRequest = recordRequests({ outcome: "signed_out" }).take;
    expect((await handleList(get(), deps)).status).toBe(401);
    expect(seen.asked).toBe(0);
  });

  it("fails, reading nothing, when the count cannot be taken", async () => {
    const { deps, seen } = fakeDeps([]);
    deps.takeRequest = async () => {
      throw new RequestCountError();
    };
    expect((await handleList(get(), deps)).status).toBe(500);
    expect(seen.asked).toBe(0);
  });
});
