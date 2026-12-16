import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NO_ROOM_AT_CODE_MESSAGE } from "@/lib/auth/sign-up-state";

import { CodeStep } from "./code-step";

// The code step itself, on a simulated page. The sign-in and create-account
// forms reach these answers only through it, so each is checked here once:
// the answer reaches the field's note, which describes the field and is an
// alert, and focus goes to the button, since nothing typed needs changing.

const auth = vi.hoisted(() => ({ verifyCode: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: auth.verifyCode }));

const BUSY = "Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again.";
const STOPPED = "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway.";

beforeEach(() => {
  auth.verifyCode.mockReset();
});

describe("the code step, an answer that is no verdict on the code", () => {
  // USE-106: `info` is the no-room answer, drawn with the info icon (the
  // designer, 16 December 2026). `refusal` is USE-116's, `notice` USE-31's.
  it.each([
    ["info", NO_ROOM_AT_CODE_MESSAGE],
    ["refusal", STOPPED],
    ["notice", BUSY],
  ])("shows %s under the field, announced, with the field left valid and focus on Continue", async (kind, words) => {
    auth.verifyCode.mockResolvedValue({ [kind]: words });
    const user = userEvent.setup();
    render(
      createElement(CodeStep, {
        email: "someone@example.com",
        receivedAt: 1,
        next: "",
        message: "Look in your email for a code from Tuckaway.",
        submitLabel: "Continue",
        busyLabel: "Checking…",
        onChange: () => {},
        resendAction: () => {},
        resending: false,
      }),
    );

    await user.type(screen.getByRole("textbox", { name: "10-digit code" }), "0123456789");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(words)).toBeTruthy();

    const field = screen.getByRole("textbox", { name: "10-digit code" });
    const note = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    expect(note?.textContent).toBe(words);
    expect(note?.getAttribute("role")).toBe("alert");
    expect(note?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Continue" }));
  });
});
