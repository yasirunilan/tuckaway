import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_BOTH_CODES_TEXT, BUSY_SEND_CODE_TEXT } from "@/lib/auth/busy-words";
import { PAGE_ACCOUNT_HEADER, SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { sessionBusyActionResponse, sessionBusyResponse } from "@/lib/auth/session-busy";
import { CODE_FORMAT_MESSAGE } from "@/lib/auth/sign-in-state";

import {
  APP_CODE_BUSY_TEXT,
  APP_CODE_FORMAT_TEXT,
  APP_CODE_WRONG_TEXT,
  BUSY_TEXT,
  codeParagraph,
  emailCodeSignedInAt,
  emailMeLabel,
  itemsLine,
  OFFLINE_TEXT,
  REVIEW_ACCOUNT_LINE,
  REVIEW_ACCOUNT_TEXT,
  runDeleteAccount,
  SEND_PROBLEM_TEXT,
  sendDeleteCode,
  SERVER_ERROR_TEXT,
  SIGNED_IN_JUST_NOW_TEXT,
  SIGNED_OUT_TEXT,
  signedInJustNow,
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

  it("within the minute, says so with the seconds left, one more than the service says because it rounds down", async () => {
    const { fetcher } = service(status(200), status(429, { code: 429, error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 42 seconds." }));
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: true, waitSeconds: 43, withinMinute: true });
  });

  it.each([
    ["the hour's emails used up", status(429, { error_code: "over_email_send_rate_limit", msg: "Email rate limit exceeded" })],
    ["a reply that is not JSON", async () => new Response("busy", { status: 429 })],
  ])("is busy for %s, read after the address, so the security check's words never replace it", async (_name, otp) => {
    const { fetcher } = service(status(200), otp);
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem: "busy" });
  });

  // USE-103: both refusals the service makes before it reads the address.
  it.each([
    ["the network address's own limit", status(429, { error_code: "over_request_rate_limit", msg: "Request rate limit reached" })],
    ["a failed security check", status(400, { code: 400, error_code: "captcha_failed", msg: "captcha protection: request disallowed (no captcha response)" })],
  ])("is busy, refused before the address, for %s", async (_name, otp) => {
    const { fetcher } = service(status(200), otp);
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher, captchaToken: "a-token" })).toEqual({ sent: false, problem: "busy", beforeAddress: true });
  });

  it.each([
    ["another 400", status(400, { error_code: "validation_failed" })],
    ["a 400 that is not JSON", async () => new Response("bad", { status: 400 })],
  ])("is still a server error for %s", async (_name, otp) => {
    const { fetcher } = service(status(200), otp);
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem: "server_error" });
  });

  it("sends the security check's token in the body when there is one (USE-103), and leaves the key out when there is none", async () => {
    const withToken = service(status(200), status(200));
    await sendDeleteCode(EMAIL, OWNER, { fetcher: withToken.fetcher, captchaToken: "a-token" });
    expect(JSON.parse(String(withToken.sent[1].init.body))).toEqual({ email: EMAIL, create_user: false, gotrue_meta_security: { captcha_token: "a-token" } });

    const without = service(status(200), status(200));
    await sendDeleteCode(EMAIL, OWNER, { fetcher: without.fetcher, captchaToken: undefined });
    expect(JSON.parse(String(without.sent[1].init.body))).not.toHaveProperty("gotrue_meta_security");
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

  // USE-226: B32. A plain 503 from the session check keeps today's server error.
  it("sends nothing, and says Tuckaway is busy, when the session check meets busy", async () => {
    const { fetcher, sent } = service(async () => sessionBusyResponse(), status(200));
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher })).toEqual({ sent: false, problem: "session_busy" });
    expect(sent).toHaveLength(1);
    expect(SEND_PROBLEM_TEXT.session_busy).toBe(BUSY_SEND_CODE_TEXT);
    const plain = service(status(503, { error: "unavailable" }), status(200));
    expect(await sendDeleteCode(EMAIL, OWNER, { fetcher: plain.fetcher })).toEqual({ sent: false, problem: "server_error" });
  });

  it("every problem it can show says nothing was deleted", () => {
    for (const text of Object.values(SEND_PROBLEM_TEXT)) expect(text).toMatch(/nothing was deleted/i);
  });
});

describe("Delete account", () => {
  function deps(call: () => Promise<DeleteAccountResult>, check: SessionCheck = "live", withAppCode = false) {
    const events: string[] = [];
    const run: RunDeleteDeps = {
      call,
      check: async () => {
        events.push("check");
        return check;
      },
      withAppCode,
      markSignedOut: () => void events.push("markSignedOut"),
      clearImportRecords: async () => void events.push("clearImportRecords"),
      emptyKept: async () => void events.push("emptyKept"),
      markMaybeDeleted: () => void events.push("markMaybeDeleted"),
      leave: (path) => void events.push(`leave ${path}`),
      now: () => 1,
    };
    return { run, events };
  }

  it("after `ok`: this device's import records go, the marker first, and what it keeps for the account, then sign-in loads", async () => {
    const { run, events } = deps(async () => ({ ok: true }));
    expect(await runDeleteAccount(run)).toBe("left");
    expect(events).toEqual(["markSignedOut", "clearImportRecords", "emptyKept", "leave /sign-in"]);
  });

  it.each([
    ["format", { place: "code", kind: "error", text: CODE_FORMAT_MESSAGE }],
    ["wrong", { place: "code", kind: "error", text: WRONG_CODE_TEXT }],
    ["busy", { place: "code", kind: "notice", text: BUSY_TEXT }],
    ["app_format", { place: "app_code", kind: "error", text: APP_CODE_FORMAT_TEXT }],
    ["app_wrong", { place: "app_code", kind: "error", text: APP_CODE_WRONG_TEXT, emailCodeUsed: true }],
    ["app_busy", { place: "app_code", kind: "notice", text: APP_CODE_BUSY_TEXT, emailCodeUsed: true }],
    ["signed_out", { place: "area", text: SIGNED_OUT_TEXT, signInAgain: true }],
    // USE-110: the shared review account, told why, and with no other try offered.
    ["review_account", { place: "area", text: REVIEW_ACCOUNT_TEXT, info: true }],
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
      expect(events).toEqual(["check", "markSignedOut", "clearImportRecords", "emptyKept", "markMaybeDeleted", "leave /sign-in"]);
    });

    it("another account: the out-of-date notice", async () => {
      const { run } = deps(lost, "account_changed");
      expect(await runDeleteAccount(run)).toBe("account_changed");
    });

    // USE-226: a check that meets busy can't say either, so it isn't known (arch194's answer).
    it.each(["failed", "offline", "session_busy"] as const)("%s: it isn't known, and the page says so", async (check) => {
      const { run, events } = deps(lost, check);
      expect(await runDeleteAccount(run)).toEqual({ place: "area", text: UNKNOWN_TEXT });
      expect(events).toEqual(["check"]);
    });
  });

  // USE-226: the proxy's busy answer to the action, which Next.js's action
  // client rejects with an Error whose message is its body. Nothing ran.
  describe("on the busy answer, nothing is asked or cleared", () => {
    const busy = async (): Promise<DeleteAccountResult> => {
      throw new Error(await sessionBusyActionResponse().text());
    };

    it("with the email code: the code field's busy notice, word for word, without asking the session check", async () => {
      const { run, events } = deps(busy, "signed_out");
      expect(await runDeleteAccount(run)).toEqual({ place: "code", kind: "notice", text: BUSY_TEXT });
      expect(events).toEqual([]);
    });

    it("with both codes: B33 in the app code's place, and the email code is not marked used", async () => {
      const { run, events } = deps(busy, "signed_out", true);
      expect(await runDeleteAccount(run)).toEqual({ place: "app_code", kind: "notice", text: BUSY_BOTH_CODES_TEXT });
      expect(events).toEqual([]);
    });

    it("a plain 503 is no usable answer, as before: the session is asked", async () => {
      const plain = async (): Promise<DeleteAccountResult> => {
        throw new Error("An unexpected response was received from the server.");
      };
      const { run, events } = deps(plain, "live", true);
      expect(await runDeleteAccount(run)).toEqual({ place: "area", text: OFFLINE_TEXT });
      expect(events).toEqual(["check"]);
    });
  });

  it("every failure says the account wasn't deleted, or that it isn't known", () => {
    for (const text of [WRONG_CODE_TEXT, BUSY_TEXT, SERVER_ERROR_TEXT, SIGNED_OUT_TEXT, OFFLINE_TEXT, APP_CODE_WRONG_TEXT, APP_CODE_BUSY_TEXT, SIGNED_IN_JUST_NOW_TEXT, REVIEW_ACCOUNT_TEXT, BUSY_BOTH_CODES_TEXT]) {
      expect(text).toMatch(/your account wasn't deleted\.|nothing was deleted\./i);
    }
    expect(UNKNOWN_TEXT).toContain("it isn't known whether your account was deleted");
  });
});

describe("the review account's words (USE-110, approved by the owner on 20 December 2026)", () => {
  it("are exactly these", () => {
    expect(REVIEW_ACCOUNT_LINE).toBe("This shared review account can't be deleted. With any other account, you can delete it here.");
    expect(REVIEW_ACCOUNT_TEXT).toBe("Couldn't delete your account: this shared review account can't be deleted. Nothing was deleted.");
  });
});

describe("the designer's words (USE-105 review, 17 December 2026)", () => {
  it("say why a new code is needed after a wrong or busy app code, with curly quotes", () => {
    expect(APP_CODE_WRONG_TEXT).toBe(
      "That app code is wrong or has expired. Your account wasn't deleted. The code from your email has now been used, so choose \u201cSend a new code\u201d, then enter the new email code and the code your app shows now.",
    );
    expect(APP_CODE_BUSY_TEXT).toBe(
      "Sign-in is busy right now, so your app code wasn't checked. Your account wasn't deleted. The code from your email has now been used. Wait a few minutes, choose \u201cSend a new code\u201d, then enter the new email code and the code your app shows now.",
    );
  });

  it("name the email in view 2's paragraph, and ask for both codes with the authenticator app", () => {
    const text = (app: boolean) => `${codeParagraph(app).before}${EMAIL}${codeParagraph(app).after}`;
    expect(text(false)).toBe(`We sent a 10-digit code to ${EMAIL}, in an email called \u201cYour Tuckaway sign-in code\u201d. It works for 10 minutes. Enter it to delete your account and everything in it.`);
    expect(text(true)).toBe(
      `We sent a 10-digit code to ${EMAIL}, in an email called \u201cYour Tuckaway sign-in code\u201d. It works for 10 minutes. Enter it, and the code your authenticator app shows now, to delete your account and everything in it.`,
    );
  });
});

describe("Email me a code within a minute of an email-code sign-in", () => {
  it("reads the email code's sign-in time from the amr claim, and nothing else", () => {
    expect(emailCodeSignedInAt([{ method: "otp", timestamp: 1_800_000_000 }])).toBe(1_800_000_000_000);
    // The app code comes later; the email code's time is the sign-in.
    expect(emailCodeSignedInAt([{ method: "totp", timestamp: 1_800_000_030 }, { method: "otp", timestamp: 1_800_000_000 }])).toBe(1_800_000_000_000);
    for (const amr of [[{ method: "oauth", timestamp: 1_800_000_000 }], [{ method: "otp", timestamp: "1800000000" }], [{ method: "otp" }], "otp", null, undefined, [null, 1]]) {
      expect(emailCodeSignedInAt(amr), JSON.stringify(amr)).toBeNull();
    }
  });

  it("is just now for less than 60 seconds, counting the server's age and the time since the page loaded", () => {
    expect(signedInJustNow(10_000, 0)).toBe(true);
    expect(signedInJustNow(10_000, 49_999)).toBe(true);
    expect(signedInJustNow(10_000, 50_000)).toBe(false);
    expect(signedInJustNow(61_000, 0)).toBe(false);
    // A Google sign-in, or a token that does not say.
    expect(signedInJustNow(null, 0)).toBe(false);
    // A browser clock that went backwards adds nothing.
    expect(signedInJustNow(10_000, -100_000)).toBe(true);
  });

  it("counts down on the button as m:ss, then reads Email me a code", () => {
    expect(emailMeLabel(48)).toBe("Email me a code in 0:48");
    expect(emailMeLabel(60)).toBe("Email me a code in 1:00");
    expect(emailMeLabel(5)).toBe("Email me a code in 0:05");
    expect(emailMeLabel(0)).toBe("Email me a code");
  });

  it("says why there is a wait, in the designer's words", () => {
    expect(SIGNED_IN_JUST_NOW_TEXT).toBe(
      "You signed in with a code from your email less than a minute ago, and a code works only once. You can ask for a new one when the wait ends. Nothing was deleted.",
    );
  });
});
