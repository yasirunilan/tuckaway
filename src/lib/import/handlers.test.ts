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
const CEILINGS: BudgetSettings = { userCeilingUsd: 0.3, prices: { describeInput: 1, describeOutput: 1, embed: 1 } };
const usageRow = (change: Record<string, unknown> = {}) => ({ input_tokens: 0, output_tokens: 0, embedding_tokens: 0, credit_out: false, ...change });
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
  let batchReadFailing = false;
  let settingOn = false;
  const budgetCalls: unknown[] = [];
  let budgetAnswer: () => { data: unknown; error: unknown } = () => ({ data: [usageRow({ input_tokens: 12_300 })], error: null });

  const client = (userId: string) =>
    ({
      from(table: string) {
        if (table !== "imports") throw new Error(`unexpected table ${table}`);
        return {
          insert(row: { id: string; skip_ai?: boolean }) {
            const result = () => {
              if (failing) return { data: null, error: { code: "XX000", message: SENTINEL } };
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
    failBatchRead: () => (batchReadFailing = true),
    settingOn: () => (settingOn = true),
    answer: (next: typeof checkAnswer) => (checkAnswer = next),
    budgetCalls,
    budget: (next: typeof budgetAnswer) => (budgetAnswer = next),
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
    expect(await counted.response.json()).toEqual({ pending: 3, ready: 1, failed: 0, budget: { spentUsd: 0.0123, ceilingUsd: 0.3, paused: null, resumesAt: null }, skipAi: false });
    expect(counted.startsRun).toBe(true);

    db.answer(() => [{ pending: 0, ready: 4, failed: 0, run: false }]);
    const done = await check(IMPORT);
    // Nothing waits, so the ceiling is not read.
    expect(await done.response.json()).toEqual({ pending: 0, ready: 4, failed: 0, budget: null, skipAi: false });
    expect(done.startsRun).toBe(false);
    expect(db.budgetCalls).toHaveLength(1);
  });

  it("starts no run while the user's ceiling is reached, and says until when", async () => {
    const verdict = "user";
    db.budget(() => ({ data: [usageRow({ input_tokens: 300_000 })], error: null }));
    const { response, startsRun } = await check(IMPORT);
    expect(startsRun).toBe(false);
    const body = await response.json();
    expect(body).toEqual({ pending: 3, ready: 1, failed: 0, budget: { spentUsd: 0.3, ceilingUsd: 0.3, paused: verdict, resumesAt: "1970-01-02T00:00:00.000Z" }, skipAi: false });
    // Nothing is sent: no user, no price, no ceiling.
    expect(db.budgetCalls).toEqual([undefined]);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ outcome: "paused", pending: 3 });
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
    expect((await response.json()).budget).toEqual({ spentUsd: 0.0123, ceilingUsd: 0.3, paused: "credit", resumesAt: null });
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
