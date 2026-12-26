import { beforeEach, describe, expect, it, vi } from "vitest";

// What a server function or a page does when its read failed (session-live.ts):
// signed out, or sign-in, when the database refuses the session, and its own
// failure otherwise. The database's answer is a stand-in here; the real one is
// run against the database in tests/db/sessions.test.ts.

const probe = vi.hoisted(() => ({ answer: { data: "live", error: null } as { data: unknown; error: unknown } }));
const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
);

vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => {
      if (name !== "session_state") throw new Error(`unexpected rpc ${name}`);
      return probe.answer;
    },
  }),
}));

const { cookieSessionEnded, failedOrSignedOut, signInIfEnded } = await import("./session-live");

beforeEach(() => {
  probe.answer = { data: "live", error: null };
  redirect.mockClear();
});

/** Where `run` redirected to, or null when it returned. */
async function redirectedTo(run: () => Promise<void>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    const to = /^REDIRECT:(.*)$/.exec(error instanceof Error ? error.message : "");
    if (!to) throw error;
    return to[1];
  }
}

const ENDED = [
  ["ended", { data: "ended", error: null }],
  ["ended, by the pre-request's refusal", { data: null, error: { code: "session_ended" } }],
] as const;
// USE-265.
const STOPPED = [
  ["of a stopped account", { data: "stopped", error: null }],
  ["of a stopped account, by the pre-request's refusal", { data: null, error: { code: "account_stopped" } }],
] as const;
const SECOND_STEP = [
  ["waiting for its app code", { data: "second_factor_required", error: null }],
  ["waiting for its app code, by the pre-request's refusal", { data: null, error: { code: "second_factor_required" } }],
] as const;
const NOT_REFUSED = [
  ["live", { data: "live", error: null }],
  ["no usable answer", { data: null, error: { code: "PGRST000" } }],
  ["an answer that is not one of the rule's", { data: "Stopped", error: null }],
] as const;

describe("cookieSessionEnded and failedOrSignedOut", () => {
  it.each([...ENDED, ...STOPPED, ...SECOND_STEP])("are signed out for a session %s", async (_name, answer) => {
    probe.answer = answer;
    expect(await cookieSessionEnded()).toBe(true);
    expect(await failedOrSignedOut()).toBe("signed_out");
  });

  it.each(NOT_REFUSED)("are not for %s", async (_name, answer) => {
    probe.answer = answer;
    expect(await cookieSessionEnded()).toBe(false);
    expect(await failedOrSignedOut()).toBe("failed");
  });
});

describe("signInIfEnded", () => {
  it.each([...ENDED, ...STOPPED])("sends a page whose session is %s to sign-in, leading back to the page", async (_name, answer) => {
    probe.answer = answer;
    expect(await redirectedTo(() => signInIfEnded("/guide"))).toBe("/sign-in?next=%2Fguide");
    expect(await redirectedTo(() => signInIfEnded())).toBe("/sign-in");
  });

  it.each(SECOND_STEP)("sends a page whose session is %s to the app-code step", async (_name, answer) => {
    probe.answer = answer;
    expect(await redirectedTo(() => signInIfEnded("/guide"))).toBe("/sign-in/app-code?next=%2Fguide");
  });

  it.each(NOT_REFUSED)("leaves the page to draw its own error state for %s", async (_name, answer) => {
    probe.answer = answer;
    expect(await redirectedTo(() => signInIfEnded("/guide"))).toBeNull();
    expect(redirect).not.toHaveBeenCalled();
  });
});
