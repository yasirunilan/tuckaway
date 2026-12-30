import { beforeEach, describe, expect, it, vi } from "vitest";

// createToken's guard (USE-48, threat 123). Creating a token uses the
// service key, which does not ask whether the session still exists, so the
// function acts only when the database said "live" with a clean yes. The
// caller check and the service client are stand-ins here; the real ones are
// run against the database in tests/db/sessions.test.ts and tests/db/tokens.test.ts.

const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const fake = vi.hoisted(() => ({ caller: null as unknown, serviceCalls: [] as unknown[], answer: null as unknown, revoked: null as unknown, ended: false }));

vi.mock("@/lib/auth/caller", () => ({ checkCaller: async () => fake.caller }));
vi.mock("@/lib/auth/session-live", () => ({ failedOrSignedOut: async () => (fake.ended ? "signed_out" : "failed") }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => ({ update: () => ({ eq: () => ({ eq: () => ({ select: async () => fake.revoked }) }) }) }) }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    rpc: async (name: string, args: unknown) => {
      fake.serviceCalls.push({ name, args });
      return fake.answer ?? { data: "00000000-0000-4000-8000-000000000001", error: null };
    },
  }),
}));

const { createToken, revokeToken } = await import("./manage");

beforeEach(() => {
  fake.serviceCalls = [];
  fake.answer = null;
  fake.revoked = null;
  fake.ended = false;
});

describe("createToken and the session check", () => {
  it("makes a token when the database said the session is live", async () => {
    fake.caller = { user: { id: OWNER }, live: true };
    const result = await createToken(OWNER, "phone");
    expect(result.ok).toBe(true);
    expect(fake.serviceCalls).toHaveLength(1);
  });

  it("does not use the service key when the database gave no usable answer", async () => {
    fake.caller = { user: { id: OWNER }, live: null };
    expect(await createToken(OWNER, "phone")).toEqual({ ok: false, error: "failed" });
    expect(fake.serviceCalls).toEqual([]);
  });

  // checkCaller refuses an ended session itself; this holds the guard to "only a clean yes" should that ever change.
  it("does not use the service key for anything but a clean yes", async () => {
    for (const live of [false, undefined, "true", 1]) {
      fake.caller = { user: { id: OWNER }, live };
      expect(await createToken(OWNER, "phone"), String(live)).toEqual({ ok: false, error: "failed" });
    }
    expect(fake.serviceCalls).toEqual([]);
  });

  it("refuses an ended session as signed out, before anything else", async () => {
    fake.caller = { refused: "signed_out" };
    expect(await createToken(OWNER, "phone")).toEqual({ ok: false, error: "signed_out" });
    expect(fake.serviceCalls).toEqual([]);
  });
});

// USE-110: the database refuses the shared review account a token with TA002
// (tests/db/review-account.test.ts). Settings shows that account a line in
// place of "Create a token", so the answer is for a sheet opened anyway: it
// says why, with no "try again" (the architect's addendum on USE-110, B).
describe("createToken for the review account", () => {
  it("answers review_account, with no token, when the database refuses with TA002, and logs the code alone", async () => {
    fake.caller = { user: { id: OWNER }, live: true };
    fake.answer = { data: null, error: { code: "TA002", message: "The review account can't have capture tokens." } };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await createToken(OWNER, "phone")).toEqual({ ok: false, error: "review_account" });
      expect(fake.serviceCalls).toHaveLength(1);
      // Its existing failure line, with the code and never the message.
      expect(logged.mock.calls.map((call: unknown[]) => call.join(" "))).toEqual(["Capture token create failed: TA002"]);
    } finally {
      logged.mockRestore();
    }
  });

  it.each([["TA001"], ["23514"], ["42501"], ["PGRST301"], ["TA004"], [undefined]])("answers the plain failure for any other code: %s", async (code) => {
    fake.caller = { user: { id: OWNER }, live: true };
    fake.answer = { data: null, error: { code, message: "no" } };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await createToken(OWNER, "phone")).toEqual({ ok: false, error: "failed" });
    } finally {
      logged.mockRestore();
    }
  });
});

// USE-265: the database refuses a stopped account a new token with TA003
// (tests/db/sessions.test.ts). The caller check refuses such a session first,
// so this is the backstop's answer: signed out, as everything else a stopped
// account asks for is, so the page offers sign-in, which then says why.
describe("createToken for a stopped account", () => {
  it("answers signed_out, with no token, when the database refuses with TA003, and logs the code alone", async () => {
    fake.caller = { user: { id: OWNER }, live: true };
    fake.answer = { data: null, error: { code: "TA003", message: "A stopped account can't have new capture tokens." } };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await createToken(OWNER, "phone")).toEqual({ ok: false, error: "signed_out" });
      expect(fake.serviceCalls).toHaveLength(1);
      expect(logged.mock.calls.map((call: unknown[]) => call.join(" "))).toEqual(["Capture token create failed: TA003"]);
    } finally {
      logged.mockRestore();
    }
  });
});

// USE-398: the owner's large writes are over their pace. Both pages say that
// Tuckaway is busy and to wait a minute (B17 and B18 in docs/DESIGN.md).
describe("a token while the account's writes are over their pace", () => {
  const REFUSED = { data: null, error: { code: "TI007", message: "too many large writes" } };
  const TOKEN_ID = "00000000-0000-4000-8000-000000000001";

  it("answers session_busy for a new token and for a revoke, and logs the code alone", async () => {
    fake.caller = { user: { id: OWNER }, live: true };
    fake.answer = REFUSED;
    fake.revoked = REFUSED;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await createToken(OWNER, "phone")).toEqual({ ok: false, error: "session_busy" });
      expect(await revokeToken(OWNER, TOKEN_ID)).toEqual({ ok: false, error: "session_busy" });
      expect(logged.mock.calls.map((call: unknown[]) => call.join(" "))).toEqual(["Capture token create failed: TI007", "Capture token revoke failed: TI007"]);
      // A session that has ended is signed out, whatever the pace.
      fake.ended = true;
      expect(await revokeToken(OWNER, TOKEN_ID)).toEqual({ ok: false, error: "signed_out" });
    } finally {
      logged.mockRestore();
    }
  });
});
