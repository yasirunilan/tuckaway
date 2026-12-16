import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CODE_SENT_MESSAGE, INVALID_EMAIL_MESSAGE, WRONG_CODE_MESSAGE } from "@/lib/auth/sign-in-state";

import { SignInForm } from "./sign-in-form";

// A field in error on a simulated page (USE-35): after a refused address or a
// wrong code, focus is back in the field, the field is marked invalid, and it
// is described by the region that holds the error. Whether the outline can
// be seen needs the stylesheet, which these tests do not load: the classes
// are checked in src/components/text-field.test.ts, and the rest by hand.

const auth = vi.hoisted(() => ({ requestCode: vi.fn(), verifyCode: vi.fn() }));
vi.mock("@/lib/auth/request-code", () => ({ requestCode: auth.requestCode }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: auth.verifyCode }));
vi.mock("next/link", () => ({
  default: ({ href, className, children }: { href: string; className?: string; children?: ReactNode }) => createElement("a", { href, className }, children),
}));
// The Google button's font is made by Next.js's compiler, which tests do not run.
vi.mock("next/font/google", () => ({ Google_Sans: () => ({ variable: "google-sans-variable", className: "google-sans" }) }));

const EMAIL = "someone@example.com";

beforeEach(() => {
  auth.requestCode.mockReset();
  auth.verifyCode.mockReset();
});

/** The field is focused, marked invalid, and described by the alert that holds `error`. */
function expectFieldInError(field: HTMLElement, error: string) {
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const note = document.getElementById(field.getAttribute("aria-describedby") ?? "");
  expect(note).not.toBeNull();
  expect(note?.getAttribute("role")).toBe("alert");
  expect(note?.textContent).toBe(error);
}

describe("the sign-in form, a field in error", () => {
  it("puts focus back in the email field after the address is refused", async () => {
    auth.requestCode.mockResolvedValue({ step: "email", error: INVALID_EMAIL_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    const field = screen.getByRole("textbox", { name: "Email" });
    expect(field.hasAttribute("aria-invalid")).toBe(false);

    await user.type(field, "not an address");
    // Pressing the button takes focus away from the field.
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(auth.requestCode).toHaveBeenCalledWith("not an address");
    expectFieldInError(await screen.findByRole("textbox", { name: "Email" }), INVALID_EMAIL_MESSAGE);
  });

  it("puts focus back in the code field after a wrong code", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    auth.verifyCode.mockResolvedValue({ error: WRONG_CODE_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));

    const code = await screen.findByRole("textbox", { name: "10-digit code" });
    await user.type(code, "0123456789");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(WRONG_CODE_MESSAGE)).toBeTruthy();
    expectFieldInError(screen.getByRole("textbox", { name: "10-digit code" }), WRONG_CODE_MESSAGE);
  });
});

// USE-119's design review: the wait counts down as m:ss in tabular figures,
// and only its end is announced.
describe("the sign-in form, waiting to send a new code", () => {
  it("shows 1:00 right after a request, disabled, in tabular figures, and announces nothing yet", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));

    const resend = await screen.findByRole("button", { name: /^Send a new code in \d:\d\d$/ });
    expect(resend.textContent).toMatch(/^Send a new code in (1:00|0:59)$/);
    expect((resend as HTMLButtonElement).disabled).toBe(true);
    expect(resend.className.split(/\s+/)).toContain("tabular-nums");
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

// USE-106: one line leads to the create-account step, only while sign-ups
// are open. It keeps next and never carries the typed address.
describe("the sign-in form, the way to create an account", () => {
  it("is not there while sign-ups are closed, on either step", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    expect(screen.queryByText("New to Tuckaway?")).toBeNull();
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
    expect(screen.getByText("Private by default. Nobody else using Tuckaway can see what you save.")).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByRole("textbox", { name: "10-digit code" });
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
  });

  it("is a link after Send code while they are open, and again on the code step, with next and without the address", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/share?id=x", signUps: true }));
    const link = screen.getByRole("link", { name: "Create an account" });
    expect(link.getAttribute("href")).toBe("/sign-in/create?next=%2Fshare%3Fid%3Dx");
    expect(link.parentElement?.textContent).toBe("New to Tuckaway?Create an account");
    // After Send code in the tab order.
    const send = screen.getByRole("button", { name: "Send code" });
    expect(send.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(send);
    await screen.findByRole("textbox", { name: "10-digit code" });
    const again = screen.getByRole("link", { name: "Create an account" });
    expect(again.getAttribute("href")).toBe("/sign-in/create?next=%2Fshare%3Fid%3Dx");
    expect(again.getAttribute("href")).not.toContain("example");
    const resend = screen.getByRole("button", { name: /^Send a new code/ });
    expect(resend.compareDocumentPosition(again) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
