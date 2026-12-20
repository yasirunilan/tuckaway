import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The review sign-in module (USE-110, CLAUDE.md rule 2): the database is
// asked first, and only its ok leads to the one-time sign-in, of type
// recovery, for the account it named. The service-key client is a stand-in
// here; the real one runs in tests/db/review-account.test.ts.

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    throw new Error("the injected client is used");
  },
}));

const { reviewSignIn } = await import("./review-sign-in");

const ADDRESS = "review+tuck@example.com";
const ACCOUNT = "3f0c9d1e-6a8b-4c2d-9e7f-1a2b3c4d5e6f";
const ANOTHER = "8e7d6c5b-4a39-4281-9f0e-d1c2b3a49586";
const HASH = "made-up-hash-of-a-one-time-sign-in";

const calls: string[] = [];
const rpc = vi.fn();
const generateLink = vi.fn();
const client = { rpc, auth: { admin: { generateLink } } } as unknown as SupabaseClient;

beforeEach(() => {
  calls.length = 0;
  rpc.mockReset().mockImplementation(async (name: string) => {
    calls.push(`rpc ${name}`);
    return { data: { outcome: "ok", user_id: ACCOUNT }, error: null };
  });
  generateLink.mockReset().mockImplementation(async (params: { type: string }) => {
    calls.push(`link ${params.type}`);
    return { data: { user: { id: ACCOUNT }, properties: { hashed_token: HASH, email_otp: "123456", action_link: "https://example.com/verify" } }, error: null };
  });
});

describe("reviewSignIn", () => {
  it("asks the database first, then for a recovery one-time sign-in for the same address, and hands back its hashed token only", async () => {
    expect(await reviewSignIn(ADDRESS, client)).toEqual({ ok: true, tokenHash: HASH });
    expect(calls).toEqual(["rpc review_sign_in", "link recovery"]);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("review_sign_in", { p_email: ADDRESS });
    expect(generateLink).toHaveBeenCalledExactlyOnceWith({ type: "recovery", email: ADDRESS });
  });

  it("reads the database's answer as one row too", async () => {
    rpc.mockResolvedValueOnce({ data: [{ outcome: "ok", user_id: ACCOUNT }], error: null });
    expect(await reviewSignIn(ADDRESS, client)).toEqual({ ok: true, tokenHash: HASH });
  });

  it.each(["not_review", "stopped", "over_limit"] as const)("makes nothing when the database answers %s", async (outcome) => {
    rpc.mockResolvedValueOnce({ data: { outcome, user_id: null }, error: null });
    expect(await reviewSignIn(ADDRESS, client)).toEqual({ ok: false, outcome });
    expect(generateLink).not.toHaveBeenCalled();
  });

  it.each([
    ["an error", { data: null, error: { code: "PGRST202", message: `no function for ${ADDRESS}` } }, { ok: false, outcome: "failed", code: "PGRST202" }],
    ["no answer", { data: null, error: null }, { ok: false, outcome: "failed" }],
    ["an answer it doesn't know", { data: { outcome: "maybe", user_id: ACCOUNT }, error: null }, { ok: false, outcome: "failed" }],
    ["ok without an account", { data: { outcome: "ok", user_id: null }, error: null }, { ok: false, outcome: "failed" }],
    ["ok with an id that isn't one", { data: { outcome: "ok", user_id: "1" }, error: null }, { ok: false, outcome: "failed" }],
  ])("makes nothing when the database gives %s", async (_name, answer, expected) => {
    rpc.mockResolvedValueOnce(answer);
    expect(await reviewSignIn(ADDRESS, client)).toEqual(expected);
    expect(generateLink).not.toHaveBeenCalled();
  });

  it("hands back nothing when the one-time sign-in is for another account", async () => {
    generateLink.mockResolvedValueOnce({ data: { user: { id: ANOTHER }, properties: { hashed_token: HASH } }, error: null });
    expect(await reviewSignIn(ADDRESS, client)).toEqual({ ok: false, outcome: "failed" });
  });

  it.each([
    ["an error", { data: { user: null, properties: null }, error: { code: "user_not_found", status: 404, message: "User with this email not found" } }, { ok: false, outcome: "failed", code: "user_not_found" }],
    ["no user", { data: { user: null, properties: { hashed_token: HASH } }, error: null }, { ok: false, outcome: "failed" }],
    ["no token", { data: { user: { id: ACCOUNT }, properties: {} }, error: null }, { ok: false, outcome: "failed" }],
    ["an empty token", { data: { user: { id: ACCOUNT }, properties: { hashed_token: "" } }, error: null }, { ok: false, outcome: "failed" }],
  ])("hands back nothing when the sign-in service gives %s", async (_name, reply, expected) => {
    generateLink.mockResolvedValueOnce(reply);
    expect(await reviewSignIn(ADDRESS, client)).toEqual(expected);
  });

  it("never throws, and keeps an error's code only when it is a plain one", async () => {
    rpc.mockRejectedValueOnce(Object.assign(new Error(`fetch failed for ${ADDRESS}`), { code: "ECONNREFUSED" }));
    expect(await reviewSignIn(ADDRESS, client)).toEqual({ ok: false, outcome: "failed", code: "ECONNREFUSED" });
    rpc.mockResolvedValueOnce({ data: null, error: { code: `bad ${ADDRESS}`, message: "x" } });
    expect(await reviewSignIn(ADDRESS, client)).toEqual({ ok: false, outcome: "failed" });
    generateLink.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await reviewSignIn(ADDRESS, client)).toEqual({ ok: false, outcome: "failed" });
  });

  it("logs nothing", async () => {
    const logs = [vi.spyOn(console, "log").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];
    try {
      await reviewSignIn(ADDRESS, client);
      rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "denied" } });
      await reviewSignIn(ADDRESS, client);
      for (const log of logs) expect(log).not.toHaveBeenCalled();
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });
});
