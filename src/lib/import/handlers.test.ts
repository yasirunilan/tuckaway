import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";

import type { BudgetSettings } from "@/lib/ai/budget";

import { handleCheckImport, handleCreateImport, MAX_BODY_BYTES, type ImportDeps } from "./handlers";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
const HOST = "tuckaway.example";
const ORIGIN = `https://${HOST}`;
const SENTINEL = "SENTINEL-c0ffee";

type Stored = { owner: string; skipAi: boolean };

/** $1 a million tokens of every kind, and $0.30 a user. */
const CEILINGS: BudgetSettings = { userCeilingUsd: 0.3, prices: { describeInput: 1, describeOutput: 1, embed: 1 }, appCeilingUsd: 1000, typicalImageTokens: { input: 6000, output: 2000, embed: 1000 } };
const usageRow = (change: Record<string, unknown> = {}) => ({ input_tokens: 0, output_tokens: 0, embedding_tokens: 0, credit_out: false, app_paused: false, app_held_imports: false, app_quota: false, ...change });
type CheckRow = { pending: number; ready: number; failed: number; run: boolean };

/**
 * A stand-in for the caller's own database client: the imports table as
 * row-level security shows it to `userId`, and `check_import`.
 */
function fakeDatabase() {
  const imports = new Map<string, Stored>();
  const checks: string[] = [];
  let checkAnswer: (id: string, userId: string) => CheckRow[] = (id, userId) => (imports.get(id)?.owner === userId ? [{ pending: 3, ready: 1, failed: 0, run: true }] : []);
  let failing = false;
  let full = false;
  let overPace = false;
  let batchReadFailing = false;
  let settingOn = false;
  const budgetCalls: unknown[] = [];
  let budgetAnswer: () => { data: unknown; error: unknown } = () => ({ data: [usageRow({ input_tokens: 12_300 })], error: null });
  // USE-56: the caller's waiting imported images, and the pace's two reads.
  const backlogCalls: unknown[] = [];
  let backlogAnswer: () => { data: unknown; error: unknown } = () => ({ data: [{ waiting: 292, total: 400, latest: "2026-12-07T10:00:00+00:00" }], error: null });
  const paceReads: { table: string; userId: string; filters: [string, string, unknown][] }[] = [];
  let paceAnswer: { usage: { data: unknown; error: unknown }; described: { count: number | null; error: unknown } } = { usage: { data: [], error: null }, described: { count: 0, error: null } };
  // The usage and item_content reads: `select(...).eq(...).gte(...).abortSignal(...)`.
  const paceRead = (table: string, userId: string) => {
    const filters: [string, string, unknown][] = [];
    paceReads.push({ table, userId, filters });
    const chain = {
      eq: (column: string, value: unknown) => (filters.push(["eq", column, value]), chain),
      gte: (column: string, value: unknown) => (filters.push(["gte", column, value]), chain),
      abortSignal: async () => (table === "usage" ? paceAnswer.usage : { data: null, ...paceAnswer.described }),
    };
    return { select: () => chain };
  };

  const client = (userId: string) =>
    ({
      from(table: string) {
        if (table === "usage" || table === "item_content") return paceRead(table, userId);
        if (table !== "imports") throw new Error(`unexpected table ${table}`);
        return {
          insert(row: { id: string; skip_ai?: boolean }) {
            const result = () => {
              if (failing) return { data: null, error: { code: "XX000", message: SENTINEL } };
              if (overPace) return { data: null, error: { code: "TI007", message: SENTINEL, details: SENTINEL } };
              if (full) return { data: null, error: { code: "TI006", message: SENTINEL, details: SENTINEL } };
              if (imports.has(row.id)) return { data: null, error: { code: "23505", message: `${SENTINEL} duplicate` } };
              const stored = { owner: userId, skipAi: row.skip_ai ?? settingOn };
              imports.set(row.id, stored);
              return { data: { id: row.id, skip_ai: stored.skipAi }, error: null };
            };
            return { select: () => ({ abortSignal: () => ({ single: async () => result() }) }) };
          },
          select() {
            return {
              eq: (_column: string, id: string) => ({
                abortSignal: () => ({
                  maybeSingle: async () => {
                    if (batchReadFailing) return { data: null, error: { code: "XX000", message: SENTINEL } };
                    const found = imports.get(id);
                    return { data: found && found.owner === userId ? { id, skip_ai: found.skipAi } : null, error: null };
                  },
                }),
              }),
            };
          },
        };
      },
      rpc(name: string, args: { p_import_id: string }) {
        if (name === "ai_budget_for_me") {
          budgetCalls.push(args);
          return { abortSignal: async () => budgetAnswer() };
        }
        if (name === "import_backlog") {
          backlogCalls.push(args);
          return { abortSignal: async () => backlogAnswer() };
        }
        if (name !== "check_import") throw new Error(`unexpected function ${name}`);
        return {
          abortSignal: async () => {
            checks.push(args.p_import_id);
            if (failing) return { data: null, error: { message: SENTINEL } };
            return { data: checkAnswer(args.p_import_id, userId), error: null };
          },
        };
      },
    }) as unknown as SupabaseClient;

  return {
    imports,
    checks,
    client,
    fail: () => (failing = true),
    fill: () => (full = true),
    overPace: () => (overPace = true),
    failBatchRead: () => (batchReadFailing = true),
    settingOn: () => (settingOn = true),
    answer: (next: typeof checkAnswer) => (checkAnswer = next),
    budgetCalls,
    budget: (next: typeof budgetAnswer) => (budgetAnswer = next),
    backlogCalls,
    backlog: (next: typeof backlogAnswer) => (backlogAnswer = next),
    paceReads,
    pace: (next: typeof paceAnswer) => (paceAnswer = next),
  };
}

let db: ReturnType<typeof fakeDatabase>;
let lines: string[];
let signedInAs: string | null;
let deps: ImportDeps;

beforeEach(() => {
  db = fakeDatabase();
  lines = [];
  signedInAs = USER;
  let clock = 1000;
  deps = {
    authenticate: async () => (signedInAs ? { userId: signedInAs, supabase: db.client(signedInAs) } : null),
    log: (line) => lines.push(line),
    now: () => (clock += 5),
    budget: () => CEILINGS,
  };
});

type Options = { headers?: Record<string, string | null>; raw?: BodyInit | null; query?: string };

function post(path: string, body: unknown, { headers = {}, raw, query = "" }: Options = {}): Request {
  const all = new Headers({ host: HOST, origin: ORIGIN, "content-type": "application/json" });
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) all.delete(name);
    else all.set(name, value);
  }
  return new Request(`${ORIGIN}${path}${query}`, { method: "POST", headers: all, body: raw !== undefined ? raw : JSON.stringify(body) });
}

const create = (body: unknown, options?: Options) => handleCreateImport(post("/api/imports", body, options), deps);
const check = (id: unknown, body: unknown = {}, options?: Options) => handleCheckImport(post(`/api/imports/${String(id)}/check`, body, options), id, deps);

async function expectRefused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const body = await response.json();
  expect(body.error).toBe(code);
  expect(typeof body.message).toBe("string");
}

describe("handleCreateImport", () => {
  it("starts an import and answers 201 with the batch's stored choice", async () => {
    const response = await create({ id: IMPORT, skipAi: true });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ id: IMPORT, skipAi: true });
    expect(db.imports.get(IMPORT)).toEqual({ owner: USER, skipAi: true });
  });

  it("leaves the choice to the database when skipAi is not sent", async () => {
    db.settingOn();
    const response = await create({ id: IMPORT });
    expect(await response.json()).toEqual({ id: IMPORT, skipAi: true });
  });

  it("stores the id in lower case", async () => {
    await create({ id: IMPORT.toUpperCase(), skipAi: false });
    expect(db.imports.has(IMPORT)).toBe(true);
  });

  it("answers a repeat with 200 and the first request's choice", async () => {
    await create({ id: IMPORT, skipAi: true });
    const repeat = await create({ id: IMPORT, skipAi: false });
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ id: IMPORT, skipAi: true });
    expect(db.imports.get(IMPORT)).toEqual({ owner: USER, skipAi: true });
  });

  it("answers 409 for another account's id, and says nothing of it", async () => {
    signedInAs = OTHER;
    await create({ id: IMPORT, skipAi: true });
    signedInAs = USER;
    const response = await create({ id: IMPORT, skipAi: false });
    await expectRefused(response, 409, "id_conflict");
    expect(db.imports.get(IMPORT)).toEqual({ owner: OTHER, skipAi: true });
  });

  it.each([
    ["no id", { skipAi: true }, "invalid_id"],
    ["an id that is not a uuid", { id: "../x" }, "invalid_id"],
    ["a number as the id", { id: 7 }, "invalid_id"],
    ["skipAi that is not a boolean", { id: IMPORT, skipAi: "yes" }, "invalid_skip_ai"],
    ["a user id", { id: IMPORT, user_id: OTHER }, "unknown_field"],
    ["a list", [IMPORT], "invalid_json"],
  ])("refuses %s", async (_name, body, code) => {
    await expectRefused(await create(body), 400, code);
    expect(db.imports.size).toBe(0);
  });

  it("answers an account with too many imports 429 import_limit, with nothing of the error, and starts nothing (USE-395)", async () => {
    db.fill();
    const response = await create({ id: IMPORT, skipAi: true });
    expect(await response.clone().text()).not.toContain(SENTINEL);
    await expectRefused(response, 429, "import_limit");
    expect(db.imports.size).toBe(0);
    expect(lines).toEqual([expect.stringContaining('"outcome":"import_limit"')]);
    expect(lines[0]).not.toContain(SENTINEL);
  });

  it("answers an account whose writes are over their pace 503 session_busy, with nothing of the error, and starts nothing (USE-398)", async () => {
    db.overPace();
    const response = await create({ id: IMPORT, skipAi: true });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("60");
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("session_busy");
    expect(db.imports.size).toBe(0);
    expect(lines).toEqual([expect.stringContaining('"outcome":"write_pace"')]);
    expect(text + lines[0]).not.toContain(SENTINEL);
  });

  it("answers a backend failure with a fixed 500 and logs nothing from it", async () => {
    db.fail();
    await expectRefused(await create({ id: IMPORT }), 500, "server_error");
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });
});

describe("the gate, for both endpoints, in order", () => {
  const both = [
    ["create", (options?: Options) => create({ id: IMPORT }, options)],
    ["check", async (options?: Options) => (await check(IMPORT, {}, options)).response],
  ] as const;

  beforeEach(() => {
    db.imports.set(IMPORT, { owner: USER, skipAi: false });
  });

  it.each(both)("%s: refuses a signed-out caller with the proxy's 401", async (_name, call) => {
    signedInAs = null;
    await expectRefused(await call(), 401, "unauthorized");
  });

  it.each(both)("%s: refuses a capture token even beside a session", async (_name, call) => {
    await expectRefused(await call({ headers: { authorization: "Bearer not-a-token" } }), 401, "unauthorized");
    expect(db.checks).toEqual([]);
  });

  it.each(both)("%s: ignores a Basic header added by a proxy", async (_name, call) => {
    expect((await call({ headers: { authorization: "Basic dXNlcjpwYXNz" } })).status).toBeLessThan(300);
  });

  it.each(both)("%s: refuses another origin, and a missing one", async (_name, call) => {
    await expectRefused(await call({ headers: { origin: "https://evil.example" } }), 403, "forbidden_origin");
    await expectRefused(await call({ headers: { origin: null } }), 403, "forbidden_origin");
  });

  it.each(both)("%s: refuses a page drawn for another account", async (_name, call) => {
    await expectRefused(await call({ headers: { "x-tuckaway-account": OTHER } }), 409, "account_changed");
  });

  it.each(both)("%s: refuses a query parameter, another content type, and a large body", async (_name, call) => {
    await expectRefused(await call({ query: "?user_id=x" }), 400, "unknown_parameter");
    await expectRefused(await call({ headers: { "content-type": "text/plain" } }), 415, "unsupported_media_type");
    await expectRefused(await call({ raw: " ".repeat(MAX_BODY_BYTES + 1) }), 413, "body_too_large");
    await expectRefused(await call({ raw: "{" }), 400, "invalid_json");
  });

  it("refuses in that order: the session is checked before the origin", async () => {
    signedInAs = null;
    await expectRefused(await create({ id: IMPORT }, { headers: { origin: "https://evil.example" } }), 401, "unauthorized");
  });
});

describe("handleCheckImport", () => {
  beforeEach(() => {
    db.imports.set(IMPORT, { owner: USER, skipAi: false });
  });

  it("answers the counts, and asks the route for a run only when the database counted the check", async () => {
    const counted = await check(IMPORT);
    expect(counted.response.status).toBe(200);
    // Whether a run starts is not in the reply.
    // A typical screenshot is 9,000 tokens, $0.009 at these prices: 80% of $0.30 holds 27 a day, and 26 more today.
    expect(await counted.response.json()).toEqual({
      pending: 3,
      ready: 1,
      failed: 0,
      budget: { spentUsd: 0.0123, ceilingUsd: 0.3, paused: null, resumesAt: null, importPace: { today: 26, perDay: 27, basis: "typical" } },
      importsWaiting: 292,
      skipAi: false,
      dataBudget: null,
    });
    expect(counted.startsRun).toBe(true);

    db.answer(() => [{ pending: 0, ready: 4, failed: 0, run: false }]);
    const done = await check(IMPORT);
    // Nothing waits, so the ceiling is not read.
    expect(await done.response.json()).toEqual({ pending: 0, ready: 4, failed: 0, budget: null, importsWaiting: null, skipAi: false, dataBudget: null });
    expect(done.startsRun).toBe(false);
    expect(db.budgetCalls).toHaveLength(1);
  });

  it("starts no run while the user's ceiling is reached, and says until when", async () => {
    const verdict = "user";
    db.budget(() => ({ data: [usageRow({ input_tokens: 300_000 })], error: null }));
    const { response, startsRun } = await check(IMPORT);
    expect(startsRun).toBe(false);
    const body = await response.json();
    expect(body).toEqual({
      pending: 3,
      ready: 1,
      failed: 0,
      // Nothing more today; the estimate starts from the next day.
      budget: { spentUsd: 0.3, ceilingUsd: 0.3, paused: verdict, resumesAt: "1970-01-02T00:00:00.000Z", importPace: { today: 0, perDay: 27, basis: "typical" } },
      importsWaiting: 292,
      skipAi: false,
      dataBudget: null,
    });
    // Nothing is sent: no user, no price, no ceiling.
    expect(db.budgetCalls).toEqual([undefined]);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ outcome: "paused", pending: 3 });
  });

  // USE-166: while the image allowance is reached, imported images wait to be read.
  it("carries the caller's image allowance while items wait, and starts no run while it is reached", async () => {
    const asked: unknown[] = [];
    const allowance = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true };
    deps.dataBudget = async (supabase) => {
      asked.push(supabase);
      return allowance;
    };
    const { response, startsRun } = await check(IMPORT);
    expect((await response.json()).dataBudget).toEqual(allowance);
    expect(startsRun).toBe(false);
    expect(asked).toHaveLength(1);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ outcome: "paused", pending: 3 });

    // Not reached: the run starts as before.
    deps.dataBudget = async () => ({ ...allowance, usedBytes: 120_000_000, reached: false });
    expect((await check(IMPORT)).startsRun).toBe(true);
    // Unread: the run still starts, as when the AI status can't be read.
    deps.dataBudget = async () => {
      throw new Error("down");
    };
    const unread = await check(IMPORT);
    expect(unread.startsRun).toBe(true);
    expect((await unread.response.json()).dataBudget).toBeNull();

    // Nothing waits: not read at all.
    asked.length = 0;
    deps.dataBudget = async (supabase) => {
      asked.push(supabase);
      return allowance;
    };
    db.answer(() => [{ pending: 0, ready: 4, failed: 0, run: false }]);
    expect((await (await check(IMPORT)).response.json()).dataBudget).toBeNull();
    expect(asked).toEqual([]);
  });

  // USE-54: turning "Don't analyze new items" on turns a batch in progress to "don't analyze".
  it("says the batch's don't analyze as it is now, so an open page can show that analysis stopped", async () => {
    db.imports.set(IMPORT, { owner: USER, skipAi: true });
    db.answer(() => [{ pending: 0, ready: 4, failed: 0, run: false }]);
    expect((await (await check(IMPORT)).response.json()).skipAi).toBe(true);
  });

  it("still answers the counts when the batch's choice cannot be read, with no choice and nothing of the error", async () => {
    db.failBatchRead();
    const { response, startsRun } = await check(IMPORT);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ pending: 3, ready: 1, failed: 0, skipAi: null });
    expect(startsRun).toBe(true);
    expect(JSON.stringify(body) + lines.join("\n")).not.toContain(SENTINEL);
  });

  it("starts no run while the AI credit has run out, says so with no time and no amount, and the scheduled run is left to find it back", async () => {
    db.budget(() => ({ data: [usageRow({ input_tokens: 12_300, credit_out: true })], error: null }));
    const { response, startsRun } = await check(IMPORT);
    expect(startsRun).toBe(false);
    // No estimate: nothing is read until credit is added.
    expect((await response.json()).budget).toEqual({ spentUsd: 0.0123, ceilingUsd: 0.3, paused: "credit", resumesAt: null, importPace: null });
  });

  // USE-56: imported images wait at 80% of the ceiling, and everything else is still read.
  it("starts no run while imports are held at 80%, and says until when, with the estimate's numbers", async () => {
    db.budget(() => ({ data: [usageRow({ input_tokens: 240_000 })], error: null }));
    const { response, startsRun } = await check(IMPORT);
    // A run would only claim this user's imports and give them back.
    expect(startsRun).toBe(false);
    const body = await response.json();
    expect(body.budget).toEqual({ spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: "1970-01-02T00:00:00.000Z", importPace: { today: 0, perDay: 27, basis: "typical" } });
    expect(body.importsWaiting).toBe(292);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ outcome: "paused", pending: 3 });

    // Just under 80%: reading goes on.
    db.budget(() => ({ data: [usageRow({ input_tokens: 239_999 })], error: null }));
    const under = await check(IMPORT);
    expect((await under.response.json()).budget.paused).toBeNull();
    expect(under.startsRun).toBe(true);
  });

  it("works the pace out from the caller's own descriptions of the last 7 UTC days once there are 20", async () => {
    deps.now = () => Date.parse("2026-12-07T15:00:00Z");
    // 20 described items, 200,000 tokens: 10,000 an item, $0.01 at these prices.
    db.pace({ usage: { data: [{ ai_input_tokens: 100_000, ai_output_tokens: "60000", embedding_tokens: 40_000 }], error: null }, described: { count: 20, error: null } });
    const body = await (await check(IMPORT)).response.json();
    expect(body.budget.importPace).toEqual({ today: 23, perDay: 24, basis: "own" });
    // Both reads name the caller, and only the window: today and the six days before it.
    expect(db.paceReads.map((read) => ({ ...read }))).toEqual([
      { table: "usage", userId: USER, filters: [["eq", "user_id", USER], ["gte", "day", "2026-12-01"]] },
      { table: "item_content", userId: USER, filters: [["eq", "user_id", USER], ["gte", "created_at", "2026-12-01T00:00:00.000Z"]] },
    ]);

    // 19 are not enough: the typical screenshot.
    db.pace({ usage: { data: [{ ai_input_tokens: 100_000, ai_output_tokens: 60_000, embedding_tokens: 40_000 }], error: null }, described: { count: 19, error: null } });
    expect((await (await check(IMPORT)).response.json()).budget.importPace).toEqual({ today: 26, perDay: 27, basis: "typical" });
    // A read that fails: the typical screenshot, so there is still a pace.
    db.pace({ usage: { data: null, error: { message: SENTINEL } }, described: { count: 40, error: null } });
    const failed = await (await check(IMPORT)).response.json();
    expect(failed.budget.importPace).toEqual({ today: 26, perDay: 27, basis: "typical" });
    expect(JSON.stringify(failed) + lines.join("\n")).not.toContain(SENTINEL);
  });

  it("carries every imported image still waiting: the larger of the account's count and this import's pending", async () => {
    db.backlog(() => ({ data: [{ waiting: 1, total: 4, latest: "2026-12-07T10:00:00+00:00" }], error: null }));
    expect((await (await check(IMPORT)).response.json()).importsWaiting).toBe(3);
    // No open import at all is 0 from the database; this import's 3 still count.
    db.backlog(() => ({ data: [{ waiting: 0, total: 0, latest: null }], error: null }));
    expect((await (await check(IMPORT)).response.json()).importsWaiting).toBe(3);
    // Called with no argument: nothing in the request names an account.
    expect(db.backlogCalls).toEqual([undefined, undefined]);
  });

  it("carries no waiting count when it cannot be read, and nothing of the error, while the rest still answers", async () => {
    db.backlog(() => ({ data: null, error: { message: SENTINEL } }));
    const { response, startsRun } = await check(IMPORT);
    const body = await response.json();
    expect(body).toMatchObject({ pending: 3, importsWaiting: null, budget: { paused: null } });
    expect(startsRun).toBe(true);
    expect(JSON.stringify(body) + lines.join("\n")).not.toContain(SENTINEL);
    db.backlog(() => ({ data: [{ waiting: "lots", total: 1, latest: null }], error: null }));
    expect((await (await check(IMPORT)).response.json()).importsWaiting).toBeNull();
  });

  it("reads no waiting count and no pace for another account's import, an unknown one, a refusal, or one with nothing pending", async () => {
    db.imports.set(IMPORT, { owner: OTHER, skipAi: false });
    const theirs = await check(IMPORT);
    expect(theirs.response.status).toBe(404);
    expect(await theirs.response.json()).not.toHaveProperty("importsWaiting");
    expect((await check("9b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b")).response.status).toBe(404);
    expect((await check(IMPORT, {}, { headers: { origin: "https://evil.example" } })).response.status).toBe(403);
    db.imports.set(IMPORT, { owner: USER, skipAi: false });
    db.answer(() => [{ pending: 0, ready: 4, failed: 0, run: false }]);
    expect((await (await check(IMPORT)).response.json()).importsWaiting).toBeNull();
    expect(db.backlogCalls).toEqual([]);
    expect(db.paceReads).toEqual([]);
  });

  it("starts no run when the ceiling's settings are wrong", async () => {
    deps.budget = () => {
      throw new Error("bad setting");
    };
    const { response, startsRun } = await check(IMPORT);
    expect(startsRun).toBe(false);
    expect((await response.json()).budget).toBeNull();
    expect(db.budgetCalls).toEqual([]);
  });

  it("still starts the run when the ceiling cannot be read, since the worker checks it again", async () => {
    db.budget(() => ({ data: null, error: { message: SENTINEL } }));
    const { response, startsRun } = await check(IMPORT);
    expect(startsRun).toBe(true);
    expect((await response.json()).budget).toBeNull();
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });

  it("gives another account's import, an unknown one and a malformed id the same 404, and starts no run", async () => {
    db.imports.set(IMPORT, { owner: OTHER, skipAi: false });
    const replies = [await check(IMPORT), await check("5b4e3c76-1d3a-4e9c-8f4b-000000000000"), await check("not-an-id")];
    for (const { response, startsRun } of replies) {
      await expectRefused(response, 404, "not_found");
      expect(startsRun).toBe(false);
    }
    // The malformed id never reached the database.
    expect(db.checks).toEqual([IMPORT, "5b4e3c76-1d3a-4e9c-8f4b-000000000000"]);
  });

  it("takes an upper-case id as the same import, asked in lower case", async () => {
    const { response } = await check(IMPORT.toUpperCase());
    expect(response.status).toBe(200);
    expect(db.checks).toEqual([IMPORT]);
  });

  it("takes an empty object and nothing else", async () => {
    const { response, startsRun } = await check(IMPORT, { user_id: OTHER });
    await expectRefused(response, 400, "unknown_field");
    expect(startsRun).toBe(false);
    expect(db.checks).toEqual([]);
  });

  it("starts no run for any refusal", async () => {
    signedInAs = null;
    expect((await check(IMPORT)).startsRun).toBe(false);
    signedInAs = USER;
    expect((await check(IMPORT, {}, { headers: { origin: "https://evil.example" } })).startsRun).toBe(false);
    expect((await check(IMPORT, {}, { headers: { "x-tuckaway-account": OTHER } })).startsRun).toBe(false);
  });

  it("answers an unexpected reply from the database with a fixed 500, and starts no run", async () => {
    db.answer(() => [{ pending: -1, ready: 0, failed: 0, run: true }]);
    const { response, startsRun } = await check(IMPORT);
    await expectRefused(response, 500, "server_error");
    expect(startsRun).toBe(false);
  });

  it("logs the import id, the outcome and the pending count, and nothing from the request", async () => {
    await check(IMPORT, {}, { headers: { "x-extra": SENTINEL } });
    await check("evil<script>", {});
    const logged = lines.map((line) => JSON.parse(line));
    expect(logged[0]).toEqual({ source: "import", event: "import_check", importId: IMPORT, outcome: "run", pending: 3, ms: expect.any(Number) });
    expect(logged[1]).toEqual({ source: "import", event: "import_check", outcome: "not_found", ms: expect.any(Number) });
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });
});
