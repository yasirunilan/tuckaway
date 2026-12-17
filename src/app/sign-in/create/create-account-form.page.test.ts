import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CODE_SENT_MESSAGE, INVALID_EMAIL_MESSAGE, REQUEST_FAILED_MESSAGE, WRONG_CODE_MESSAGE } from "@/lib/auth/sign-in-state";
import { AGREE_LABEL, CLOSED_HEADING, CLOSED_PARAGRAPH, FULL_HEADING, fullParagraph, MUST_AGREE_MESSAGE, PRIVACY_LINE, SIGN_UP_CODE_MESSAGE, SIGN_UP_SPAM_LINE } from "@/lib/auth/sign-up-state";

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
const PROPS = { next: "", termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: "2026-12-01" };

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
    expect(screen.getByText("Create an account to save what you shared. Nothing is saved until you do.")).toBeTruthy();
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
    expect(document.activeElement).toBe(box());
    // Ticking it clears the error.
    await user.click(box());
    expect(screen.queryByText(MUST_AGREE_MESSAGE)).toBeNull();
    expect(box().hasAttribute("aria-invalid")).toBe(false);
  });

  it("shows both errors when both are wrong, with focus in the field", async () => {
    const user = draw();
    await user.type(emailField(), "not an address");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByText(INVALID_EMAIL_MESSAGE)).toBeTruthy();
    expect(screen.getByText(MUST_AGREE_MESSAGE)).toBeTruthy();
    expect(document.activeElement).toBe(emailField());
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
    expect(auth.requestCode).toHaveBeenCalledWith(EMAIL);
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
      expect(document.activeElement).toBe(heading);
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
    expect(document.activeElement).toBe(heading);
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
    expect(document.activeElement).toBe(emailField());
    expect(emailField().value).toBe(EMAIL);
  });

  it("shows the server's form errors as the browser's", async () => {
    auth.startSignUp.mockResolvedValue({ step: "form", errors: ["must_agree"] });
    const user = draw();
    await user.type(emailField(), EMAIL);
    await user.click(box());
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(await screen.findByText(MUST_AGREE_MESSAGE)).toBeTruthy();
    expect(document.activeElement).toBe(box());
  });
});
