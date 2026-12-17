import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PAGE_ACCOUNT_HEADER, SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { CODE_FORMAT_MESSAGE } from "@/lib/auth/sign-in-state";

import {
  APP_CODE_BUSY_TEXT,
  APP_CODE_FORMAT_TEXT,
  APP_CODE_WRONG_TEXT,
  BUSY_TEXT,
  itemsLine,
  OFFLINE_TEXT,
  runDeleteAccount,
  SEND_PROBLEM_TEXT,
  sendDeleteCode,
  SERVER_ERROR_TEXT,
  SIGNED_OUT_TEXT,
  UNKNOWN_TEXT,
  WRONG_CODE_TEXT,
  type DeleteAccountResult,
  type Fetcher,
  type RunDeleteDeps,
  type SessionCheck,
} from "./delete-state";

const SERVICE = "https://abcdefgh.supabase.co";
// Built from parts, so that no secret scanner mistakes it for a key.
const PUBLISHABLE = ["sb", "publishable", "test"].join("_");
const OWNER = "11111111-1111-4111-8111-111111111111";
const EMAIL = "owner@example.test";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SERVICE);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUBLISHABLE);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the items line", () => {
  it.each([
    [null, "All your items, with their images, notes, titles, tags and summaries."],
    [0, "You have no saved items."],
    [1, "Your 1 item, with its image, note, title, tags and summary."],
    [2, "All 2 of your items, with their images, notes, titles, tags and summaries."],
    [12_345, "All 12,345 of your items, with their images, notes, titles, tags and summaries."],
  ])("for %s items", (count, words) => {
    expect(itemsLine(count)).toBe(words);
  });
});

type Sent = { url: string; init: RequestInit };

/** Answers the session check with `session` and the code request with `otp`. */
function service(session: () => Promise<Response>, otp: () => Promise<Response>): { fetcher: Fetcher; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetcher: async (url, init) => {
      sent.push({ url, init });
      return url === SESSION_CHECK_PATH ? session() : otp();
    },
  };
}

const status = (code: number, body: unknown = {}) => async () => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
const offline = async (): Promise<Response> => {
  throw new TypeError("Failed to fetch");
};

describe("Email me a code", () => {
  it("checks the session with the page's account, then asks the sign-in service for the account's own address, never making an account", async () => {
    const { fetcher, sent } = service(status(200, { owner: OWNER }), status(200));
    expect(await sendDeleteCode(" Owner@Example.test ", OWNER, { fetcher })).toEqual({ sent: true, waitSeconds: 60 });
    expect(sent.map(({ url }) => url)).toEqual([SESSION_CHECK_PATH, `${SERVICE}/auth/v1/otp`]);
    expect(new Headers(sent[0].init.headers).get(PAGE_ACCOUNT_HEADER)).toBe(OWNER);
    expect(sent[1].init.method).toBe("POST");
    expect(JSON.parse(String(sent[1].init.body))).toEqual({ email: EMAIL, create_user: false });
    expect(sent[1].init.credentials).toBe("omit");
    expect(new Headers(sent[1].init.headers).get("apikey")).toBe(PUBLISHABLE);
  });

  it("within the minute, goes on to the code with the seconds the service says are left", async () => {
    const { fetcher } = service(status(200), status(429, { code: 429, error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 42 seconds." }));
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: true, waitSeconds: 42 });
  });

  it.each([
    ["the hour's emails used up", status(429, { error_code: "over_email_send_rate_limit", msg: "Email rate limit exceeded" })],
    ["the address's own limit", status(429, { error_code: "over_request_rate_limit", msg: "Request rate limit reached" })],
    ["a reply that is not JSON", async () => new Response("busy", { status: 429 })],
  ])("is busy for %s", async (_name, otp) => {
    const { fetcher } = service(status(200), otp);
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem: "busy" });
  });

  it.each([
    ["a server error", status(500)],
    ["no account for the address", status(422, { error_code: "otp_disabled" })],
  ])("is a server error for %s", async (_name, otp) => {
    const { fetcher } = service(status(200), otp);
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem: "server_error" });
  });

  it("is offline when the code request never got an answer", async () => {
    const { fetcher } = service(status(200), offline);
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem: "offline" });
  });

  it.each([
    [401, "signed_out"],
    [409, "account_changed"],
    [500, "server_error"],
  ] as const)("sends nothing when the session check answers %s", async (code, problem) => {
    const { fetcher, sent } = service(status(code), status(200));
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem });
    expect(sent).toHaveLength(1);
  });

  it("sends nothing when the session check gets no answer", async () => {
    const { fetcher, sent } = service(offline, status(200));
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem: "offline" });
    expect(sent).toHaveLength(1);
  });

  it("every problem it can show says nothing was deleted", () => {
    for (const text of Object.values(SEND_PROBLEM_TEXT)) expect(text).toMatch(/nothing was deleted/i);
  });
});

describe("Delete account", () => {
  function deps(call: () => Promise<DeleteAccountResult>, check: SessionCheck = "live") {
    const events: string[] = [];
    const run: RunDeleteDeps = {
      call,
      check: async () => {
        events.push("check");
        return check;
      },
      markSignedOut: () => void events.push("markSignedOut"),
      clearImportRecords: async () => void events.push("clearImportRecords"),
      markMaybeDeleted: () => void events.push("markMaybeDeleted"),
      leave: (path) => void events.push(`leave ${path}`),
      now: () => 1,
    };
    return { run, events };
  }

  it("after `ok`: this device's import records go, the marker first, then sign-in loads", async () => {
    const { run, events } = deps(async () => ({ ok: true }));
    expect(await runDeleteAccount(run)).toBe("left");
    expect(events).toEqual(["markSignedOut", "clearImportRecords", "leave /sign-in"]);
  });

  it.each([
    ["format", { place: "code", kind: "error", text: CODE_FORMAT_MESSAGE }],
    ["wrong", { place: "code", kind: "error", text: WRONG_CODE_TEXT }],
    ["busy", { place: "code", kind: "notice", text: BUSY_TEXT }],
    ["app_format", { place: "app_code", kind: "error", text: APP_CODE_FORMAT_TEXT }],
    ["app_wrong", { place: "app_code", kind: "error", text: APP_CODE_WRONG_TEXT }],
    ["app_busy", { place: "app_code", kind: "notice", text: APP_CODE_BUSY_TEXT }],
    ["signed_out", { place: "area", text: SIGNED_OUT_TEXT, signInAgain: true }],
    ["failed", { place: "area", text: SERVER_ERROR_TEXT }],
  ] as const)("`%s` stays on the page, and nothing is cleared", async (error, shown) => {
    const { run, events } = deps(async () => ({ ok: false, error }));
    expect(await runDeleteAccount(run)).toEqual(shown);
    expect(events).toEqual([]);
  });

  it("`account_changed` is the out-of-date notice", async () => {
    const { run, events } = deps(async () => ({ ok: false, error: "account_changed" }));
    expect(await runDeleteAccount(run)).toBe("account_changed");
    expect(events).toEqual([]);
  });

  describe("with no usable answer, the session is asked once", () => {
    const lost = async (): Promise<DeleteAccountResult> => {
      throw new TypeError("Failed to fetch");
    };

    it("still signed in: nothing was deleted", async () => {
      const { run, events } = deps(lost, "live");
      expect(await runDeleteAccount(run)).toEqual({ place: "area", text: OFFLINE_TEXT });
      expect(events).toEqual(["check"]);
    });

    it("signed out: this device is cleared, and sign-in says the account may have been deleted", async () => {
      const { run, events } = deps(lost, "signed_out");
      expect(await runDeleteAccount(run)).toBe("left");
      expect(events).toEqual(["check", "markSignedOut", "clearImportRecords", "markMaybeDeleted", "leave /sign-in"]);
    });

    it("another account: the out-of-date notice", async () => {
      const { run } = deps(lost, "account_changed");
      expect(await runDeleteAccount(run)).toBe("account_changed");
    });

    it.each(["failed", "offline"] as const)("%s: it isn't known, and the page says so", async (check) => {
      const { run, events } = deps(lost, check);
      expect(await runDeleteAccount(run)).toEqual({ place: "area", text: UNKNOWN_TEXT });
      expect(events).toEqual(["check"]);
    });
  });

  it("every failure says the account wasn't deleted, or that it isn't known", () => {
    for (const text of [WRONG_CODE_TEXT, BUSY_TEXT, SERVER_ERROR_TEXT, SIGNED_OUT_TEXT, OFFLINE_TEXT, APP_CODE_WRONG_TEXT, APP_CODE_BUSY_TEXT]) {
      expect(text).toMatch(/your account wasn't deleted\.|nothing was deleted\./i);
    }
    expect(UNKNOWN_TEXT).toContain("it isn't known whether your account was deleted");
  });
});
