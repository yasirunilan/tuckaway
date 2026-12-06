import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PROBE_TIMEOUT_MS } from "@/lib/auth/session-ended";

// The proxy's session probe (USE-48), with the sign-in library replaced: the
// session's signature is good, and the database's answer is whatever each
// case sets. Only a definite "ended" signs the visitor out; a database that
// is slow, down or strange lets the request through, quickly (threat 124).

const fake = vi.hoisted(() => ({
  probe: (() => Promise.resolve({ data: true, error: null })) as () => PromiseLike<{ data: unknown; error: unknown }>,
  signOuts: [] as unknown[],
  signal: null as AbortSignal | null,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => ({ data: { claims: { sub: "11111111-1111-4111-8111-111111111111" } }, error: null }),
      signOut: async (options: unknown) => {
        fake.signOuts.push(options);
        return { error: null };
      },
    },
    rpc: (name: string) => {
      if (name !== "session_is_live") throw new Error(`unexpected rpc ${name}`);
      const answer = fake.probe();
      return Object.assign(answer, {
        abortSignal: (signal: AbortSignal) => {
          fake.signal = signal;
          return answer;
        },
      });
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = ["sb", "publishable", "test"].join("_");
const { proxy } = await import("./proxy");

const page = () => new NextRequest("https://tuckaway.example/settings", { headers: { cookie: "sb-127-auth-token=base64-x" } });
const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";
const marker = (response: Response) => response.headers.getSetCookie().some((line) => line.startsWith("tuckaway-session-ended="));

beforeEach(() => {
  fake.signOuts = [];
  fake.signal = null;
});

describe("the proxy's session probe", () => {
  it("lets a live session through, with no marker", async () => {
    fake.probe = () => Promise.resolve({ data: true, error: null });
    const response = await proxy(page());
    expect(passed(response)).toBe(true);
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
  });

  it.each([
    ["the rule's no", { data: false, error: null }],
    ["the pre-request's refusal", { data: null, error: { code: "session_ended" } }],
  ])("signs an ended session out on %s: sign-in, the marker, and a local sign-out only", async (_name, answer) => {
    fake.probe = () => Promise.resolve(answer);
    const response = await proxy(page());
    expect(new URL(response.headers.get("location")!).pathname).toBe("/sign-in");
    expect(marker(response)).toBe(true);
    expect(fake.signOuts).toEqual([{ scope: "local" }]);
  });

  it.each([
    ["an error", () => Promise.resolve({ data: null, error: { code: "PGRST000" } })],
    ["a thrown error", () => Promise.reject(new TypeError("fetch failed"))],
    ["an answer that is not a boolean", () => Promise.resolve({ data: "false", error: null })],
  ])("lets the request through on %s, and signs nobody out", async (_name, probe) => {
    fake.probe = probe;
    const response = await proxy(page());
    expect(passed(response)).toBe(true);
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
  });

  it("does not wait for a database that never answers: it lets the request through within the timeout, aborts the call, and signs nobody out", async () => {
    fake.probe = () => new Promise(() => {});
    const started = Date.now();
    const response = await proxy(page());
    const took = Date.now() - started;
    expect(PROBE_TIMEOUT_MS).toBeLessThanOrEqual(1_500);
    expect(took).toBeLessThan(PROBE_TIMEOUT_MS + 1_000);
    expect(passed(response)).toBe(true);
    expect(marker(response)).toBe(false);
    expect(fake.signOuts).toEqual([]);
    // The request itself is given up too, not only waited out.
    expect(fake.signal?.aborted).toBe(true);
  });
});
