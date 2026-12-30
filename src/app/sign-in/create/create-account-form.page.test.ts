import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHECK_UNAVAILABLE_MESSAGE } from "@/lib/auth/check-answers";
import { CODE_SENT_MESSAGE, INVALID_EMAIL_MESSAGE, REQUEST_FAILED_MESSAGE, REQUEST_LATER_MESSAGE, WRONG_CODE_MESSAGE } from "@/lib/auth/sign-in-state";
import { AGREE_LABEL, CLOSED_HEADING, CLOSED_PARAGRAPH, FULL_HEADING, fullParagraph, MUST_AGREE_MESSAGE, PRIVACY_LINE, SIGN_UP_CODE_MESSAGE, SIGN_UP_SPAM_LINE } from "@/lib/auth/sign-up-state";

import { installFakeTurnstile } from "../../../../tests/fake-turnstile";
import { focusWhenGone } from "../../../../tests/focus-when-gone";
import { clickTwiceAtOnce, enterTwiceAtOnce, holdReplies, keyTwiceAtOnce } from "../../../../tests/quick-second-press";
import { wholeText } from "../../../../tests/whole-text";

import { CreateAccountForm } from "./create-account-form";

// The create-account step on a simulated page (USE-106, docs/DESIGN.md
// "Create an account"). The look needs the stylesheet, which these tests do
// not load; it is checked by hand and in the design review.

const auth = vi.hoisted(() => ({ requestCode: vi.fn(), verifyCode: vi.fn(), startSignUp: vi.fn() }));
vi.mock("@/lib/auth/request-code", () => ({ requestCode: auth.requestCode }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: auth.verifyCode }));
vi.mock("@/lib/auth/sign-up-actions", () => ({ startSignUp: auth.startSignUp }));
vi.mock("next/link", () => ({
  default: ({ href, className, children }: { href: string; className?: string; children?: ReactNode }) => createElement("a", { href, className }, children),
}));

const EMAIL = "new-person@example.com";
const PROPS = { next: "", termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: "2026-12-01", checkSiteKey: null as string | null };

beforeEach(() => {
  auth.requestCode.mockReset();
  auth.verifyCode.mockReset();
  auth.startSignUp.mockReset();
});

function draw(props: Partial<typeof PROPS> = {}) {
  const user = userEvent.setup();
  render(createElement(CreateAccountForm, { ...PROPS, ...props }));
  return user;
}

const box = () => screen.getByRole("checkbox", { name: AGREE_LABEL }) as HTMLInputElement;
const emailField = () => screen.getByRole("textbox", { name: "Email" }) as HTMLInputElement;

/**
 * Waits for focus to reach what `find` gives. React draws an answer first and
 * moves focus in an effect that runs in a task of its own after it
 * (tests/focus-when-gone.ts), so on a busy machine focus can come a moment
 * after the words.
 */
async function expectFocusOn(find: () => Element) {
  await waitFor(() => expect(document.activeElement).toBe(find()));
}

describe("the create-account step, as it opens", () => {
  it("has the heading, the field, an unticked box named by its words, the two links outside its label, Send code and the way back", () => {
    draw();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Create an account");
    expect(emailField().value).toBe("");
    expect(box().checked).toBe(false);
    expect(box().hasAttribute("aria-invalid")).toBe(false);
    const terms = screen.getByRole("link", { name: "Terms of use (opens in a new tab)" });
    const privacy = screen.getByRole("link", { name: "Privacy policy (opens in a new tab)" });
    for (const [link, href] of [[terms, PROPS.termsUrl], [privacy, PROPS.privacyUrl]] as const) {
      expect(link.getAttribute("href")).toBe(href);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.closest("label")).toBeNull();
      expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
      // The icon is in the same run of text as the words, so a wrapped link ends with it.
      expect(link.querySelector("svg")?.parentElement).toBe(link.firstElementChild);
    }
    // In px, as the box and its 12px gap are, so the links line up with its text at 200% text too.
    expect(terms.parentElement?.className).toContain("pl-[36px]");
    expect(box().closest("label")?.className).toContain("gap-[12px]");
    expect(box().closest("label")?.querySelector("a")).toBeNull();
    expect(screen.getByRole("button", { name: "Send code" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
    expect(screen.getByText(PRIVACY_LINE)).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps next on the way back to sign-in, and says one more line on the way to a share", () => {
    draw({ next: "/share?id=x" });
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in?next=%2Fshare%3Fid%3Dx");
    expect(screen.getByText("Create an account to see what was shared. Nothing is saved until you choose Save.")).toBeTruthy();
    // Another website can send someone here with its own content (threat 271, USE-213).
    expect(document.body.textContent).not.toMatch(/you shared/i);
  });
});

describe("the create-account step, Send code", () => {
  it("checks the box in the browser first: no request, the box's error, focus on the box", async () => {
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(auth.startSignUp).not.toHaveBeenCalled();
    expect(await screen.findByText(MUST_AGREE_MESSAGE)).toBeTruthy();
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(box().getAttribute("aria-describedby") ?? "")?.textContent).toBe(MUST_AGREE_MESSAGE);
    await expectFocusOn(box);
    // Ticking it clears the error.
    await user.click(box());
    expect(screen.queryByText(MUST_AGREE_MESSAGE)).toBeNull();
    expect(box().hasAttribute("aria-invalid")).toBe(false);
  });

  it("shows both errors when both are wrong, with focus in the field", async () => {
    const user = draw();
    await user.type(emailField(), "not an address");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByText(wholeText(INVALID_EMAIL_MESSAGE))).toBeTruthy();
    expect(screen.getByText(MUST_AGREE_MESSAGE)).toBeTruthy();
    await expectFocusOn(emailField);
    expect(auth.startSignUp).not.toHaveBeenCalled();
  });

  it("sends the address, the tick and the terms version, then asks for the code from the browser, and shows this path's code step", async () => {
    auth.startSignUp.mockResolvedValue({ step: "code", email: EMAIL });
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
    await user.click(screen.getByRole("button", { name: "Send code" }));

    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeTruthy();
    const sent = auth.startSignUp.mock.calls[0][1] as FormData;
    expect(sent.get("email")).toBe(EMAIL);
    expect(sent.get("agree")).toBe("yes");
    expect(sent.get("terms")).toBe("2026-12-01");
    expect(auth.requestCode).toHaveBeenCalledWith(EMAIL, { captchaToken: undefined });
    expect(screen.getByText(SIGN_UP_CODE_MESSAGE)).toBeTruthy();
    expect(screen.getByText(SIGN_UP_SPAM_LINE)).toBeTruthy();
    expect(screen.queryByText(CODE_SENT_MESSAGE)).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(screen.queryByText("New to Tuckaway?")).toBeNull();
  });

  it("checks the code with next, and Change goes back with the address and the tick kept", async () => {
    auth.startSignUp.mockResolvedValue({ step: "code", email: EMAIL });
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    auth.verifyCode.mockResolvedValue({ error: WRONG_CODE_MESSAGE });
    const user = draw({ next: "/settings" });
    await user.type(emailField(), EMAIL);
    await user.click(box());
    await user.click(screen.getByRole("button", { name: "Send code" }));

    await user.type(await screen.findByRole("textbox", { name: "10-digit code" }), "0123456789");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(WRONG_CODE_MESSAGE)).toBeTruthy();
    const checked = auth.verifyCode.mock.calls[0][1] as FormData;
    expect(checked.get("email")).toBe(EMAIL);
    expect(checked.get("next")).toBe("/settings");

    await user.click(screen.getByRole("button", { name: "Change" }));
    expect(emailField().value).toBe(EMAIL);
    expect(box().checked).toBe(true);
  });

  it("replaces the form with the closed view when the server refuses, for full and closed alike, with focus on its heading", async () => {
    for (const reason of ["closed", "full"] as const) {
      auth.startSignUp.mockResolvedValue({ step: "refused", reason });
      const user = draw({ next: "/settings" });
      await user.type(emailField(), EMAIL);
      await user.click(box());
      await user.click(screen.getByRole("button", { name: "Send code" }));
      const heading = await screen.findByRole("heading", { name: CLOSED_HEADING });
      await expectFocusOn(() => heading);
      expect(heading.getAttribute("tabindex")).toBe("-1");
      expect(screen.getByText(CLOSED_PARAGRAPH)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in?next=%2Fsettings");
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(document.body.textContent).not.toContain(EMAIL);
      expect(auth.requestCode).not.toHaveBeenCalled();
      // One mount at a time.
      cleanup();
      auth.startSignUp.mockReset();
    }
  });

  // USE-104: new accounts' share of the sign-in emails is used up.
  it.each([
    ["full_hour", new Date(Date.now() + 65 * 60_000).toISOString(), /Try again in about an hour\./],
    ["full_day", new Date(Date.now() + 5 * 60 * 60_000).toISOString(), /Try again after .+ (today|tomorrow)\./],
    ["full_month", new Date(Date.now() + 20 * 24 * 60 * 60_000).toISOString(), /Try again after .+ on .+\./],
    ["full_day", "not a time", /Try again tomorrow\./],
    ["full_month", "not a time", /Try again next month\./],
  ] as const)("replaces the form with the full view for %s (resetsAt %s), the time in the browser's own words, with focus on its heading", async (reason, resetsAt, middle) => {
    auth.startSignUp.mockResolvedValue({ step: "refused", reason, resetsAt });
    const user = draw({ next: "/settings" });
    await user.type(emailField(), EMAIL);
    await user.click(box());
    await user.click(screen.getByRole("button", { name: "Send code" }));
    const heading = await screen.findByRole("heading", { level: 1, name: FULL_HEADING });
    await expectFocusOn(() => heading);
    expect(heading.getAttribute("tabindex")).toBe("-1");
    const paragraph = heading.nextElementSibling?.textContent ?? "";
    expect(paragraph).toBe(fullParagraph(reason, resetsAt, Date.now()));
    expect(paragraph).toMatch(middle);
    expect(screen.queryByText(CLOSED_HEADING)).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in?next=%2Fsettings");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.body.textContent).not.toContain(EMAIL);
    expect(auth.requestCode).not.toHaveBeenCalled();
  });

  // USE-399, docs/DESIGN.md, Accessibility checks: focus moves in the task that
  // draws the change. "Send code" goes with the form.
  it.each([
    ["closed", { step: "refused", reason: "closed" }, CLOSED_HEADING],
    ["full", { step: "refused", reason: "full_day", resetsAt: "not a time" }, FULL_HEADING],
  ])("has focus on the heading of the %s view from the task that draws it", async (_view, refusal, name) => {
    let reply: (value: unknown) => void = () => {};
    auth.startSignUp.mockImplementation(() => new Promise((resolve) => (reply = resolve)));
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
    const button = screen.getByRole("button", { name: "Send code" });
    await user.click(button);
    expect(document.activeElement).toBe(button);
    const focused = await focusWhenGone(button, () => reply(refusal));
    expect(focused).toBe(screen.getByRole("heading", { level: 1, name }));
    expect(document.activeElement).toBe(focused);
  });

  it.each([
    ["a failed answer", () => auth.startSignUp.mockResolvedValue({ step: "failed" })],
    ["no answer", () => auth.startSignUp.mockRejectedValue(new Error("offline"))],
    ["a code request that never got through", () => {
      auth.startSignUp.mockResolvedValue({ step: "code", email: EMAIL });
      auth.requestCode.mockResolvedValue({ step: "email", error: REQUEST_FAILED_MESSAGE });
    }],
  ])("stays on the form with the connection error after %s", async (_name, arrange) => {
    arrange();
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByText(REQUEST_FAILED_MESSAGE)).toBeTruthy();
    await expectFocusOn(emailField);
    expect(emailField().value).toBe(EMAIL);
    expect(box().checked).toBe(true);
  });

  it("shows the server's form errors as the browser's", async () => {
    auth.startSignUp.mockResolvedValue({ step: "form", errors: ["must_agree"] });
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByText(MUST_AGREE_MESSAGE)).toBeTruthy();
    await expectFocusOn(box);
  });
});

// USE-103: Cloudflare's widget, stood in for by tests/fake-turnstile.ts.
describe("the create-account step, the security check", () => {
  const SITE_KEY = "1x00000000000000000000BB";

  afterEach(() => {
    delete window.turnstile;
  });

  async function fillAndSend(user: ReturnType<typeof userEvent.setup>) {
    await user.type(emailField(), EMAIL);
    await user.click(box());
    const send = screen.getByRole("button", { name: "Send code" });
    await user.click(send);
    return send;
  }

  it("draws the widget once, with the sign-up action, between the links and Send code", async () => {
    const fake = installFakeTurnstile();
    draw({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    expect(fake.options?.action).toBe("sign_up");
    const host = fake.containers[0];
    const privacy = screen.getByRole("link", { name: "Privacy policy (opens in a new tab)" });
    const send = screen.getByRole("button", { name: "Send code" });
    expect(privacy.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((send as HTMLButtonElement).form?.id).toBe(emailField().closest("form")?.id);
  });

  it("sends the server one token and the sign-in service another, with a reset between, and keeps one widget on the code step", async () => {
    auth.startSignUp.mockResolvedValue({ step: "code", email: EMAIL });
    auth.requestCode.mockResolvedValue({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["server-token", "service-token", "resend-token"] });
    const user = draw({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    await fillAndSend(user);
    await screen.findByRole("textbox", { name: "10-digit code" });

    const sent = auth.startSignUp.mock.calls[0][1] as FormData;
    expect(sent.get("bot_token")).toBe("server-token");
    expect(auth.requestCode).toHaveBeenCalledWith(EMAIL, { captchaToken: "service-token" });
    expect(fake.resets).toBe(2);
    // The server's first, then the service's.
    expect(auth.startSignUp.mock.invocationCallOrder[0]).toBeLessThan(auth.requestCode.mock.invocationCallOrder[0]);
    expect(fake.renders).toBe(1);
    expect(fake.removes).toBe(0);
    const continueButton = screen.getByRole("button", { name: "Continue" });
    expect(continueButton.compareDocumentPosition(fake.containers[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // "Send a new code" takes a fresh one.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await user.click(await screen.findByRole("button", { name: "Send a new code" }));
    await waitFor(() => expect(auth.requestCode).toHaveBeenCalledTimes(2));
    expect(auth.requestCode).toHaveBeenLastCalledWith(EMAIL, { captchaToken: "resend-token" });
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("answers the server's later as a notice under the field, never marking it, with focus on Send code, and asks for no code", async () => {
    auth.startSignUp.mockResolvedValue({ step: "refused", reason: "later" });
    const fake = installFakeTurnstile({ tokens: ["server-token"] });
    const user = draw({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    const send = await fillAndSend(user);
    const line = await screen.findByText(REQUEST_LATER_MESSAGE);
    expect(line.parentElement?.className).toContain("text-pending");
    expect(emailField().hasAttribute("aria-invalid")).toBe(false);
    expect(document.getElementById(emailField().getAttribute("aria-describedby") ?? "")?.textContent).toBe(REQUEST_LATER_MESSAGE);
    expect(document.activeElement).toBe(send);
    // Handled before USE-104's full answers and the closed view: neither shows.
    expect(screen.queryByText(CLOSED_HEADING)).toBeNull();
    expect(screen.queryByText(FULL_HEADING)).toBeNull();
    expect(screen.queryByText(REQUEST_FAILED_MESSAGE)).toBeNull();
    expect(auth.requestCode).not.toHaveBeenCalled();
    expect(emailField().value).toBe(EMAIL);
    // The box stays ticked in the page, as in its state, after the form's answer.
    expect(box().checked).toBe(true);
  });

  it("sends an empty bot_token when the widget failed, and then says the check didn't load", async () => {
    auth.startSignUp.mockResolvedValue({ step: "refused", reason: "later" });
    const fake = installFakeTurnstile();
    const user = draw({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    fake.fail();
    await fillAndSend(user);
    const line = await screen.findByText(wholeText(CHECK_UNAVAILABLE_MESSAGE));
    expect(line.parentElement?.className).toContain("text-danger");
    expect((auth.startSignUp.mock.calls[0][1] as FormData).get("bot_token")).toBe("");
    expect(emailField().hasAttribute("aria-invalid")).toBe(false);
  });

  it("answers a refused code request after the server's yes on the form, with the same words", async () => {
    auth.startSignUp.mockResolvedValue({ step: "code", email: EMAIL });
    auth.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["server-token", "service-token"] });
    const user = draw({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    const send = await fillAndSend(user);
    expect(await screen.findByText(REQUEST_LATER_MESSAGE)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "10-digit code" })).toBeNull();
    expect(document.activeElement).toBe(send);
  });

  it("stays on the code step when Send a new code is refused, the typed code kept", async () => {
    auth.startSignUp.mockResolvedValue({ step: "code", email: EMAIL });
    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    const fake = installFakeTurnstile({ tokens: ["server-token", "service-token", "resend-token"] });
    const user = draw({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    await fillAndSend(user);
    const code = await screen.findByRole("textbox", { name: "10-digit code" });
    await user.type(code, "98765");

    auth.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    const resend = await screen.findByRole("button", { name: "Send a new code" });
    await user.click(resend);
    const line = await screen.findByText(REQUEST_LATER_MESSAGE);
    expect(screen.getByRole("textbox", { name: "10-digit code" })).toBe(code);
    expect(code.getAttribute("value") ?? (code as HTMLInputElement).value).toBe("98765");
    expect(line.closest("[role=alert]")).not.toBeNull();
    expect(document.activeElement).toBe(resend);
    vi.restoreAllMocks();
  });
});

// USE-278: "Send code" is a busy button (docs/DESIGN.md, "Busy button"). A
// second press sends nothing, even one that comes before "Sending…" is drawn:
// it would ask the server again, and spend another security check.
describe("the create-account step, a quick second press on Send code", () => {
  let signUp: ReturnType<typeof holdReplies>;
  let code: ReturnType<typeof holdReplies>;
  beforeEach(() => {
    signUp = holdReplies(auth.startSignUp);
    code = holdReplies(auth.requestCode);
  });
  afterEach(async () => {
    while (signUp.waiting > 0 || code.waiting > 0) {
      if (code.waiting > 0) await code.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
      else await signUp.answer({ step: "refused", reason: "later" });
    }
    vi.restoreAllMocks();
  });

  async function fill() {
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
    return user;
  }

  it("asks the server once for two clicks, and again for a press after the answer, with focus kept on Send code", async () => {
    const user = await fill();
    const send = screen.getByRole("button", { name: "Send code" });
    send.focus();
    await clickTwiceAtOnce(send);
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
    expect(send.textContent).toBe("Sending…");
    expect(send.getAttribute("aria-disabled")).toBe("true");

    // React would have queued a second request behind the first: none was.
    await signUp.answer({ step: "refused", reason: "later" });
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(REQUEST_LATER_MESSAGE)).toBeTruthy();
    expect(send.textContent).toBe("Send code");
    expect(send.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(send);
    expect(auth.requestCode).not.toHaveBeenCalled();

    await user.click(send);
    expect(auth.startSignUp).toHaveBeenCalledTimes(2);
  });

  it("asks the server once for Enter twice in the field, and again for Enter after the answer, an error that puts focus in the field", async () => {
    const user = await fill();
    emailField().focus();
    await enterTwiceAtOnce(emailField());
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Sending…" }).getAttribute("aria-disabled")).toBe("true");

    await signUp.answer({ step: "form", errors: ["invalid_email"] });
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(wholeText(INVALID_EMAIL_MESSAGE))).toBeTruthy();
    expect(document.activeElement).toBe(emailField());

    await user.keyboard("{Enter}");
    expect(auth.startSignUp).toHaveBeenCalledTimes(2);
  });

  // "Change" brings Send code back while Send a new code is on its way, so it
  // shows "Sending…" without having been pressed. Only the pending check stops
  // it then: its own guard was never set.
  it("sends nothing for Send code after Change while Send a new code is on its way, until that answer", async () => {
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await signUp.answer({ step: "code", email: EMAIL });
    await code.answer({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await user.click(await screen.findByRole("button", { name: "Send a new code" }));
    expect(auth.requestCode).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Change" }));
    const send = screen.getByRole("button", { name: "Sending…" });
    expect(send.getAttribute("form")).toBe("create-account");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await clickTwiceAtOnce(send);
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);

    // React would have queued a request behind the new code's: none was.
    await code.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
    expect(auth.requestCode).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("textbox", { name: "10-digit code" })).toBeTruthy();
  });
});

// USE-399, docs/DESIGN.md, Accessibility checks: focus moves in the task that
// draws the change. The page is back on the email step, and the pressed button
// went with the code step.
describe("the create-account step, Send a new code that doesn't get through", () => {
  afterEach(() => vi.restoreAllMocks());

  it("has focus in the email field from the task that draws it", async () => {
    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    auth.startSignUp.mockResolvedValue({ step: "code", email: EMAIL });
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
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
describe("the create-account step, a quick second press on Send a new code", () => {
  let signUp: ReturnType<typeof holdReplies>;
  let code: ReturnType<typeof holdReplies>;
  let clock: number;
  beforeEach(() => {
    signUp = holdReplies(auth.startSignUp);
    code = holdReplies(auth.requestCode);
    clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(async () => {
    while (signUp.waiting > 0 || code.waiting > 0) {
      if (code.waiting > 0) await code.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
      else await signUp.answer({ step: "refused", reason: "later" });
    }
    vi.restoreAllMocks();
  });

  /** The code step, once the wait for a new code is over. */
  async function toResend() {
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await signUp.answer({ step: "code", email: EMAIL });
    await code.answer({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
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
    await code.answer({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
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
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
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
    await code.answer({ step: "email", notice: REQUEST_LATER_MESSAGE });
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
    expect(auth.startSignUp).toHaveBeenCalledTimes(1);
  });
});
