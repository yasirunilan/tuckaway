import { describe, expect, it } from "vitest";

import { runSignUp, type SignUpDeps } from "./sign-up-flow";
import type { SignUpSettings } from "./sign-up-settings";
import { SIGN_UP_HOLD_MS } from "./sign-up-state";

// "Send code" on the create-account step (USE-106), with a recording
// stand-in for everything it reaches: the order of the checks, that nothing
// runs after a refusal, the same reply and time for every address, and logs
// that never hold the address.

const EMAIL = "new-person@example.com";
const VERSION = "2026-12-01";
const OPEN: SignUpSettings = { open: true, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: VERSION };
const SAME_ORIGIN = { origin: "https://app.example.com", host: "app.example.com", "sec-fetch-site": "same-origin" };

type Calls = string[];

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const GOOD = { email: EMAIL, agree: "yes", terms: VERSION };

function recording(overrides: Partial<SignUpDeps> = {}, headers: Record<string, string> = SAME_ORIGIN) {
  const calls: Calls = [];
  const logged: string[] = [];
  let clock = 1_000;
  const deps: SignUpDeps = {
    headers: async () => {
      calls.push("headers");
      return new Headers(headers);
    },
    settings: () => {
      calls.push("settings");
      return OPEN;
    },
    botCheck: async () => {
      calls.push("bot");
      return true;
    },
    signUpState: async () => {
      calls.push("state");
      return "open";
    },
    makeAccount: async (email, version) => {
      calls.push(`make ${email} ${version}`);
      clock += 10;
      return "created";
    },
    now: () => clock,
    sleep: async (ms) => {
      calls.push(`sleep ${ms}`);
      clock += ms;
    },
    log: (line) => void logged.push(line),
    ...overrides,
  };
  return { deps, calls, logged, elapsed: () => clock - 1_000 };
}

describe("runSignUp, the order of the checks", () => {
  it("runs the caller, the switch, the bot check, room, then makes the account and holds the reply", async () => {
    const { deps, calls, elapsed } = recording();
    expect(await runSignUp(form(GOOD), deps)).toEqual({ step: "code", email: EMAIL });
    expect(calls).toEqual(["headers", "settings", "bot", "state", `make ${EMAIL} ${VERSION}`, `sleep ${SIGN_UP_HOLD_MS - 10}`]);
    expect(elapsed()).toBe(SIGN_UP_HOLD_MS);
  });

  it.each([
    ["a Bearer header", { ...SAME_ORIGIN, authorization: "Bearer tuckaway_x" }],
    ["no Origin", { host: "app.example.com" }],
    ["another site's Origin", { ...SAME_ORIGIN, origin: "https://evil.example" }],
    ["a cross-site fetch", { ...SAME_ORIGIN, "sec-fetch-site": "cross-site" }],
  ])("refuses %s before anything else is done", async (_name, headers) => {
    const { deps, calls } = recording({}, headers);
    expect(await runSignUp(form(GOOD), deps)).toEqual({ step: "failed" });
    expect(calls).toEqual(["headers"]);
  });

  it("answers closed when the switch is closed, asking nothing and reading nothing of the form", async () => {
    const { deps, calls } = recording({ settings: () => ({ open: false }) });
    const data = form(GOOD);
    const read: string[] = [];
    const original = data.get.bind(data);
    data.get = (name: string) => {
      read.push(name);
      return original(name);
    };
    expect(await runSignUp(data, deps)).toEqual({ step: "refused", reason: "closed" });
    expect(calls).toEqual(["headers"]);
    expect(read).toEqual([]);
  });

  // USE-103: a refusal or a throw is "later" at once, before room and the
  // form, so it says nothing about room or the address.
  it.each([
    ["refuses", async () => false],
    ["throws", async () => Promise.reject(new Error(EMAIL))],
    ["answers something other than true", async () => "yes" as unknown as boolean],
  ])("answers later at once when the bot check %s, asking nothing more and making nothing", async (_name, answer) => {
    const { deps, calls, logged, elapsed } = recording();
    deps.botCheck = async () => {
      calls.push("bot");
      return answer();
    };
    expect(await runSignUp(form(GOOD), deps)).toEqual({ step: "refused", reason: "later" });
    expect(calls).toEqual(["headers", "settings", "bot"]);
    expect(elapsed()).toBe(0);
    for (const line of logged) expect(line).not.toContain("example.com");
  });

  it("gives the bot check the page's token and the request's host name, never the address", async () => {
    const seen: unknown[][] = [];
    const { deps } = recording(
      {
        botCheck: async (...args) => {
          seen.push(args);
          return true;
        },
      },
      { ...SAME_ORIGIN, origin: "https://App.Example.com:8443", host: "app.example.com:8443" },
    );
    await runSignUp(form({ ...GOOD, bot_token: "XXXX.DUMMY.TOKEN.XXXX" }), deps);
    expect(seen).toEqual([["XXXX.DUMMY.TOKEN.XXXX", "app.example.com"]]);
  });

  it("gives the bot check no token when the page sent none", async () => {
    const seen: unknown[][] = [];
    const { deps } = recording({
      botCheck: async (...args) => {
        seen.push(args);
        return false;
      },
    });
    expect(await runSignUp(form(GOOD), deps)).toEqual({ step: "refused", reason: "later" });
    expect(seen).toEqual([[undefined, "app.example.com"]]);
  });

  it("never asks the bot check while sign-ups are closed", async () => {
    const { deps, calls } = recording({ settings: () => ({ open: false }) });
    deps.botCheck = async () => {
      calls.push("bot");
      return true;
    };
    expect(await runSignUp(form({ ...GOOD, bot_token: "t" }), deps)).toEqual({ step: "refused", reason: "closed" });
    expect(calls).not.toContain("bot");
  });

  it("gives the same later answer for a new address and one with an account", async () => {
    const replies = [];
    for (const makeAccount of [async () => "created" as const, async () => "existing" as const]) {
      const { deps } = recording({ makeAccount, botCheck: async () => false });
      replies.push(await runSignUp(form(GOOD), deps));
    }
    expect(replies[1]).toEqual(replies[0]);
  });

  it.each([
    ["full", { step: "refused", reason: "full" }],
    ["closed", { step: "refused", reason: "closed" }],
    ["OPEN", { step: "refused", reason: "closed" }],
    [null, { step: "refused", reason: "closed" }],
    [1, { step: "refused", reason: "closed" }],
  ])("answers sign_up_state's %j as it is, and anything unknown as closed, before the form", async (state, reply) => {
    const { deps, calls } = recording({
      signUpState: async () => {
        calls.push("state");
        return state;
      },
    });
    expect(await runSignUp(form(GOOD), deps)).toEqual(reply);
    expect(calls).toEqual(["headers", "settings", "bot", "state"]);
  });

  it("fails closed when sign_up_state cannot be asked", async () => {
    const { deps, calls, logged } = recording({
      signUpState: async () => {
        calls.push("state");
        throw new Error("network");
      },
    });
    expect(await runSignUp(form(GOOD), deps)).toEqual({ step: "refused", reason: "closed" });
    expect(calls).not.toContain(`make ${EMAIL} ${VERSION}`);
    expect(logged).toEqual(["Sign-up state check failed"]);
  });
});

describe("runSignUp, the form", () => {
  it.each([
    ["no address", { agree: "yes", terms: VERSION }, ["invalid_email"]],
    ["a wrong address", { email: "not an address", agree: "yes", terms: VERSION }, ["invalid_email"]],
    ["no tick", { email: EMAIL, terms: VERSION }, ["must_agree"]],
    ["a tick with another value", { email: EMAIL, agree: "on", terms: VERSION }, ["must_agree"]],
    ["a tick for other terms", { email: EMAIL, agree: "yes", terms: "2026-01-01" }, ["must_agree"]],
    ["a tick with no terms", { email: EMAIL, agree: "yes" }, ["must_agree"]],
    ["neither", { email: "x" }, ["invalid_email", "must_agree"]],
  ])("refuses %s with a form error, and makes no account", async (_name, fields, errors) => {
    const { deps, calls } = recording();
    expect(await runSignUp(form(fields), deps)).toEqual({ step: "form", errors });
    expect(calls.some((call) => call.startsWith("make"))).toBe(false);
  });

  it("sends the address trimmed and in lower case", async () => {
    const { deps, calls } = recording();
    expect(await runSignUp(form({ ...GOOD, email: "  New-Person@Example.COM " }), deps)).toEqual({ step: "code", email: EMAIL });
    expect(calls).toContain(`make ${EMAIL} ${VERSION}`);
  });
});

// Threat 37: the reply and the time it takes are the same for every address.
describe("runSignUp, the same for every address", () => {
  it("gives a new address and one with an account the same reply after the same wait", async () => {
    const made = recording();
    const found = recording({ makeAccount: async () => "existing" });
    const first = await runSignUp(form(GOOD), made.deps);
    const second = await runSignUp(form(GOOD), found.deps);
    expect(second).toEqual(first);
    expect(made.elapsed()).toBe(SIGN_UP_HOLD_MS);
    expect(found.elapsed()).toBe(SIGN_UP_HOLD_MS);
  });

  // A second read of the state after a failure was the last place the reply
  // could differ with the address (QA, 16 Dec 2026). A failure is failed,
  // after the same wait, and the state is asked once only.
  it("answers one fixed failure when making the account failed, after the hold, without asking the state again", async () => {
    const { deps, calls, logged, elapsed } = recording({
      signUpState: async () => {
        calls.push("state");
        return calls.filter((call) => call === "state").length === 1 ? "open" : "full";
      },
      makeAccount: async () => {
        calls.push("make");
        return "failed";
      },
    });
    expect(await runSignUp(form(GOOD), deps)).toEqual({ step: "failed" });
    expect(calls.filter((call) => call === "state" || call === "make")).toEqual(["state", "make"]);
    expect(elapsed()).toBe(SIGN_UP_HOLD_MS);
    expect(logged).toEqual(["Sign-up failed: account"]);
  });

  it("does not wait longer when making the account took longer than the hold, and logs one fixed line", async () => {
    let clock = 0;
    const { deps, calls, logged } = recording({
      now: () => clock,
      makeAccount: async () => {
        clock += SIGN_UP_HOLD_MS + 500;
        return "created";
      },
    });
    expect(await runSignUp(form(GOOD), deps)).toEqual({ step: "code", email: EMAIL });
    expect(calls.some((call) => call.startsWith("sleep"))).toBe(false);
    expect(logged).toEqual(["Sign-up took longer than its hold"]);
  });

  it("never logs the address", async () => {
    const lines: string[] = [];
    for (const outcome of ["created", "existing", "failed"] as const) {
      const { deps, logged } = recording({ makeAccount: async () => outcome });
      await runSignUp(form(GOOD), deps);
      lines.push(...logged);
    }
    const { deps, logged } = recording({
      signUpState: async () => {
        throw new Error(EMAIL);
      },
    });
    await runSignUp(form(GOOD), deps);
    lines.push(...logged);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toMatch(/example\.com|new-person/);
  });
});
