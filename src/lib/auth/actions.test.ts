import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  signOut: vi.fn(),
  requireUser: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("./session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/supabase/server", () => ({
  createSignedOutClient: () => ({ auth: { signInWithOtp: mocks.signInWithOtp } }),
  createClient: async () => ({ auth: { verifyOtp: mocks.verifyOtp, signOut: mocks.signOut } }),
}));

import { requestCode, signOut, verifyCode } from "./actions";
import { CODE_FORMAT_MESSAGE, CODE_SENT_MESSAGE, INVALID_EMAIL_MESSAGE, WRONG_CODE_MESSAGE } from "./sign-in-state";

const EMAIL = "owner@example.test";
const CODE = "12345678";

function form(fields: Record<string, string | Blob>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.requireUser.mockResolvedValue({ id: "user-1" });
});

afterEach(() => {
  logged.mockRestore();
});

describe("requestCode", () => {
  const request = (email: string) => requestCode({ step: "email" }, form({ email }));

  it("asks for a code without allowing a new account", async () => {
    mocks.signInWithOtp.mockResolvedValue({ data: {}, error: null });
    await request(EMAIL);
    expect(mocks.signInWithOtp).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, options: { shouldCreateUser: false } });
  });

  it("gives the same reply whether the code was sent, the address is unknown, or the limit was hit", async () => {
    mocks.signInWithOtp.mockResolvedValueOnce({ data: {}, error: null });
    const sent = await request(EMAIL);

    mocks.signInWithOtp.mockResolvedValueOnce({ data: {}, error: { code: "otp_disabled", message: "Signups not allowed for otp" } });
    const unknown = await request(EMAIL);

    mocks.signInWithOtp.mockResolvedValueOnce({ data: {}, error: { code: "over_email_send_rate_limit", message: "slow down" } });
    const limited = await request(EMAIL);

    mocks.signInWithOtp.mockRejectedValueOnce(new Error("fetch failed"));
    const down = await request(EMAIL);

    expect(sent).toEqual({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    expect(unknown).toEqual(sent);
    expect(limited).toEqual(sent);
    expect(down).toEqual(sent);
  });

  it("trims and lower-cases the address", async () => {
    mocks.signInWithOtp.mockResolvedValue({ data: {}, error: null });
    const state = await request("  Owner@Example.TEST ");
    expect(state).toMatchObject({ step: "code", email: EMAIL });
    expect(mocks.signInWithOtp.mock.calls[0][0].email).toBe(EMAIL);
  });

  it.each(["", "not-an-address", "a@b", "two@@example.test", `${"a".repeat(250)}@example.test`])(
    "rejects the malformed address %j before calling the sign-in service",
    async (email) => {
      expect(await request(email)).toEqual({ step: "email", error: INVALID_EMAIL_MESSAGE });
      expect(mocks.signInWithOtp).not.toHaveBeenCalled();
    },
  );

  it("rejects a missing or non-text address", async () => {
    expect(await requestCode({ step: "email" }, form({}))).toEqual({ step: "email", error: INVALID_EMAIL_MESSAGE });
    expect(await requestCode({ step: "email" }, form({ email: new Blob(["x"]) }))).toEqual({
      step: "email",
      error: INVALID_EMAIL_MESSAGE,
    });
    expect(mocks.signInWithOtp).not.toHaveBeenCalled();
  });

  it("logs the error code and never the address", async () => {
    mocks.signInWithOtp.mockResolvedValue({ data: {}, error: { code: "otp_disabled", message: `no user ${EMAIL}` } });
    await request(EMAIL);
    const output = JSON.stringify(logged.mock.calls);
    expect(output).toContain("otp_disabled");
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain("example.test");
  });
});

describe("verifyCode", () => {
  const verify = (fields: Record<string, string>) => verifyCode({}, form(fields));

  it.each(["", "   ", "1234567", "123456789", "1234567a", "1234-5678", "１２３４５６７８", "-1234567", "1234567.8"])(
    "never sends the malformed code %j to the sign-in service",
    async (code) => {
      expect(await verify({ email: EMAIL, code })).toEqual({ error: CODE_FORMAT_MESSAGE });
      expect(mocks.verifyOtp).not.toHaveBeenCalled();
    },
  );

  it("never sends anything when the code field is missing", async () => {
    expect(await verify({ email: EMAIL })).toEqual({ error: CODE_FORMAT_MESSAGE });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it.each(["1234 5678", " 12345678 ", "12 34 56 78", "1234\t5678\n"])("ignores spaces in the code %j", async (code) => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: "no" } });
    await verify({ email: EMAIL, code });
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, token: CODE, type: "email" });
  });

  it("never sends a code for a malformed address", async () => {
    expect(await verify({ email: "nope", code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("gives one generic message when the sign-in service refuses the code", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: "Token has expired" } });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, token: CODE, type: "email" });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("gives the same message when the service is unreachable or returns no session", async () => {
    mocks.verifyOtp.mockRejectedValueOnce(new Error("fetch failed"));
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    mocks.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: null });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("never logs the address or the code", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: `${EMAIL} ${CODE}` } });
    await verify({ email: EMAIL, code: CODE });
    const output = JSON.stringify(logged.mock.calls);
    expect(output).toContain("otp_expired");
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(CODE);
  });

  describe("after a correct code", () => {
    beforeEach(() => {
      mocks.verifyOtp.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
    });

    it("goes to the home page by default", async () => {
      await expect(verify({ email: EMAIL, code: CODE })).rejects.toThrow("REDIRECT:/");
      expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/");
    });

    it("goes back to the page the owner first asked for", async () => {
      await expect(verify({ email: EMAIL, code: CODE, next: "/items/1?x=1" })).rejects.toThrow("REDIRECT:/items/1?x=1");
    });

    it.each(["https://evil.example", "//evil.example", "/\\evil.example", "/%2F%2Fevil.example", "/sign-in"])(
      "ignores the unsafe return address %j",
      async (next) => {
        await expect(verify({ email: EMAIL, code: CODE, next })).rejects.toThrow("REDIRECT:/");
        expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/");
      },
    );
  });
});

describe("signOut", () => {
  it("checks the session, ends this browser's session only, and goes to sign-in", async () => {
    mocks.signOut.mockResolvedValue({ error: null });
    await expect(signOut()).rejects.toThrow("REDIRECT:/sign-in");
    expect(mocks.requireUser).toHaveBeenCalledOnce();
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });

  it("does nothing for a visitor who is not signed in", async () => {
    mocks.requireUser.mockRejectedValue(new Error("REDIRECT:/sign-in"));
    await expect(signOut()).rejects.toThrow("REDIRECT:/sign-in");
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
});
