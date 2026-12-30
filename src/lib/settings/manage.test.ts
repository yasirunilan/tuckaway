import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The settings server functions with the caller check and the database
// replaced, so each rule is seen alone. The real functions run against the
// database, with real sessions, in tests/db/settings.test.ts.

const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER = "22222222-2222-4222-8222-222222222222";

const AT = "2026-12-06T06:20:26.711123+00:00";

type Reply = { data: unknown; error: unknown };
const caller = { result: { user: { id: OWNER } } as { user: { id: string } } | { refused: string } };
const db = {
  upsert: { data: { user_id: OWNER, skip_ai_by_default: true, updated_at: AT }, error: null } as Reply,
  read: { data: { skip_ai_by_default: false, updated_at: AT }, error: null } as Reply,
  throws: false,
  upserted: [] as unknown[],
  asked: 0,
};

vi.mock("@/lib/auth/caller", () => ({ checkCaller: async () => caller.result }));
const session = { ended: false };
vi.mock("@/lib/auth/session-live", () => ({ failedOrSignedOut: async () => (session.ended ? "signed_out" : "failed") }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    db.asked += 1;
    if (db.throws) throw new Error("connection refused");
    return {
      from: () => ({
        upsert: (row: unknown, options: unknown) => {
          db.upserted.push({ row, options });
          return { select: () => ({ single: async () => db.upsert }) };
        },
        select: () => ({ eq: () => ({ maybeSingle: async () => db.read }) }),
      }),
    };
  },
}));

const { getSkipAiByDefault, setSkipAiByDefault } = await import("./manage");

let errors: string[];

beforeEach(() => {
  caller.result = { user: { id: OWNER } };
  db.upsert = { data: { user_id: OWNER, skip_ai_by_default: true, updated_at: AT }, error: null };
  db.read = { data: { skip_ai_by_default: false, updated_at: AT }, error: null };
  db.throws = false;
  session.ended = false;
  db.upserted = [];
  db.asked = 0;
  errors = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void errors.push(String(line)));
});

afterEach(() => vi.restoreAllMocks());

describe("setSkipAiByDefault", () => {
  it.each(["forbidden", "signed_out", "account_changed"])("refuses a caller the check refuses (%s), before the database is asked", async (refused) => {
    caller.result = { refused };
    expect(await setSkipAiByDefault(OWNER, true)).toEqual({ ok: false, error: refused });
    expect(db.asked).toBe(0);
  });

  it.each([["true"], [1], [null], [undefined], [{ value: true }], [[true]]])("refuses %j as a value and writes nothing", async (value) => {
    expect(await setSkipAiByDefault(OWNER, value)).toEqual({ ok: false, error: "invalid_value" });
    expect(db.upserted).toEqual([]);
  });

  it("writes only the setting, never an owner, and returns what the database now holds and when it changed", async () => {
    expect(await setSkipAiByDefault(OWNER, true)).toEqual({ ok: true, value: true, updatedAt: AT });
    expect(db.upserted).toEqual([{ row: { skip_ai_by_default: true }, options: { onConflict: "user_id" } }]);
    db.upsert = { data: { user_id: OWNER, skip_ai_by_default: false, updated_at: AT }, error: null };
    expect(await setSkipAiByDefault(OWNER, false)).toEqual({ ok: true, value: false, updatedAt: AT });
  });

  it("fails rather than report a row that is not the caller's, or one without its time", async () => {
    db.upsert = { data: { user_id: OTHER, skip_ai_by_default: true, updated_at: AT }, error: null };
    expect(await setSkipAiByDefault(OWNER, true)).toEqual({ ok: false, error: "failed" });
    db.upsert = { data: { user_id: OWNER, skip_ai_by_default: true }, error: null };
    expect(await setSkipAiByDefault(OWNER, true)).toEqual({ ok: false, error: "failed" });
  });

  it("answers failed on a database error, and logs only its code", async () => {
    db.upsert = { data: null, error: { code: "42501", message: "permission denied", details: "true" } };
    expect(await setSkipAiByDefault(OWNER, true)).toEqual({ ok: false, error: "failed" });
    expect(errors).toEqual(["Setting change failed: 42501"]);
    db.throws = true;
    expect(await setSkipAiByDefault(OWNER, false)).toEqual({ ok: false, error: "failed" });
    expect(errors).toEqual(["Setting change failed: 42501", "Setting change failed: unknown"]);
  });
});

describe("setSkipAiByDefault over the pace of the account's writes (USE-398)", () => {
  it("answers session_busy, so the page says to wait, and logs only the code", async () => {
    db.upsert = { data: null, error: { code: "TI007", message: "too many large writes" } };
    expect(await setSkipAiByDefault(OWNER, true)).toEqual({ ok: false, error: "session_busy" });
    expect(errors).toEqual(["Setting change failed: TI007"]);
  });

  it("answers signed_out for a session that has ended, whatever the pace", async () => {
    db.upsert = { data: null, error: { code: "TI007", message: "too many large writes" } };
    session.ended = true;
    expect(await setSkipAiByDefault(OWNER, true)).toEqual({ ok: false, error: "signed_out" });
  });
});

describe("getSkipAiByDefault", () => {
  it("refuses a caller the check refuses, before the database is asked", async () => {
    caller.result = { refused: "account_changed" };
    expect(await getSkipAiByDefault(OWNER)).toEqual({ ok: false, error: "account_changed" });
    expect(db.asked).toBe(0);
  });

  it("reads the value, and no row as off", async () => {
    expect(await getSkipAiByDefault(OWNER)).toEqual({ ok: true, value: false, updatedAt: AT });
    db.read = { data: { skip_ai_by_default: true, updated_at: AT }, error: null };
    expect(await getSkipAiByDefault(OWNER)).toEqual({ ok: true, value: true, updatedAt: AT });
    // No row: off, and older than any value the server has written.
    db.read = { data: null, error: null };
    expect(await getSkipAiByDefault(OWNER)).toEqual({ ok: true, value: false, updatedAt: null });
  });

  it("never turns a failed read into off", async () => {
    db.read = { data: null, error: { code: "57014" } };
    expect(await getSkipAiByDefault(OWNER)).toEqual({ ok: false, error: "failed" });
    db.read = { data: { skip_ai_by_default: "yes", updated_at: AT }, error: null };
    expect(await getSkipAiByDefault(OWNER)).toEqual({ ok: false, error: "failed" });
    expect(errors).toEqual(["Setting read failed: 57014"]);
  });
});
