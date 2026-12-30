import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHECK_UNAVAILABLE_MESSAGE, CHECK_UNFINISHED_MESSAGE, CHECK_WAITING_MESSAGE } from "@/lib/auth/check-answers";
import { CODE_SENT_MESSAGE, INVALID_EMAIL_MESSAGE, REQUEST_FAILED_MESSAGE, REQUEST_LATER_MESSAGE, WRONG_CODE_MESSAGE } from "@/lib/auth/sign-in-state";

import { installFakeTurnstile, type FakeTurnstile } from "../../../tests/fake-turnstile";
import { focusWhenGone } from "../../../tests/focus-when-gone";
import { clickTwiceAtOnce, enterTwiceAtOnce, holdReplies, keyTwiceAtOnce } from "../../../tests/quick-second-press";
import { wholeText } from "../../../tests/whole-text";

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

/**
 * The field is focused, marked invalid, and described by the region that holds
 * `error`. That region is no alert: the words are said later, from a hidden
 * one (USE-362, src/app/field-errors.page.test.ts).
 */
function expectFieldInError(field: HTMLElement, error: string) {
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const note = document.getElementById(field.getAttribute("aria-describedby") ?? "");
  expect(note).not.toBeNull();
  expect(note?.hasAttribute("role")).toBe(false);
  expect(note?.textContent).toBe(error);
}

/**
 * Once `error` is on the page, waits for focus to reach the field named
 * `name`, then checks it as above. React draws the answer first and moves
 * focus in an effect that runs in a task of its own after it
 * (tests/focus-when-gone.ts), so on a busy machine focus can come a moment
 * after the words.
 */
async function expectFocusInError(name: string, error: string) {
  await screen.findByText(wholeText(error));
  const field = screen.getByRole("textbox", { name });
  await waitFor(() => expect(document.activeElement).toBe(field));
  expectFieldInError(field, error);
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
    // An address the browser refuses takes no security-check token (USE-103).
    expect(auth.requestCode).toHaveBeenCalledWith("not an address", { captchaToken: undefined });
    await expectFocusInError("Email", INVALID_EMAIL_MESSAGE);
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
    await expectFocusInError("10-digit code", WRONG_CODE_MESSAGE);
  });
});

// USE-119's design review: the wait counts down as m:ss in tabular figures,
// and only its end is announced.
describe("the sign-in form, waiting to send a new code", () => {
  // Marked disabled, never disabled, so a button that keeps focus through a
  // refused request keeps it through the wait that follows (USE-103).
  it("shows 1:00 right after a request, marked disabled, in tabular figures, and announces nothing yet", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));

    const resend = await screen.findByRole("button", { name: /^Send a new code in \d:\d\d$/ });
    expect(resend.textContent).toMatch(/^Send a new code in (1:00|0:59)$/);
    expect(resend.getAttribute("aria-disabled")).toBe("true");
    expect((resend as HTMLButtonElement).disabled).toBe(false);
    // A press during the wait sends nothing.
    await user.click(resend);
    expect(auth.requestCode).toHaveBeenCalledTimes(1);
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

// The line on the way to a share (USE-213). Another website can send someone
// here with its own content (threat 271), so the line never says the person
// shared something, and still says that nothing is saved yet.
describe("the sign-in form, on the way to a share", () => {
  it("says one more line under the heading, and only then", () => {
    const { unmount } = render(createElement(SignInForm, { next: "/share?id=x" }));
    const line = screen.getByText("Sign in to see what was shared. Nothing is saved until you choose Save.");
    expect(line.previousElementSibling).toBe(screen.getByRole("heading", { level: 1, name: "Sign in" }));
    expect(document.body.textContent).not.toMatch(/you shared/i);
    unmount();

    render(createElement(SignInForm, { next: "/settings" }));
    expect(screen.queryByText(/what was shared/i)).toBeNull();
  });
});

// USE-169: the links to the privacy policy and the terms, under the padlock
// line on the email step only, each only when its address is set.
describe("the sign-in form, the policy links", () => {
  const PRIVACY = "https://example.com/privacy";
  const TERMS = "https://example.com/terms";
  const PADLOCK = "Private by default. Nobody else using Tuckaway can see what you save.";
  const policyLinks = () => screen.queryAllByRole("link", { name: /\(opens in a new tab\)$/ });

  it("are not there with neither address set: the padlock line is last", () => {
    render(createElement(SignInForm, { next: "/", signUps: true }));
    expect(policyLinks()).toEqual([]);
    expect(screen.queryByText("Privacy policy")).toBeNull();
    expect(screen.queryByText("Terms of use")).toBeNull();
    const padlock = screen.getByText(PADLOCK).parentElement!;
    expect(padlock.nextElementSibling).toBeNull();
  });

  it("show only the privacy policy when only its address is set, whether or not sign-ups are open", () => {
    for (const signUps of [false, true]) {
      const { unmount } = render(createElement(SignInForm, { next: "/", signUps, policyLinks: { privacyUrl: PRIVACY, termsUrl: null } }));
      expect(policyLinks().map((link) => link.getAttribute("href"))).toEqual([PRIVACY]);
      expect(screen.getByRole("link", { name: "Privacy policy (opens in a new tab)" })).toBeTruthy();
      unmount();
    }
  });

  it("show only the terms when only their address is set", () => {
    render(createElement(SignInForm, { next: "/", policyLinks: { privacyUrl: null, termsUrl: TERMS } }));
    expect(policyLinks().map((link) => link.getAttribute("href"))).toEqual([TERMS]);
    expect(screen.getByRole("link", { name: "Terms of use (opens in a new tab)" })).toBeTruthy();
  });

  it("show the privacy policy, then the terms, 8px under the padlock line, last in the tab order, in a new tab; then not on the code step", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", signUps: true, policyLinks: { privacyUrl: PRIVACY, termsUrl: TERMS } }));
    const [privacy, terms] = policyLinks();
    expect(policyLinks().map((link) => link.textContent)).toEqual(["Privacy policy (opens in a new tab)", "Terms of use (opens in a new tab)"]);
    expect(privacy.getAttribute("href")).toBe(PRIVACY);
    expect(terms.getAttribute("href")).toBe(TERMS);
    for (const link of [privacy, terms]) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.className).toContain("text-muted");
      expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    }
    // Their own line, right after the padlock line, not inside its sentence.
    const padlock = screen.getByText(PADLOCK).parentElement!;
    const line = privacy.parentElement!;
    expect(line).toBe(terms.parentElement);
    expect(padlock.nextElementSibling).toBe(line);
    expect(line.className).toBe("flex flex-wrap gap-x-4 mt-2");
    expect(padlock.contains(privacy)).toBe(false);
    // After "Create an account", the last two stops on the page.
    const create = screen.getByRole("link", { name: "Create an account" });
    expect(create.compareDocumentPosition(privacy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const stops = [...document.querySelectorAll("a, button, input")];
    expect(stops.slice(-2)).toEqual([privacy, terms]);
    // Never the public deletion page.
    expect(document.querySelector('a[href*="delete-account"]')).toBeNull();

    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByRole("textbox", { name: "10-digit code" });
    expect(policyLinks()).toEqual([]);
  });
});

// USE-103: Cloudflare's widget, stood in for by tests/fake-turnstile.ts.
describe("the sign-in form, the security check", () => {
  const SITE_KEY = "1x00000000000000000000BB";

  afterEach(() => {
    delete window.turnstile;
  });

  async function toCodeStep(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    return screen.findByRole("textbox", { name: "10-digit code" });
  }

  it("has no slot, and sends no token, without a site key", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["never-used"] });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    await toCodeStep(user);
    expect(fake.renders).toBe(0);
    expect(auth.requestCode).toHaveBeenCalledWith(EMAIL, { captchaToken: undefined });
  });

  it("draws the widget once, with the sign-in action, in a slot between the field and Send code that takes no room or tab stop while hidden", async () => {
    const fake = installFakeTurnstile();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    expect(fake.options?.sitekey).toBe(SITE_KEY);
    expect(fake.options?.action).toBe("sign_in");
    const slot = fake.containers[0].parentElement!;
    expect(slot.hasAttribute("inert")).toBe(true);
    expect(slot.getAttribute("role")).toBeNull();
    expect(slot.className.trim()).toBe("");
    const field = screen.getByRole("textbox", { name: "Email" });
    const send = screen.getByRole("button", { name: "Send code" });
    expect(field.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sends each code request with a fresh token, the widget reset after each, and keeps one widget from the email step to the code step", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["token-1", "token-2"] });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    const host = fake.containers[0];
    await toCodeStep(user);
    expect(auth.requestCode).toHaveBeenLastCalledWith(EMAIL, { captchaToken: "token-1" });
    expect(fake.resets).toBe(1);

    // The same widget, in the same element, now between Sign in and Send a new code.
    expect(fake.renders).toBe(1);
    expect(fake.removes).toBe(0);
    expect(host.isConnected).toBe(true);
    const signIn = screen.getByRole("button", { name: "Sign in" });
    const resend = screen.getByRole("button", { name: /^Send a new code/ });
    expect(signIn.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.compareDocumentPosition(resend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await waitFor(() => expect(screen.getByRole("button", { name: "Send a new code" }).getAttribute("aria-disabled")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Send a new code" }));
    await waitFor(() => expect(auth.requestCode).toHaveBeenCalledTimes(2));
    expect(auth.requestCode).toHaveBeenLastCalledWith(EMAIL, { captchaToken: "token-2" });
    expect(fake.resets).toBe(2);
    vi.restoreAllMocks();
  });

  it("takes no token for an address the browser refuses", async () => {
    auth.requestCode.mockResolvedValue({ step: "email", error: INVALID_EMAIL_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["kept"] });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    await user.type(screen.getByRole("textbox", { name: "Email" }), "not an address");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText(wholeText(INVALID_EMAIL_MESSAGE));
    expect(auth.requestCode).toHaveBeenCalledWith("not an address", { captchaToken: undefined });
    expect(fake.resets).toBe(0);
  });

  it.each([
    ["a token was sent: later, as a notice", ["sent"], () => {}, REQUEST_LATER_MESSAGE, "text-pending"],
    ["the check failed: didn't load", [], (fake: FakeTurnstile) => fake.fail(), CHECK_UNAVAILABLE_MESSAGE, "text-danger"],
  ] as const)("answers a refused Send code where %s, under the field, never marking it, with focus kept on Send code", async (_name, tokens, arrange, words, look) => {
    auth.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE });
    const fake = installFakeTurnstile({ tokens: [...tokens] });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    arrange(fake);
    const field = screen.getByRole("textbox", { name: "Email" });
    await user.type(field, EMAIL);
    const send = screen.getByRole("button", { name: "Send code" });
    await user.click(send);
    const line = await screen.findByText(wholeText(words));
    expect(line.parentElement?.className).toContain(look);
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    const note = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    expect(note?.textContent).toBe(words);
    expect(document.activeElement).toBe(send);
    // Gone as soon as the field changes.
    await user.type(field, "x");
    expect(screen.queryByText(wholeText(words))).toBeNull();
  });

  it("keeps Send code focused and marked busy while it waits for a token, and sends one request for two presses", async () => {
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile();
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    const send = screen.getByRole("button", { name: "Send code" });
    await user.click(send);
    const busy = await screen.findByRole("button", { name: "Sending…" });
    expect(busy).toBe(send);
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect((busy as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(busy);
    await user.click(busy);
    expect(auth.requestCode).not.toHaveBeenCalled();
    act(() => fake.issue("late-token"));
    await screen.findByRole("textbox", { name: "10-digit code" });
    expect(auth.requestCode).toHaveBeenCalledTimes(1);
    expect(auth.requestCode).toHaveBeenCalledWith(EMAIL, { captchaToken: "late-token" });
  });

  it("shows Cloudflare's box as a group named Security check, says what to do while a press waits on it, and answers unfinished if it never is", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    // The box is drawn: the slot measures it at Cloudflare's 65px.
    let measure: () => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          measure = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    auth.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE });
    const fake = installFakeTurnstile();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fake.renders).toBe(1);
    vi.spyOn(fake.containers[0], "getBoundingClientRect").mockReturnValue({ height: 65 } as DOMRect);
    act(() => {
      fake.options?.["before-interactive-callback"]();
      measure();
    });

    const group = screen.getByRole("group", { name: "Security check" });
    expect(group.hasAttribute("inert")).toBe(false);
    expect(group.className).toContain("mt-4");
    expect(group.contains(fake.containers[0])).toBe(true);
    expect(within(group).getByRole("status").textContent).toBe("");

    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    const send = screen.getByRole("button", { name: "Send code" });
    await user.click(send);
    expect(within(group).getByRole("status").textContent).toBe(CHECK_WAITING_MESSAGE);
    expect(screen.getByRole("button", { name: "Sending…" })).toBe(send);
    expect(auth.requestCode).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(auth.requestCode).toHaveBeenCalledWith(EMAIL, { captchaToken: undefined });
    expect(await screen.findByText(CHECK_UNFINISHED_MESSAGE)).toBeTruthy();
    expect(within(group).getByRole("status").textContent).toBe("");
    expect(screen.queryByText(REQUEST_LATER_MESSAGE)).toBeNull();
    expect(document.activeElement).toBe(send);
    vi.useRealTimers();
  });

  it.each([
    ["later", ["token-1", "token-2"], REQUEST_LATER_MESSAGE, true],
    ["didn't load", ["token-1"], CHECK_UNAVAILABLE_MESSAGE, false],
  ] as const)("stays on the code step when Send a new code is refused (%s), the typed code kept, the answer under the button", async (_name, tokens, words, waitsAgain) => {
    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile({ tokens: [...tokens] });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    const code = await toCodeStep(user);
    await user.type(code, "01234");
    if (tokens.length === 1) fake.fail();

    auth.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE });
    const later = Date.now() + 61_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    const resend = await screen.findByRole("button", { name: "Send a new code" });
    await user.click(resend);
    const line = await screen.findByText(words);

    expect(screen.getByRole("heading", { name: "Check your email" })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "10-digit code" }) as HTMLInputElement).value).toBe("01234");
    expect(screen.getByRole("textbox", { name: "10-digit code" })).toBe(code);
    expect(line.closest("[role=alert]")).not.toBeNull();
    expect(resend.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(resend);
    if (waitsAgain) await waitFor(() => expect(resend.textContent).toMatch(/^Send a new code in (1:00|0:59)$/));
    else expect(resend.textContent).toBe("Send a new code");
    vi.restoreAllMocks();
  });

  // USE-230: the line goes at the press and comes back as a new one, which its alert region says again.
  it("puts the answer to Send a new code in afresh when the next press gets the same one", async () => {
    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["token-1"] });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    await toCodeStep(user);
    fake.fail();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    auth.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE });
    const resend = await screen.findByRole("button", { name: "Send a new code" });
    await user.click(resend);
    const region = (await screen.findByText(CHECK_UNAVAILABLE_MESSAGE)).closest("[role=alert]")!;
    const held: string[] = [];
    new MutationObserver(() => held.push(region.textContent ?? "")).observe(region, { childList: true, characterData: true, subtree: true });

    await user.click(resend);
    await waitFor(() => expect(held).toEqual(["", CHECK_UNAVAILABLE_MESSAGE]));
    vi.restoreAllMocks();
  });

  // The designer's review of 17 December 2026, finding 3.
  it("doesn't say again that a new code can be sent after a refused Send a new code leaves the button usable", async () => {
    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["token-1"] });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/", checkSiteKey: SITE_KEY }));
    await waitFor(() => expect(fake.renders).toBe(1));
    await toCodeStep(user);
    fake.fail();

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    const resend = await screen.findByRole("button", { name: "Send a new code" });
    const said = await waitFor(() => {
      const found = screen.getAllByRole("status").find((region) => region.textContent === "You can send a new code now.");
      expect(found).toBeDefined();
      return found!;
    });
    const heard: string[] = [];
    new MutationObserver(() => heard.push(said.textContent ?? "")).observe(said, { childList: true, characterData: true, subtree: true });

    auth.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE });
    await user.click(resend);
    expect(await screen.findByText(CHECK_UNAVAILABLE_MESSAGE)).toBeTruthy();
    expect(resend.textContent).toBe("Send a new code");
    expect(heard).toEqual([]);
    expect(said.textContent).toBe("You can send a new code now.");
    vi.restoreAllMocks();
  });
});

// USE-278: "Send code" is a busy button (docs/DESIGN.md, "Busy button"). A
// second press sends nothing, even one that comes before "Sending…" is drawn:
// it would ask for another code, and spend another security check.
describe("the sign-in form, a quick second press on Send code", () => {
  let request: ReturnType<typeof holdReplies>;
  beforeEach(() => {
    request = holdReplies(auth.requestCode);
  });
  afterEach(async () => {
    while (request.waiting > 0) await request.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
    vi.restoreAllMocks();
  });

  async function draw() {
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    return user;
  }

  it("asks once for two clicks, and asks again for a press after the answer, with focus kept on Send code", async () => {
    const user = await draw();
    const send = screen.getByRole("button", { name: "Send code" });
    send.focus();
    await clickTwiceAtOnce(send);
    expect(auth.requestCode).toHaveBeenCalledTimes(1);
    expect(send.textContent).toBe("Sending…");
    expect(send.getAttribute("aria-disabled")).toBe("true");

    // React would have queued a second request behind the first: none was.
    await request.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
    expect(auth.requestCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(wholeText(REQUEST_LATER_MESSAGE))).toBeTruthy();
    expect(send.textContent).toBe("Send code");
    expect(send.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(send);

    await user.click(send);
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
  });

  it("asks once for Enter twice in the field, and asks again for Enter after the answer, an error that puts focus in the field", async () => {
    const user = await draw();
    const field = screen.getByRole("textbox", { name: "Email" }) as HTMLInputElement;
    await enterTwiceAtOnce(field);
    expect(auth.requestCode).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Sending…" }).getAttribute("aria-disabled")).toBe("true");

    await request.answer({ step: "email", error: INVALID_EMAIL_MESSAGE });
    expect(auth.requestCode).toHaveBeenCalledTimes(1);
    expectFieldInError(field, INVALID_EMAIL_MESSAGE);

    await user.keyboard("{Enter}");
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
  });

  // "Change" brings Send code back while Send a new code is on its way, so it
  // shows "Sending…" without having been pressed. Only the pending check stops
  // it then: its own guard was never set.
  it("sends nothing for Send code after Change while Send a new code is on its way, until that answer", async () => {
    const user = await draw();
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await request.answer({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await user.click(await screen.findByRole("button", { name: "Send a new code" }));
    expect(auth.requestCode).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Change" }));
    const send = screen.getByRole("button", { name: "Sending…" });
    expect(send.getAttribute("form")).toBe("sign-in-email");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await clickTwiceAtOnce(send);
    expect(auth.requestCode).toHaveBeenCalledTimes(2);

    // React would have queued a request behind the new code's: none was.
    await request.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("textbox", { name: "10-digit code" })).toBeTruthy();
  });
});

// USE-399, docs/DESIGN.md, Accessibility checks: focus moves in the task that
// draws the change. The page is back on the email step, and the pressed button
// went with the code step.
describe("the sign-in form, Send a new code that doesn't get through", () => {
  afterEach(() => vi.restoreAllMocks());

  it("has focus in the email field from the task that draws it", async () => {
    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByRole("textbox", { name: "10-digit code" });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    const resend = await screen.findByRole("button", { name: "Send a new code" });
    let reply: (value: unknown) => void = () => {};
    auth.requestCode.mockImplementation(() => new Promise((resolve) => (reply = resolve)));
    await user.click(resend);
    expect(resend.textContent).toBe("Sending…");
    expect(document.activeElement).toBe(resend);

    const focused = await focusWhenGone(resend, () => reply({ step: "email", error: REQUEST_FAILED_MESSAGE }));
    expect(focused).toBe(screen.getByRole("textbox", { name: "Email" }));
    expect(document.activeElement).toBe(focused);
    expect(screen.getByText(REQUEST_FAILED_MESSAGE)).toBeTruthy();
  });
});

// USE-288: "Send a new code" is a busy button too (docs/DESIGN.md, "Busy
// button"). A second press that comes before "Sending…" is drawn sends
// nothing: it would spend another code request, and its answer could replace
// the first one's.
describe("the sign-in form, a quick second press on Send a new code", () => {
  let request: ReturnType<typeof holdReplies>;
  let clock: number;
  beforeEach(() => {
    request = holdReplies(auth.requestCode);
    clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(async () => {
    while (request.waiting > 0) await request.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
    vi.restoreAllMocks();
  });

  /** The code step, once the wait for a new code is over. */
  async function toResend() {
    const user = userEvent.setup();
    render(createElement(SignInForm, { next: "/" }));
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await request.answer({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    clock += 61_000;
    const resend = (await screen.findByRole("button", { name: "Send a new code" })) as HTMLButtonElement;
    expect(auth.requestCode).toHaveBeenCalledTimes(1);
    return { user, resend };
  }

  it("asks once for two clicks, and asks again for a press once the new code's wait is over", async () => {
    const { user, resend } = await toResend();
    resend.focus();
    await clickTwiceAtOnce(resend);
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
    expect(resend.textContent).toBe("Sending…");
    expect(resend.getAttribute("aria-disabled")).toBe("true");

    // React would have queued a request behind the new code's: none was.
    await request.answer({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
    // As before: the new code's field takes focus, and the wait starts again.
    const field = screen.getByRole("textbox", { name: "10-digit code" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    await waitFor(() => expect(resend.textContent).toMatch(/^Send a new code in (1:00|0:59)$/));
    await user.click(resend);
    expect(auth.requestCode).toHaveBeenCalledTimes(2);

    clock += 61_000;
    await waitFor(() => expect(resend.textContent).toBe("Send a new code"));
    await user.click(resend);
    expect(auth.requestCode).toHaveBeenCalledTimes(3);
  });

  it.each(["Enter", "Space"] as const)("asks once for %s twice on the button, and asks again for it once the wait after the answer is over", async (key) => {
    const { user, resend } = await toResend();
    const press = () => user.keyboard(key === "Enter" ? "{Enter}" : " ");
    resend.focus();
    await keyTwiceAtOnce(resend, key);
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
    expect(resend.textContent).toBe("Sending…");
    expect(resend.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(resend);

    // React would have queued a request behind the refused one: none was.
    await request.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
    // As before: the answer under the button, focus kept on it, and "later" starts the wait again.
    const line = await screen.findByText(REQUEST_LATER_MESSAGE);
    expect(resend.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(resend);
    await waitFor(() => expect(resend.textContent).toMatch(/^Send a new code in (1:00|0:59)$/));
    await press();
    expect(auth.requestCode).toHaveBeenCalledTimes(2);

    clock += 61_000;
    await waitFor(() => expect(resend.textContent).toBe("Send a new code"));
    await press();
    expect(auth.requestCode).toHaveBeenCalledTimes(3);
  });
});
