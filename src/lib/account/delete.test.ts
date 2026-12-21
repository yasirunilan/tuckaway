import { describe, expect, it, vi } from "vitest";

import type { CallerRefusal } from "@/lib/auth/caller";

import { runDeleteAccount, type CheckedSession, type DeleteDeps } from "./delete";

// "Delete account" on the server (USE-105). The database side, the
// cross-account tests and the races are in tests/db/delete-account.test.ts.

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const EMAIL = "owner@example.test";
const CODE = "1234567890";
const APP_CODE = "123456";

type Options = {
  refused?: CallerRefusal;
  email?: string | null;
  checked?: "wrong" | "busy" | "failed";
  userId?: string;
  needs?: boolean | null;
  app?: "ok" | "wrong" | "busy" | "failed";
  answers?: { data: unknown; error: { code?: unknown } | null }[];
};

function setup(options: Options = {}) {
  const events: string[] = [];
  const lines: string[] = [];
  const answers = [...(options.answers ?? [{ data: "deleted", error: null }])];
  const session: CheckedSession = {
    userId: options.userId ?? OWNER,
    needsAppCode: async () => (options.needs === undefined ? false : options.needs),
    checkAppCode: async (code) => {
      events.push(`app ${code}`);
      return options.app ?? "ok";
    },
    deleteOwnAccount: async () => {
      events.push("delete");
      return answers.shift() ?? { data: null, error: {} };
    },
    end: async () => void events.push("end"),
  };
  const deps: DeleteDeps = {
    checkCaller: async (owner) => (options.refused ? { refused: options.refused } : owner === OWNER ? { user: { id: OWNER } } : { refused: "account_changed" }),
    sessionEmail: async () => (options.email === undefined ? EMAIL : options.email),
    checkEmailCode: vi.fn(async (email: string, code: string) => {
      events.push(`code ${email} ${code}`);
      return options.checked ? { error: options.checked } : { session };
    }),
    clearThisBrowser: async () => void events.push("clear"),
    markDeleted: async () => void events.push("mark"),
    log: (line) => void lines.push(line),
  };
  return { deps, events, lines };
}

describe("runDeleteAccount", () => {
  it("checks the code for the session's own address, deletes with the session it opens, then clears this browser and marks the done line", async () => {
    const { deps, events, lines } = setup();
    expect(await runDeleteAccount(OWNER, ` 12345 67890​`, undefined, deps)).toEqual({ ok: true });
    expect(events).toEqual([`code ${EMAIL} ${CODE}`, "delete", "clear", "mark"]);
    expect(lines).toEqual(['{"source":"account","event":"delete","outcome":"deleted"}']);
  });

  it.each([
    ["forbidden", "failed"],
    ["signed_out", "signed_out"],
    ["account_changed", "account_changed"],
  ] as const)("a caller refused as %s gets %s, and nothing is sent anywhere", async (refused, error) => {
    const { deps, events } = setup({ refused });
    expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: false, error });
    expect(events).toEqual([]);
  });

  it("refuses the page of another account", async () => {
    const { deps, events } = setup();
    expect(await runDeleteAccount(OTHER, CODE, undefined, deps)).toEqual({ ok: false, error: "account_changed" });
    expect(events).toEqual([]);
  });

  it.each(["", "123456789", "12345678901", "12345abcde", 1234567890, null])("refuses the email code %j before checking it", async (code) => {
    const { deps, events } = setup();
    expect(await runDeleteAccount(OWNER, code, undefined, deps)).toEqual({ ok: false, error: "format" });
    expect(events).toEqual([]);
  });

  it.each(["", "12345", "1234567", "abcdef", 123456])("refuses the app code %j before the email code is used up", async (appCode) => {
    const { deps, events } = setup({ needs: true });
    expect(await runDeleteAccount(OWNER, CODE, appCode, deps)).toEqual({ ok: false, error: "app_format" });
    expect(events).toEqual([]);
  });

  it("fails when the session has no address", async () => {
    const { deps, events } = setup({ email: null });
    expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: false, error: "failed" });
    expect(events).toEqual([]);
  });

  it.each(["wrong", "busy", "failed"] as const)("answers a %s email code as it is, with no session to end", async (checked) => {
    const { deps, events } = setup({ checked });
    expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: false, error: checked });
    expect(events).toEqual([`code ${EMAIL} ${CODE}`]);
  });

  it("ends the new session and fails when it is another account's", async () => {
    const { deps, events } = setup({ userId: OTHER });
    expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: false, error: "failed" });
    expect(events).toEqual([`code ${EMAIL} ${CODE}`, "end"]);
  });

  describe("an account with an authenticator app", () => {
    it("checks the app code on the new session, then deletes", async () => {
      const { deps, events } = setup({ needs: true });
      expect(await runDeleteAccount(OWNER, CODE, ` ${APP_CODE} `, deps)).toEqual({ ok: true });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, `app ${APP_CODE}`, "delete", "clear", "mark"]);
    });

    it.each([
      ["wrong", "app_wrong"],
      ["busy", "app_busy"],
      ["failed", "failed"],
    ] as const)("a %s app code ends the new session and deletes nothing", async (app, error) => {
      const { deps, events } = setup({ needs: true, app });
      expect(await runDeleteAccount(OWNER, CODE, APP_CODE, deps)).toEqual({ ok: false, error });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, `app ${APP_CODE}`, "end"]);
    });

    it("fails, deleting nothing, when the page sent no app code", async () => {
      const { deps, events } = setup({ needs: true });
      expect(await runDeleteAccount(OWNER, CODE, null, deps)).toEqual({ ok: false, error: "failed" });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, "end"]);
    });

    it("fails, deleting nothing, when whether it needs one cannot be read", async () => {
      const { deps, events } = setup({ needs: null });
      expect(await runDeleteAccount(OWNER, CODE, APP_CODE, deps)).toEqual({ ok: false, error: "failed" });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, "end"]);
    });
  });

  describe("the database's answer", () => {
    it.each([
      ["too_old", { data: "too_old", error: null }],
      ["not_found", { data: "not_found", error: null }],
      ["a refused session", { data: null, error: { code: "session_ended" } }],
      ["another error", { data: null, error: { code: "XX000" } }],
    ])("%s: fails, ends the new session, and leaves this browser signed in", async (_name, answer) => {
      const { deps, events, lines } = setup({ answers: [answer] });
      expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: false, error: "failed" });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, "delete", "end"]);
      expect(lines).toEqual(['{"source":"account","event":"delete","outcome":"failed"}']);
    });

    // USE-110: the shared review account, which the database never deletes on
    // its own request. Its own answer, so the page can say why (the
    // architect's addendum, B), with the session step 3 made ended as after
    // every failure from that step on.
    it("review_account: says so, ends the new session, and leaves this browser signed in", async () => {
      const { deps, events, lines } = setup({ answers: [{ data: "review_account", error: null }] });
      expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: false, error: "review_account" });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, "delete", "end"]);
      expect(lines).toEqual(['{"source":"account","event":"delete","outcome":"review_account"}']);
    });

    it.each(["40P01", "40001"])("tries once more after %s (threat 92)", async (code) => {
      const { deps, events } = setup({ answers: [{ data: null, error: { code } }, { data: "deleted", error: null }] });
      expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: true });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, "delete", "delete", "clear", "mark"]);
    });

    it("and only once", async () => {
      const { deps, events } = setup({ answers: [{ data: null, error: { code: "40P01" } }, { data: null, error: { code: "40P01" } }, { data: "deleted", error: null }] });
      expect(await runDeleteAccount(OWNER, CODE, undefined, deps)).toEqual({ ok: false, error: "failed" });
      expect(events).toEqual([`code ${EMAIL} ${CODE}`, "delete", "delete", "end"]);
    });
  });

  it("logs the outcome only: never the account, the address or a code", async () => {
    for (const options of [{}, { checked: "wrong" as const }, { needs: true, app: "wrong" as const }, { answers: [{ data: null, error: { code: "XX000" } }] }]) {
      const { deps, lines } = setup(options);
      await runDeleteAccount(OWNER, CODE, APP_CODE, deps);
      expect(lines).toHaveLength(1);
      expect(Object.keys(JSON.parse(lines[0]))).toEqual(["source", "event", "outcome"]);
      for (const secret of [OWNER, EMAIL, CODE, APP_CODE, "XX000"]) expect(lines[0]).not.toContain(secret);
    }
  });
});
