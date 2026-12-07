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
});

// The designer's words, which must not be approximated (docs/DESIGN.md,
// "Sign-in codes that can't be used against you").
describe("the code step's words", () => {
  it("says where the code is, and not that one was just sent", () => {
    expect(CODE_SENT_MESSAGE).toBe(
      "If this address has an account, you'll find a code in your email. A code works for 60 minutes, and no new one is sent while an earlier one still works. Try the newest code you have first, then any that arrived at the same time.",
    );
  });

  it("says the busy check was not a verdict on the code", () => {
    expect(SIGN_IN_BUSY_MESSAGE).toBe("Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again.");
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
  it("is the service's whole interval, 60 minutes", () => {
    expect(RESEND_WAIT_SECONDS).toBe(3600);
  });

  it("counts down in whole minutes, rounded up: 60 for the first minute and 1 for the last", () => {
    expect(resendLabel(3600)).toBe("Send a new code in 60 minutes");
    expect(resendLabel(3541)).toBe("Send a new code in 60 minutes");
    expect(resendLabel(3540)).toBe("Send a new code in 59 minutes");
    expect(resendLabel(1800)).toBe("Send a new code in 30 minutes");
    expect(resendLabel(121)).toBe("Send a new code in 3 minutes");
    expect(resendLabel(120)).toBe("Send a new code in 2 minutes");
    expect(resendLabel(61)).toBe("Send a new code in 2 minutes");
    expect(resendLabel(60)).toBe("Send a new code in 1 minute");
    expect(resendLabel(1)).toBe("Send a new code in 1 minute");
  });

  it("offers a new code once the wait is over", () => {
    expect(resendLabel(0)).toBe("Send a new code");
    expect(resendLabel(-5)).toBe("Send a new code");
  });

  it("shows each number for one minute, from 60 down to 1", () => {
    const shown = new Map<string, number>();
    for (let left = RESEND_WAIT_SECONDS; left > 0; left -= 1) shown.set(resendLabel(left), (shown.get(resendLabel(left)) ?? 0) + 1);
    expect(shown.size).toBe(60);
    expect([...shown.values()].every((seconds) => seconds === 60)).toBe(true);
  });
});
