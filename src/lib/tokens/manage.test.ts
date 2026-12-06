import { beforeEach, describe, expect, it, vi } from "vitest";

// createToken's guard (USE-48, threat 123). Creating a token uses the
// service key, which does not ask whether the session still exists, so the
// function acts only when the database said "live" with a clean yes. The
// caller check and the service client are stand-ins here; the real ones are
// run against the database in tests/db/sessions.test.ts and tests/db/tokens.test.ts.

const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const fake = vi.hoisted(() => ({ caller: null as unknown, serviceCalls: [] as unknown[] }));

vi.mock("@/lib/auth/caller", () => ({ checkCaller: async () => fake.caller }));
vi.mock("@/lib/auth/session-live", () => ({ failedOrSignedOut: async () => "failed" }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    rpc: async (name: string, args: unknown) => {
      fake.serviceCalls.push({ name, args });
      return { data: "00000000-0000-4000-8000-000000000001", error: null };
    },
  }),
}));

const { createToken } = await import("./manage");

beforeEach(() => {
  fake.serviceCalls = [];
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
