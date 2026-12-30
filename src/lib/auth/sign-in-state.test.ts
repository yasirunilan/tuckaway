import { describe, expect, it } from "vitest";

import {
  CODE_FORMAT_MESSAGE,
  CODE_LENGTH,
  CODE_SENT_MESSAGE,
  codeSchema,
  codeStepView,
  removeCodeSpacing,
  RESEND_WAIT_SECONDS,
  resendLabel,
  SIGN_IN_BUSY_MESSAGE,
  WRONG_CODE_MESSAGE,
} from "./sign-in-state";

describe("codeStepView", () => {
  const first = 1000;
  const second = 2000;

  it("starts empty", () => {
    expect(codeStepView(first, { requestId: 0, code: "" }, { requestId: 0 })).toEqual({ code: "", error: undefined });
  });

  it("keeps the code and its error while the same code request is current", () => {
    const view = codeStepView(first, { requestId: first, code: "1234567890" }, { requestId: first, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "1234567890", error: WRONG_CODE_MESSAGE });
  });

  it("empties the field and removes the error when a new code has been requested", () => {
    const view = codeStepView(second, { requestId: first, code: "1234567890" }, { requestId: first, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "", error: undefined });
  });

  it("shows what is typed for the new code without bringing the old error back", () => {
    const view = codeStepView(second, { requestId: second, code: "8765" }, { requestId: first, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "8765", error: undefined });
  });

  it("shows a new error for the new code", () => {
    const view = codeStepView(second, { requestId: second, code: "0987654321" }, { requestId: second, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "0987654321", error: WRONG_CODE_MESSAGE });
  });

  it("keeps the busy notice, and the code, while the same code request is current", () => {
    const view = codeStepView(first, { requestId: first, code: "1234567890" }, { requestId: first, notice: SIGN_IN_BUSY_MESSAGE });
    expect(view).toEqual({ code: "1234567890", notice: SIGN_IN_BUSY_MESSAGE });
    expect(view.error).toBeUndefined();
  });

  it("keeps info, such as no room for a new account, only while the same code request is current", () => {
    const info = "Tuckaway couldn't sign you in just now.";
    expect(codeStepView(first, { requestId: first, code: "1234567890" }, { requestId: first, info })).toEqual({ code: "1234567890", info });
    expect(codeStepView(second, { requestId: first, code: "1234567890" }, { requestId: first, info })).toEqual({ code: "" });
  });

  it("removes the busy notice when a new code has been requested", () => {
    const view = codeStepView(second, { requestId: first, code: "1234567890" }, { requestId: first, notice: SIGN_IN_BUSY_MESSAGE });
    expect(view).toEqual({ code: "", error: undefined, notice: undefined });
  });
});

describe("the code field's rule", () => {
  it("drops spaces, line breaks and invisible characters, typed or pasted", () => {
    expect(removeCodeSpacing(" 12345 67890\n")).toBe("1234567890");
    expect(removeCodeSpacing("\t12345 67890\r\n")).toBe("1234567890");
    // Zero-width space, non-joiner, joiner, word joiner, byte-order mark, soft hyphen, direction marks.
    expect(removeCodeSpacing("​12‌34‍56⁠78﻿9­0‎‏")).toBe("1234567890");
  });

  it("keeps everything else, so the format error can say what is wrong", () => {
    expect(removeCodeSpacing("12345-67890")).toBe("12345-67890");
    expect(removeCodeSpacing("１２３")).toBe("１２３");
    expect(removeCodeSpacing("abc")).toBe("abc");
  });

  it("never adds anything: no grouping, and no limit on length", () => {
    const long = "1".repeat(40);
    expect(removeCodeSpacing(long)).toBe(long);
  });

  it("is the same rule the server checks with", () => {
    expect(codeSchema.safeParse(" 12345​67890 ").data).toBe("1234567890");
    expect(codeSchema.safeParse("123456789").success).toBe(false);
    expect(codeSchema.safeParse("12345678901").success).toBe(false);
    expect(CODE_LENGTH).toBe(10);
  });

  // USE-170: the email prints a zero-width non-joiner between every two digits,
  // so a copy of the code holds them. Made-up digits.
  it("accepts a code copied from the email, with its separators", () => {
    const copied = "1234567890".split("").join("‌");
    expect(copied).toHaveLength(19);
    expect(codeSchema.safeParse(copied).data).toBe("1234567890");
  });
});

// The designer's words, which must not be approximated (docs/DESIGN.md,
// "Sign-in codes that can't be used against you").
describe("the code step's words", () => {
  it("says where the code is, and not that one was just sent", () => {
    expect(CODE_SENT_MESSAGE).toBe(
      "If this address has an account, you'll find a code in your email. A code works for 10 minutes, and a new code replaces the one before it. Try the newest code you have first, then any that arrived at the same time.",
    );
  });

  it("says the busy check was not a verdict on the code", () => {
    expect(SIGN_IN_BUSY_MESSAGE).toBe("Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again. If it has expired by then, choose “Send a new code”.");
  });

  it("asks for 10 digits", () => {
    expect(CODE_FORMAT_MESSAGE).toBe("Enter the 10-digit code from the email.");
  });

  it("never suggests that someone else asked for a code", () => {
    for (const words of [CODE_SENT_MESSAGE, SIGN_IN_BUSY_MESSAGE, CODE_FORMAT_MESSAGE, WRONG_CODE_MESSAGE]) {
      expect(words).not.toMatch(/someone|somebody|another|else|stranger|attack/i);
    }
  });
});

describe("the wait before another code", () => {
  it("is the service's whole interval, 60 seconds", () => {
    expect(RESEND_WAIT_SECONDS).toBe(60);
  });

  // The design review of USE-119: m:ss, never "seconds" in words, never rounded to minutes.
  it("counts down as m:ss, from 1:00 right after a request to 0:01", () => {
    expect(resendLabel(60)).toBe("Send a new code in 1:00");
    expect(resendLabel(59)).toBe("Send a new code in 0:59");
    expect(resendLabel(10)).toBe("Send a new code in 0:10");
    expect(resendLabel(9)).toBe("Send a new code in 0:09");
    expect(resendLabel(1)).toBe("Send a new code in 0:01");
  });

  // The wait may be longer than a minute, up to a code's 10 minutes (config.test.ts).
  it("writes whole minutes before the two-digit seconds for a longer wait", () => {
    expect(resendLabel(600)).toBe("Send a new code in 10:00");
    expect(resendLabel(61)).toBe("Send a new code in 1:01");
  });

  it("rounds a part of a second up, so it never shows 0:00 while still waiting", () => {
    expect(resendLabel(0.2)).toBe("Send a new code in 0:01");
    expect(resendLabel(59.5)).toBe("Send a new code in 1:00");
  });

  it("offers a new code once the wait is over", () => {
    expect(resendLabel(0)).toBe("Send a new code");
    expect(resendLabel(-5)).toBe("Send a new code");
  });

  it("shows each second of the wait once, from 1:00 down to 0:01", () => {
    const shown: string[] = [];
    for (let left = RESEND_WAIT_SECONDS; left > 0; left -= 1) shown.push(resendLabel(left));
    expect(new Set(shown).size).toBe(60);
    expect(shown[0]).toBe("Send a new code in 1:00");
    expect(shown.at(-1)).toBe("Send a new code in 0:01");
  });
});

describe("codeStepView and a stopped account (USE-116)", () => {
  it("carries the refusal for the current code only, apart from an error", () => {
    const refusal = "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway.";
    const view = codeStepView(1, { requestId: 1, code: "1234567890" }, { requestId: 1, refusal });
    expect(view).toEqual({ code: "1234567890", error: undefined, notice: undefined, refusal });
    expect(codeStepView(2, { requestId: 1, code: "1234567890" }, { requestId: 1, refusal }).refusal).toBeUndefined();
  });
});
