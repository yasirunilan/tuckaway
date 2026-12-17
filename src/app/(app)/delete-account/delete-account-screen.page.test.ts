import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeleteAccountResult } from "@/lib/account/delete-state";

import { SaveProvider } from "../save-provider";

// The delete page (USE-105, docs/DESIGN.md "Delete your account"): the
// presses, the focus, what is said and what is sent. What each answer means
// is in src/lib/account/delete-state.test.ts.

const mocks = vi.hoisted(() => ({
  deleteAccount: vi.fn<(owner: unknown, code: unknown, appCode: unknown) => Promise<DeleteAccountResult>>(),
  markSignedOut: vi.fn(),
  clearAllImportRecords: vi.fn(async () => {}),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, back() {}, replace() {}, prefetch() {} }) }));
vi.mock("@/lib/auth/actions", () => ({ deleteAccount: mocks.deleteAccount, signInAgain: vi.fn() }));
vi.mock("@/lib/import/writer", () => ({ markSignedOut: mocks.markSignedOut }));
vi.mock("@/lib/import/manifest", () => ({ clearAllImportRecords: mocks.clearAllImportRecords }));

const { DeleteAccountScreen } = await import("./delete-account-screen");

const OWNER = "11111111-1111-4111-8111-111111111111";
const EMAIL = "owner@example.test";
const SERVICE = "https://abcdefgh.supabase.co";
const CODE = "1234567890";

type Props = Partial<Parameters<typeof DeleteAccountScreen>[0]>;

const page = (props: Props = {}) =>
  render(
    createElement(
      SaveProvider,
      null,
      createElement("header", null, createElement("a", { href: "/settings" }, "Back")),
      createElement(DeleteAccountScreen, { owner: OWNER, email: EMAIL, items: 1234, authenticator: false, ...props }),
    ),
  );

const sent: string[] = [];
let otpReply: () => Response = () => new Response("{}", { status: 200 });
let sessionReply: () => Response = () => Response.json({ owner: OWNER });
let replace: ReturnType<typeof vi.fn<(url: string | URL) => void>>;

beforeEach(() => {
  sent.length = 0;
  otpReply = () => new Response("{}", { status: 200 });
  sessionReply = () => Response.json({ owner: OWNER });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SERVICE);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ["sb", "publishable", "test"].join("_"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      sent.push(url);
      if (url === "/api/session") return sessionReply();
      if (url === `${SERVICE}/auth/v1/otp`) return otpReply();
      throw new Error(`unexpected request ${url}`);
    }),
  );
  replace = vi.fn<(url: string | URL) => void>();
  vi.spyOn(window.location, "replace").mockImplementation(replace);
  mocks.deleteAccount.mockReset();
  mocks.markSignedOut.mockReset();
  mocks.clearAllImportRecords.mockClear();
  document.cookie = "tuckaway-account-deleted=; Max-Age=0; Path=/";
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function toCodeView(user = userEvent.setup(), props: Props = {}) {
  page(props);
  await user.click(screen.getByRole("button", { name: "Email me a code" }));
  await screen.findByRole("heading", { level: 1, name: "Enter the code from your email" });
  return user;
}

describe("the first view", () => {
  it("offers the export first, says what goes and when, and names the address the code goes to", () => {
    page();
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Delete your account");
    const text = document.body.textContent ?? "";
    const order = ["Keep a copy", "Download everything", "What is deleted", "All 1,234 of your items", "capture tokens and settings", "Every device is signed out", "within about a day", "can't be called back", `We'll email a code to ${EMAIL}.`];
    let at = 0;
    for (const part of order) {
      const found = text.indexOf(part, at);
      expect(found, part).toBeGreaterThanOrEqual(at);
      at = found;
    }
    expect(screen.getByRole("link", { name: "Download everything" }).getAttribute("href")).toBe("/export");
    expect(screen.getByRole("link", { name: "Cancel" }).getAttribute("href")).toBe("/settings");
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    // The address is page text only.
    expect(document.querySelector("bdi")?.textContent).toBe(EMAIL);
    // Sending a code deletes nothing, so its button is not the danger colour.
    expect(screen.getByRole("button", { name: "Email me a code" }).className).not.toContain("danger");
  });

  it("goes in tab order: Download everything, Email me a code, Cancel", async () => {
    const user = userEvent.setup();
    page();
    const names: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      await user.tab();
      names.push(document.activeElement?.textContent ?? "");
    }
    expect(names.slice(1)).toEqual(["Download everything", "Email me a code", "Cancel"]);
  });

  it.each([
    [401, "You've been signed out, so nothing was deleted. Sign in again to continue."],
    [500, "Couldn't send a code. Nothing was deleted. Something went wrong on our side. Try again."],
  ])("after a session check of %s says so, and sends no code", async (status, words) => {
    sessionReply = () => new Response("{}", { status });
    const user = userEvent.setup();
    page();
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect((await screen.findByRole("alert")).textContent).toContain(words);
    expect(sent).toEqual(["/api/session"]);
  });

  it("offers Sign in again that comes back here, when signed out", async () => {
    sessionReply = () => new Response("{}", { status: 401 });
    const user = userEvent.setup();
    page();
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    const again = await screen.findByRole("button", { name: "Sign in again" });
    expect(again.closest("form")?.querySelector<HTMLInputElement>('input[name="next"]')?.value).toBe("/delete-account");
  });

  it("says a busy email service in its own words", async () => {
    otpReply = () => Response.json({ error_code: "over_email_send_rate_limit", msg: "Email rate limit exceeded" }, { status: 429 });
    const user = userEvent.setup();
    page();
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't send a code right now. Nothing was deleted. Wait a few minutes, then try again.");
  });

  it("is the out-of-date notice, with no account deleted, when the tab is another account's now", async () => {
    sessionReply = () => new Response("{}", { status: 409 });
    const user = userEvent.setup();
    page();
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    expect((await screen.findByRole("heading", { name: "This tab is out of date" })).closest("section")?.textContent).toContain("No account was deleted.");
  });
});

describe("the code view", () => {
  it("takes focus to the code field, described by the paragraph, and counts down to a new code", async () => {
    await toCodeView();
    const field = screen.getByLabelText("10-digit code");
    expect(document.activeElement).toBe(field);
    const describedBy = (field.getAttribute("aria-describedby") ?? "").split(" ");
    expect(describedBy).toHaveLength(1);
    expect(document.getElementById(describedBy[0])?.textContent).toBe(
      `We sent a 10-digit code to ${EMAIL}, in an email called \u201cYour Tuckaway sign-in code\u201d. It works for 10 minutes. Enter it to delete your account and everything in it.`,
    );
    expect(field.getAttribute("inputmode")).toBe("numeric");
    expect(field.getAttribute("autocomplete")).toBe("one-time-code");
    expect(field.hasAttribute("maxlength")).toBe(false);
    expect(screen.getByText("This can't be undone.")).toBeTruthy();
    const resend = screen.getByRole("button", { name: /Send a new code/ });
    expect(resend.textContent).toBe("Send a new code in 1:00");
    expect(resend.getAttribute("aria-disabled")).toBe("true");
    // The danger fill is here, where deleting happens.
    expect(screen.getByRole("button", { name: "Delete account" }).className).toContain("bg-danger");
  });

  it("checks the code's shape first and sends nothing for a wrong one", async () => {
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), "12345");
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    // Said from the field's own alert region.
    expect((await screen.findByText("Enter the 10-digit code from the email.")).closest('[role="alert"]')?.id).toBe("delete-code-note");
    const field = screen.getByLabelText("10-digit code");
    expect(document.activeElement).toBe(field);
    // The error is heard first, then the paragraph.
    const describedBy = (field.getAttribute("aria-describedby") ?? "").split(" ");
    expect(describedBy).toHaveLength(2);
    expect(describedBy[0]).toBe("delete-code-note");
    expect(document.getElementById(describedBy[1])?.textContent).toMatch(/^We sent a 10-digit code/);
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("deletes with the code, spaces dropped, clears this device, and loads sign-in", async () => {
    mocks.deleteAccount.mockResolvedValue({ ok: true });
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), "12345 67890");
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
    expect(mocks.deleteAccount).toHaveBeenCalledWith(OWNER, CODE, null);
    expect(mocks.markSignedOut).toHaveBeenCalled();
    expect(mocks.clearAllImportRecords).toHaveBeenCalled();
    // "Deleting…" stays until the page goes.
    expect(screen.getByRole("button", { name: "Deleting…" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("while deleting: one call however often it is pressed, every button marked, and the top bar's link does nothing", async () => {
    let finish!: (result: DeleteAccountResult) => void;
    mocks.deleteAccount.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    const busy = await screen.findByRole("button", { name: "Deleting…" });
    await user.click(busy);
    expect(mocks.deleteAccount).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(busy);
    for (const name of [/Send a new code/, "Cancel"]) {
      const control = name === "Cancel" ? screen.getByRole("link", { name }) : screen.getByRole("button", { name });
      expect(control.getAttribute("aria-disabled")).toBe("true");
    }
    const back = screen.getByRole("link", { name: "Back" });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    back.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await act(async () => finish({ ok: false, error: "failed" }));
  });

  it.each([
    ["wrong", "That code is wrong or has expired. Your account wasn't deleted.", "field"],
    ["busy", "Sign-in is busy right now, so your code wasn't checked. Your account wasn't deleted. Wait a few minutes, then try the same code again.", "button"],
    ["failed", "Couldn't delete your account. Nothing was deleted. Something went wrong on our side. Send a new code, then try again.", "button"],
  ] as const)("after `%s` says so, keeps the code, and puts focus on the %s", async (error, words, focus) => {
    mocks.deleteAccount.mockResolvedValue({ ok: false, error });
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(document.body.textContent).toContain(words));
    const field = screen.getByLabelText<HTMLInputElement>("10-digit code");
    expect(field.value).toBe(CODE);
    expect(document.activeElement).toBe(focus === "field" ? field : screen.getByRole("button", { name: "Delete account" }));
    expect(replace).not.toHaveBeenCalled();
    expect(mocks.clearAllImportRecords).not.toHaveBeenCalled();
  });

  it("with no usable answer and the session still there, says nothing was deleted", async () => {
    mocks.deleteAccount.mockRejectedValue(new TypeError("Failed to fetch"));
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(document.body.textContent).toContain("Couldn't delete your account. Nothing was deleted. Check your connection, then try again."));
  });

  it("with no usable answer and the session gone, marks the unconfirmed line and loads sign-in", async () => {
    mocks.deleteAccount.mockRejectedValue(new TypeError("Failed to fetch"));
    const user = await toCodeView();
    sessionReply = () => new Response("{}", { status: 401 });
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/sign-in"));
    expect(document.cookie).toContain("tuckaway-account-deleted=unconfirmed");
  });

  it("asks for the authenticator app's code too when the account has one, and sends both", async () => {
    mocks.deleteAccount.mockResolvedValue({ ok: false, error: "app_wrong" });
    const user = await toCodeView(userEvent.setup(), { authenticator: true });
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    expect((await screen.findByText("Enter the 6-digit code from your authenticator app.")).closest('[role="alert"]')?.id).toBe("delete-app-code-note");
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("6-digit code from your authenticator app"), "123456");
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(mocks.deleteAccount).toHaveBeenCalledWith(OWNER, CODE, "123456"));
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("6-digit code from your authenticator app")));
  });

  it("with the authenticator app, its paragraph asks for both codes", async () => {
    await toCodeView(userEvent.setup(), { authenticator: true });
    const describedBy = screen.getByLabelText("10-digit code").getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toBe(
      `We sent a 10-digit code to ${EMAIL}, in an email called \u201cYour Tuckaway sign-in code\u201d. It works for 10 minutes. Enter it, and the code your authenticator app shows now, to delete your account and everything in it.`,
    );
  });

  it.each([
    ["app_wrong", "That app code is wrong or has expired. Your account wasn't deleted. The code from your email has now been used, so choose \u201cSend a new code\u201d"],
    ["app_busy", "Sign-in is busy right now, so your app code wasn't checked. Your account wasn't deleted. The code from your email has now been used. Wait a few minutes, choose \u201cSend a new code\u201d"],
  ] as const)("after `%s` says so, empties the spent email code, and puts focus on the app code field", async (error, words) => {
    mocks.deleteAccount.mockResolvedValue({ ok: false, error });
    const user = await toCodeView(userEvent.setup(), { authenticator: true });
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.type(screen.getByLabelText("6-digit code from your authenticator app"), "123456");
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(document.body.textContent).toContain(words));
    expect(screen.getByLabelText<HTMLInputElement>("10-digit code").value).toBe("");
    const app = screen.getByLabelText<HTMLInputElement>("6-digit code from your authenticator app");
    expect(document.activeElement).toBe(app);
    // Selected, so the next app code replaces it.
    expect(app.selectionStart).toBe(0);
    expect(app.selectionEnd).toBe(6);
  });

  it("puts the error area 12px above the buttons, and keeps 24px with none", async () => {
    mocks.deleteAccount.mockResolvedValue({ ok: false, error: "failed" });
    const user = await toCodeView();
    const buttons = screen.getByRole("button", { name: "Delete account" }).parentElement!;
    const area = buttons.previousElementSibling!;
    expect(area.getAttribute("role")).toBe("alert");
    expect(area.className).toContain("peer");
    expect(area.className).toContain("mt-3");
    expect(buttons.className).toContain("mt-6");
    expect(buttons.className).toContain("peer-[:not(:empty)]:mt-3");
    expect(area.textContent).toBe("");
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(area.textContent).not.toBe(""));
  });
});

describe("Email me a code within a minute of signing in with an email code", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-16T12:00:00Z"), shouldAdvanceTime: true });
    otpReply = () => Response.json({ error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 48 seconds." }, { status: 429 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const JUST_NOW =
    "You signed in with a code from your email less than a minute ago, and a code works only once. You can ask for a new one when the wait ends. Nothing was deleted.";

  it("stays on view 1, counts down on the button with focus on it, says why, and announces once when a code can be asked for", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({ emailSignInAge: 12_000 });
    const button = screen.getByRole("button", { name: "Email me a code" });
    await user.click(button);
    await vi.waitFor(() => expect(button.textContent).toBe("Email me a code in 0:48"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Delete your account");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.className).toContain("tabular-nums");
    expect(document.activeElement).toBe(button);
    // An info line, not an error, in the error area.
    const area = screen.getByRole("alert");
    expect(area.textContent).toBe(JUST_NOW);
    expect(area.querySelector("p")?.className).toContain("text-foreground");
    expect(area.querySelector("p")?.className).not.toContain("danger");
    const status = document.querySelector('p[role="status"]');
    expect(status?.textContent).toBe("");

    // Pressed during the wait: nothing is sent.
    const before = sent.length;
    await user.click(button);
    expect(sent.length).toBe(before);

    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(button.textContent).toMatch(/^Email me a code in 0:3\d$/);
    expect(status?.textContent).toBe("");
    await act(async () => void (await vi.advanceTimersByTimeAsync(40_000)));
    expect(button.textContent).toBe("Email me a code");
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(status?.textContent).toBe("You can ask for a code now.");

    // After the wait, it works as before and leads to view 2.
    otpReply = () => new Response("{}", { status: 200 });
    await user.click(button);
    await screen.findByRole("heading", { level: 1, name: "Enter the code from your email" });
  });

  it.each([
    ["a sign-in more than a minute before the press", 61_000],
    ["a Google sign-in, or a token that does not say", null],
  ] as const)("goes to view 2 with the countdown after %s, as the code sent within the minute is still usable", async (_name, age) => {
    page({ emailSignInAge: age });
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Email me a code" }));
    await screen.findByRole("heading", { level: 1, name: "Enter the code from your email" });
    expect(screen.getByRole("button", { name: /Send a new code/ }).textContent).toBe("Send a new code in 0:48");
  });

  it("counts the time since the page loaded: a sign-in 30 seconds old at load, pressed 35 seconds later, goes to view 2", async () => {
    page({ emailSignInAge: 30_000 });
    await act(async () => void (await vi.advanceTimersByTimeAsync(35_000)));
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Email me a code" }));
    await screen.findByRole("heading", { level: 1, name: "Enter the code from your email" });
  });

  it("a sent code after a recent sign-in goes to view 2 as usual", async () => {
    otpReply = () => new Response("{}", { status: 200 });
    page({ emailSignInAge: 5_000 });
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Email me a code" }));
    await screen.findByRole("heading", { level: 1, name: "Enter the code from your email" });
  });
});

describe("the wait for a new code", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-16T12:00:00Z"), shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts down from what the service says is left, then says once that a new code can be sent, and sends one", async () => {
    otpReply = () => Response.json({ error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 5 seconds." }, { status: 429 });
    const user = await toCodeView(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    const resend = screen.getByRole("button", { name: /Send a new code/ });
    expect(resend.textContent).toBe("Send a new code in 0:05");
    await act(async () => void (await vi.advanceTimersByTimeAsync(6_000)));
    expect(resend.textContent).toBe("Send a new code");
    expect(document.querySelector('p[role="status"]')?.textContent).toBe("You can send a new code now.");
    otpReply = () => new Response("{}", { status: 200 });
    const before = sent.length;
    await user.click(resend);
    await vi.waitFor(() => expect(sent.length).toBe(before + 2));
  });
});
