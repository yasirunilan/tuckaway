import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestCode, type Fetcher } from "./request-code";
import { CODE_SENT_MESSAGE, INVALID_EMAIL_MESSAGE, REQUEST_FAILED_MESSAGE } from "./sign-in-state";

// The browser asks the sign-in service for a code itself (USE-31, threat 145).
// These tests hold what it sends, and that nothing in the reply changes what
// the screen says.

const SERVICE = "https://abcdefgh.supabase.co";
// Built from parts, so that no secret scanner mistakes it for a key.
const PUBLISHABLE = ["sb", "publishable", "test"].join("_");
const EMAIL = "owner@example.test";
const CODE_STEP = { step: "code", email: EMAIL, message: CODE_SENT_MESSAGE };

type Sent = { url: string; init: RequestInit };

/** A fetcher that records what it was asked and answers with `reply`. */
function answering(reply: () => Promise<Response>): { fetcher: Fetcher; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetcher: async (url, init) => {
      sent.push({ url, init });
      return reply();
    },
  };
}

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SERVICE);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUBLISHABLE);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("requestCode", () => {
  it("posts the address to the sign-in service's code call, with the publishable key and no credentials", async () => {
    const { fetcher, sent } = answering(json(200, {}));
    expect(await requestCode(EMAIL, { fetcher })).toEqual(CODE_STEP);

    expect(sent).toHaveLength(1);
    const [{ url, init }] = sent;
    expect(url).toBe(`${SERVICE}/auth/v1/otp`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ apikey: PUBLISHABLE, "content-type": "application/json" });
    // Never makes an account: the service's default would.
    expect(JSON.parse(init.body as string)).toEqual({ email: EMAIL, create_user: false });
    expect(init.credentials).toBe("omit");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends no cookie, no session and no Authorization header", async () => {
    const { fetcher, sent } = answering(json(200, {}));
    await requestCode(EMAIL, { fetcher });
    const names = Object.keys(sent[0].init.headers as Record<string, string>).map((name) => name.toLowerCase());
    expect(names).not.toContain("authorization");
    expect(names).not.toContain("cookie");
    expect(sent[0].init.credentials).toBe("omit");
  });

  it("does not double the slash when the setting ends with one", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `${SERVICE}/`);
    const { fetcher, sent } = answering(json(200, {}));
    await requestCode(EMAIL, { fetcher });
    expect(sent[0].url).toBe(`${SERVICE}/auth/v1/otp`);
  });

  it("trims and lower-cases the address before it is sent and shown", async () => {
    const { fetcher, sent } = answering(json(200, {}));
    expect(await requestCode("  Owner@Example.TEST ", { fetcher })).toEqual(CODE_STEP);
    expect(JSON.parse(sent[0].init.body as string).email).toBe(EMAIL);
  });

  it.each(["", "   ", "not-an-address", "a@b", "two@@example.test", `${"a".repeat(250)}@example.test`])(
    "sends nothing for the malformed address %j",
    async (email) => {
      const { fetcher, sent } = answering(json(200, {}));
      expect(await requestCode(email, { fetcher })).toEqual({ step: "email", error: INVALID_EMAIL_MESSAGE });
      expect(sent).toEqual([]);
    },
  );

  it.each([null, undefined, 42, new Blob(["owner@example.test"])])("sends nothing for an address that is not text (%s)", async (email) => {
    const { fetcher, sent } = answering(json(200, {}));
    expect(await requestCode(email, { fetcher })).toEqual({ step: "email", error: INVALID_EMAIL_MESSAGE });
    expect(sent).toEqual([]);
  });

  // Sent, already live, no such account, too many requests, any other
  // refusal: one screen for all, so it reveals neither the account nor
  // whether an email went out (threat 37).
  it.each([
    [200, {}],
    [400, { code: 400, error_code: "validation_failed", msg: "Unable to validate email address: invalid format" }],
    [422, { code: 422, error_code: "otp_disabled", msg: "Signups not allowed for otp" }],
    [429, { code: 429, error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 1799 seconds." }],
    [429, { code: 429, error_code: "over_request_rate_limit", msg: "Request rate limit reached" }],
    [429, { code: 429, error_code: "over_email_rate_limit", msg: "Email rate limit exceeded" }],
    [500, { code: 500, error_code: "unexpected_failure", msg: "Error sending magic link email" }],
    [502, "Bad gateway"],
  ])("gives the same code step whatever the service answers (%i)", async (status, body) => {
    const { fetcher } = answering(json(status, body));
    expect(await requestCode(EMAIL, { fetcher })).toEqual(CODE_STEP);
  });

  it("reads nothing from the reply: a body that names the account changes nothing", async () => {
    const body = { user: { id: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d", email: EMAIL }, message: "An account exists for this address" };
    const reply = new Response(JSON.stringify(body), { status: 200 });
    const read = vi.spyOn(reply, "json");
    const readText = vi.spyOn(reply, "text");
    const state = await requestCode(EMAIL, { fetcher: async () => reply });
    expect(state).toEqual(CODE_STEP);
    expect(JSON.stringify(state)).not.toContain("a1b2c3d4");
    expect(read).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
    expect(reply.bodyUsed).toBe(false);
  });

  it("stays on the email step when the request never reached the service", async () => {
    const state = await requestCode(EMAIL, {
      fetcher: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    expect(state).toEqual({ step: "email", error: REQUEST_FAILED_MESSAGE });
  });

  it("gives up when the service does not answer in time", async () => {
    // Answers only when the request is called off.
    const never: Fetcher = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    expect(await requestCode(EMAIL, { fetcher: never, timeoutMs: 20 })).toEqual({ step: "email", error: REQUEST_FAILED_MESSAGE });
  });

  it("stays on the email step, sending nothing, when the app was built without the service's address", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const { fetcher, sent } = answering(json(200, {}));
    expect(await requestCode(EMAIL, { fetcher })).toEqual({ step: "email", error: REQUEST_FAILED_MESSAGE });
    expect(sent).toEqual([]);
  });
});
