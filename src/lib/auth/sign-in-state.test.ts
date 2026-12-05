import { describe, expect, it } from "vitest";

import { codeStepView, WRONG_CODE_MESSAGE } from "./sign-in-state";

describe("codeStepView", () => {
  const first = 1000;
  const second = 2000;

  it("starts empty", () => {
    expect(codeStepView(first, { requestId: 0, code: "" }, { requestId: 0 })).toEqual({ code: "", error: undefined });
  });

  it("keeps the code and its error while the same code request is current", () => {
    const view = codeStepView(first, { requestId: first, code: "12345678" }, { requestId: first, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "12345678", error: WRONG_CODE_MESSAGE });
  });

  it("empties the field and removes the error when a new code has been requested", () => {
    const view = codeStepView(second, { requestId: first, code: "12345678" }, { requestId: first, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "", error: undefined });
  });

  it("shows what is typed for the new code without bringing the old error back", () => {
    const view = codeStepView(second, { requestId: second, code: "8765" }, { requestId: first, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "8765", error: undefined });
  });

  it("shows a new error for the new code", () => {
    const view = codeStepView(second, { requestId: second, code: "87654321" }, { requestId: second, error: WRONG_CODE_MESSAGE });
    expect(view).toEqual({ code: "87654321", error: WRONG_CODE_MESSAGE });
  });
});
