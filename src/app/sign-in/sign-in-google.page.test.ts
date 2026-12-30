import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CODE_SENT_MESSAGE } from "@/lib/auth/sign-in-state";
import { clearThisDevice } from "@/lib/share/sign-in-settle";

import { SignInForm } from "./sign-in-form";

// "Continue with Google" on the sign-in page (USE-119), on a simulated page:
// docs/DESIGN.md "Continue with Google". The look (Google's colours, the
// font, sizes) needs the stylesheet, which these tests do not load; it is
// checked by hand and in the design review.

const auth = vi.hoisted(() => ({ requestCode: vi.fn(), verifyCode: vi.fn(), notice: null as string | null }));
vi.mock("@/lib/auth/request-code", () => ({ requestCode: auth.requestCode }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: auth.verifyCode }));
vi.mock("@/lib/auth/ended-marker", () => ({ signInNoticeOnce: () => auth.notice }));
// The font is made by Next.js's compiler, which tests do not run.
vi.mock("next/font/google", () => ({ Google_Sans: () => ({ variable: "google-sans-variable", className: "google-sans" }) }));

beforeEach(() => {
  auth.requestCode.mockReset();
  auth.verifyCode.mockReset();
  auth.notice = null;
});

const LABEL = "Continue with Google";

describe("the Google button", () => {
  it("is not there when the deployment has Google off, and neither is the or line", () => {
    render(createElement(SignInForm, { next: "/" }));
    expect(screen.queryByRole("link", { name: LABEL })).toBeNull();
    expect(screen.queryByText("or")).toBeNull();
  });

  it("is a link to /sign-in/google, under an or line whose hairlines are hidden, with the G as decoration", () => {
    render(createElement(SignInForm, { next: "", google: true }));
    const link = screen.getByRole("link", { name: LABEL });
    expect(link.getAttribute("href")).toBe("/sign-in/google");
    expect(link.textContent).toBe(LABEL);
    // After "Send code", which belongs to the email form but sits below the
    // security check's slot, outside the form (USE-103).
    const send = screen.getByRole("button", { name: "Send code" }) as HTMLButtonElement;
    expect(send.type).toBe("submit");
    expect(send.form).toBe(screen.getByRole("textbox", { name: "Email" }).closest("form"));
    expect(send.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const image = link.querySelector("img");
    expect(image?.getAttribute("alt")).toBe("");
    expect(image?.getAttribute("src")).toBe("/google-g-light.png");
    expect(link.querySelector("source")?.getAttribute("srcset")).toBe("/google-g-dark.png");
    expect(link.querySelector("source")?.getAttribute("media")).toBe("(prefers-color-scheme: dark)");
    const or = screen.getByText("or");
    const hairlines = [...(or.parentElement?.children ?? [])].filter((child) => child !== or);
    expect(hairlines).toHaveLength(2);
    for (const line of hairlines) expect(line.getAttribute("aria-hidden")).toBe("true");
  });

  it("carries the page's next", () => {
    render(createElement(SignInForm, { next: "/share?id=x", google: true }));
    expect(screen.getByRole("link", { name: LABEL }).getAttribute("href")).toBe("/sign-in/google?next=%2Fshare%3Fid%3Dx");
  });

  it("comes after the email field and Send code in the tab order", async () => {
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", google: true }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Email" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send code" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: LABEL }));
  });

  it("is not on the code step", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: "someone@example.com", message: CODE_SENT_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", google: true }));
    await user.type(screen.getByRole("textbox", { name: "Email" }), "someone@example.com");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByRole("textbox", { name: "10-digit code" });
    expect(screen.queryByRole("link", { name: LABEL })).toBeNull();
  });
});

// USE-389: the page clears this device after a sign-out, about 2 seconds at
// most, and a press that left before that would leave it undone.
describe("a press while the page clears this device", () => {
  const assigned = () => vi.spyOn(window.location, "assign").mockImplementation(() => {});
  /** Starts a clearing; the function it returns finishes it. */
  function clearing() {
    let finish = () => {};
    clearThisDevice(() => new Promise((resolve) => (finish = resolve)));
    return () => finish();
  }

  it("waits until it is done, however often it is pressed, and is then followed once", async () => {
    const assign = assigned();
    const finish = clearing();
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/settings", google: true }));
    const link = screen.getByRole("link", { name: LABEL });
    const presses: boolean[] = [];
    // Bubbles up after the page's own handler.
    document.addEventListener("click", (event) => presses.push(event.defaultPrevented), { once: true });
    await user.click(link);
    await user.click(link);
    expect(presses).toEqual([true]);
    expect(assign).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(assign).toHaveBeenCalled());
    expect(assign.mock.calls).toEqual([[`${window.location.origin}/sign-in/google?next=%2Fsettings`]]);
  });

  it("is left alone once that is done, and when it opens a new tab: the browser follows the link", async () => {
    const assign = assigned();
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", google: true }));
    const link = screen.getByRole("link", { name: LABEL });
    const presses: boolean[] = [];
    const seen = (event: Event) => presses.push(event.defaultPrevented);
    document.addEventListener("click", seen);
    await user.click(link);
    const finish = clearing();
    await user.keyboard("{Meta>}");
    await user.click(link);
    await user.keyboard("{/Meta}{Control>}");
    await user.click(link);
    await user.keyboard("{/Control}");
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.removeEventListener("click", seen);
    expect(presses).toEqual([false, false, false]);
    expect(assign).not.toHaveBeenCalled();
  });

  it("that the start step sent back finds the button focused, with a link that goes through, and no line", () => {
    render(createElement(SignInForm, { next: "/settings", google: true, googleAgain: true }));
    const link = screen.getByRole("link", { name: LABEL });
    expect(link.getAttribute("href")).toBe("/sign-in/google?next=%2Fsettings&google=again");
    expect(document.activeElement).toBe(link);
    expect(screen.getAllByRole("status")[0].textContent).toBe("");
  });
});

describe("the line after Google", () => {
  it.each([
    ["failed", "Google sign-in didn't work.It works only with a Gmail or Google Workspace address that already has a Tuckaway account. Try again, or sign in with an email code."],
    ["no_account", "No Tuckaway account uses this Google address.Try a different Google account, or sign in with an email code to the address your account uses."],
    ["cancelled", "Google sign-in was cancelled."],
    // USE-116; since USE-265 also from the ended marker's stopped value (sign-in-stopped.page.test.ts).
    ["stopped", "This account can't sign in.If you think this is a mistake, ask whoever runs this Tuckaway."],
  ])("%s is drawn into the polite status region, and focus is not moved", async (notice, text) => {
    auth.notice = notice;
    render(createElement(SignInForm, { next: "/", google: true }));
    const status = screen.getAllByRole("status")[0];
    expect(status.textContent).toBe(text);
    expect(document.activeElement).toBe(document.body);
  });

  it("goes when Continue with Google is pressed", async () => {
    auth.notice = "failed";
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", google: true }));
    const status = screen.getAllByRole("status")[0];
    expect(within(status).getByText("Google sign-in didn't work.")).toBeTruthy();
    // happy-dom does not follow the link (tests/page-setup.ts); the press is what counts.
    await user.click(screen.getByRole("link", { name: LABEL }));
    expect(status.textContent).toBe("");
  });

  it("goes when Send code is pressed", async () => {
    auth.notice = "cancelled";
    auth.requestCode.mockResolvedValue({ step: "email", error: "x" });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", google: true }));
    const status = screen.getAllByRole("status")[0];
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(status.textContent).toBe("");
  });
});
