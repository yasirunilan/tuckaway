import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BACKUPS_LINE, pageParagraph, REVIEW_ACCOUNT_LINE, REVIEW_ACCOUNT_TEXT, type DeleteAccountResult } from "@/lib/account/delete-state";
import { BUSY_BOTH_CODES_TEXT, BUSY_SEND_CODE_TEXT } from "@/lib/auth/busy-words";
import { CHECK_WAITING_MESSAGE, DELETE_CHECK_UNAVAILABLE_MESSAGE, DELETE_CHECK_UNFINISHED_MESSAGE } from "@/lib/auth/check-answers";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";

import { installFakeTurnstile } from "../../../../tests/fake-turnstile";
import { focusWhenDrawn, focusWhenGone } from "../../../../tests/focus-when-gone";
import { SaveProvider } from "../save-provider";

// The delete page (USE-105, docs/DESIGN.md "Delete your account"): the
// presses, the focus, what is said and what is sent. What each answer means
// is in src/lib/account/delete-state.test.ts.

const mocks = vi.hoisted(() => ({
  deleteAccount: vi.fn<(owner: unknown, code: unknown, appCode: unknown) => Promise<DeleteAccountResult>>(),
  markSignedOut: vi.fn(),
  clearAllImportRecords: vi.fn(async () => {}),
  emptyKept: vi.fn(async () => {}),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, back() {}, replace() {}, prefetch() {} }) }));
vi.mock("@/lib/auth/actions", () => ({ deleteAccount: mocks.deleteAccount, signInAgain: vi.fn() }));
vi.mock("@/lib/import/writer", () => ({ markSignedOut: mocks.markSignedOut }));
vi.mock("@/lib/import/manifest", () => ({ clearAllImportRecords: mocks.clearAllImportRecords }));
vi.mock("@/lib/share/sign-out", () => ({ emptyKept: mocks.emptyKept, forgetSignedIn: vi.fn() }));

const { DeleteAccountIntro, DeleteAccountScreen } = await import("./delete-account-screen");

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
/** The bodies of the code requests, in order. */
const otpBodies: Record<string, unknown>[] = [];
let otpReply: () => Response = () => new Response("{}", { status: 200 });
let sessionReply: () => Response = () => Response.json({ owner: OWNER });
let replace: ReturnType<typeof vi.fn<(url: string | URL) => void>>;

beforeEach(() => {
  sent.length = 0;
  otpBodies.length = 0;
  otpReply = () => new Response("{}", { status: 200 });
  sessionReply = () => Response.json({ owner: OWNER });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SERVICE);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ["sb", "publishable", "test"].join("_"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      sent.push(url);
      if (url === "/api/session") return sessionReply();
      if (url === `${SERVICE}/auth/v1/otp`) {
        otpBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return otpReply();
      }
      throw new Error(`unexpected request ${url}`);
    }),
  );
  replace = vi.fn<(url: string | URL) => void>();
  vi.spyOn(window.location, "replace").mockImplementation(replace);
  mocks.deleteAccount.mockReset();
  mocks.markSignedOut.mockReset();
  mocks.clearAllImportRecords.mockClear();
  mocks.emptyKept.mockClear();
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

  // USE-47: the backups line, only while the deployment keeps backups.
  it("says copies in backups go within 35 days only while backups are kept", () => {
    const LINE = "Copies in backups are deleted as the backups expire, within 35 days.";
    const kept = page({ backups: true });
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toContain(LINE);
    kept.unmount();
    page();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(document.body.textContent).not.toContain("backups");
  });

  // USE-47: restoring a backup made before the deletion would bring the
  // account back, so while backups are kept the opening line doesn't say
  // nobody can. The loading view says the same as the page.
  const OPENING = "This deletes your Tuckaway account and everything in it. It can't be undone, and nobody can bring it back.";
  const OPENING_WITH_BACKUPS = "This deletes your Tuckaway account and everything in it. It can't be undone.";

  it("opens with “nobody can bring it back” only while no backups are kept", () => {
    const kept = page({ backups: true });
    expect(screen.getByText(OPENING_WITH_BACKUPS).tagName).toBe("P");
    expect(document.body.textContent).not.toContain("nobody can bring it back");
    kept.unmount();
    page();
    expect(screen.getByText(OPENING).tagName).toBe("P");
  });

  it("says the same opening line while the page loads", () => {
    const kept = render(createElement(DeleteAccountIntro, { backups: true }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Delete your account");
    expect(screen.getByText(OPENING_WITH_BACKUPS).tagName).toBe("P");
    expect(document.body.textContent).not.toContain("nobody can bring it back");
    kept.unmount();
    render(createElement(DeleteAccountIntro));
    expect(screen.getByText(OPENING).tagName).toBe("P");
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

  // USE-226, B32: the session check met busy, so no code was sent. A plain 503 keeps today's words.
  it("Email me a code while busy: B32 in the page's error area, as a notice, and sends no code", async () => {
    sessionReply = () => sessionBusyResponse();
    const user = userEvent.setup();
    page();
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    const line = (await screen.findByText(BUSY_SEND_CODE_TEXT)).closest("p")!;
    expect(line.closest('[role="alert"]')).not.toBeNull();
    expect(line.className).toContain("text-pending");
    expect(line.className).not.toContain("text-danger");
    expect(line.hasAttribute("data-fade-in")).toBe(true);
    expect(sent).toEqual(["/api/session"]);

    sessionReply = () => Response.json({ error: "unavailable" }, { status: 503 });
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    await vi.waitFor(() => expect(screen.queryByText(BUSY_SEND_CODE_TEXT)).toBeNull());
    expect(screen.getByRole("alert").textContent).toContain("Couldn't send a code. Nothing was deleted. Something went wrong on our side. Try again.");
  });

  // USE-226, B32 after "Send a new code" (qa206s's note 3 on #208): the same notice, in the code view's own area.
  it("Send a new code while busy: B32 as a notice with the clock, and sends no code", async () => {
    const user = await toCodeView();
    expect(otpBodies).toHaveLength(1);
    sessionReply = () => sessionBusyResponse();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await user.click(await screen.findByRole("button", { name: "Send a new code" }));
    const line = (await screen.findByText(BUSY_SEND_CODE_TEXT)).closest("p")!;
    expect(line.closest('[role="alert"]')).not.toBeNull();
    expect(line.className).toContain("text-pending");
    expect(line.className).not.toContain("text-danger");
    expect(line.hasAttribute("data-fade-in")).toBe(true);
    expect(line.querySelector("svg path")?.getAttribute("d")).toBe("M10 6v4l2.5 1.5");
    expect(otpBodies).toHaveLength(1);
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
    expect((await screen.findByText("Enter the 10-digit code from the email.")).closest("div")?.id).toBe("delete-code-note");
    const field = screen.getByLabelText("10-digit code");
    expect(document.activeElement).toBe(field);
    // The error first, then the paragraph.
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
    expect(mocks.emptyKept).toHaveBeenCalledExactlyOnceWith(OWNER, "deleted");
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
    ["busy", "Sign-in is busy right now, so your code wasn't checked. Your account wasn't deleted. Wait a few minutes, then try the same code again. If it has expired by then, choose “Send a new code”.", "button"],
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
    expect(mocks.emptyKept).not.toHaveBeenCalled();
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
    expect((await screen.findByText("Enter the 6-digit code from your authenticator app.")).closest("div")?.id).toBe("delete-app-code-note");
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

  // USE-226, section 3 of "Tuckaway is busy in the other places": the proxy
  // answered the delete action busy, which Next.js's action client rejects
  // with Error("session_busy"). Nothing was checked, so nothing is emptied
  // and the session check is not asked.
  it("busy with the email code: the code field's busy notice, word for word, the code kept, and focus on Delete account", async () => {
    mocks.deleteAccount.mockRejectedValue(new Error("session_busy"));
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    const asked = sent.length;
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(document.body.textContent).toContain("Sign-in is busy right now, so your code wasn't checked. Your account wasn't deleted. Wait a few minutes, then try the same code again. If it has expired by then, choose “Send a new code”."));
    expect(screen.getByLabelText<HTMLInputElement>("10-digit code").value).toBe(CODE);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete account" }));
    expect(sent.length).toBe(asked);
    expect(document.body.textContent).not.toContain("it isn't known whether your account was deleted");
  });

  it("busy with both codes: B33 in the app code's notice, the email code kept, and focus on the app code, selected", async () => {
    mocks.deleteAccount.mockRejectedValue(new Error("session_busy"));
    const user = await toCodeView(userEvent.setup(), { authenticator: true });
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.type(screen.getByLabelText("6-digit code from your authenticator app"), "123456");
    const asked = sent.length;
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(document.body.textContent).toContain(BUSY_BOTH_CODES_TEXT));
    expect(screen.getByLabelText<HTMLInputElement>("10-digit code").value).toBe(CODE);
    const app = screen.getByLabelText<HTMLInputElement>("6-digit code from your authenticator app");
    expect(document.activeElement).toBe(app);
    expect(app.selectionStart).toBe(0);
    expect(app.selectionEnd).toBe(6);
    expect(app.getAttribute("aria-invalid")).not.toBe("true");
    expect(sent.length).toBe(asked);
  });

  // USE-251: moved in the task that draws the answer. "Delete account" stays, so focus waits on it, never on the page.
  it.each([
    ["the code field, after a wrong code", { ok: false, error: "wrong" }, false, () => screen.getByLabelText("10-digit code")],
    ["the app code field, after a wrong app code", { ok: false, error: "app_wrong" }, true, () => screen.getByLabelText("6-digit code from your authenticator app")],
    ["Delete account, after a failure", { ok: false, error: "failed" }, false, () => screen.getByRole("button", { name: "Delete account" })],
  ])("focus is on %s, by the end of the task that draws the answer", async (_where, result, authenticator, place) => {
    let finish!: (result: DeleteAccountResult) => void;
    mocks.deleteAccount.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = await toCodeView(userEvent.setup(), { authenticator });
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    if (authenticator) await user.type(screen.getByLabelText("6-digit code from your authenticator app"), "123456");
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    const pressed = screen.getByRole("button", { name: "Deleting…" });
    expect(document.activeElement).toBe(pressed);
    const focused = await focusWhenDrawn(() => pressed.textContent !== "Deleting…", () => finish(result as DeleteAccountResult));
    expect(pressed.isConnected).toBe(true);
    expect(focused).toBe(place());
    expect(document.activeElement).toBe(focused);
  });

  it("another failure whose session check meets busy: it isn't known, word for word", async () => {
    mocks.deleteAccount.mockRejectedValue(new Error("An unexpected response was received from the server."));
    const user = await toCodeView();
    sessionReply = () => sessionBusyResponse();
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await vi.waitFor(() => expect(document.body.textContent).toContain("Couldn't reach Tuckaway, so it isn't known whether your account was deleted."));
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

// USE-110: the shared review account, which the database refuses its own
// deletion (docs/DESIGN.md "Review account", section 3).
describe("the shared review account", () => {
  it("keeps view 1's explanation, with the line 16px below the paragraph and nothing to press but the export", () => {
    page({ reviewAccount: true });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Delete your account");
    const text = document.body.textContent ?? "";
    const order = [pageParagraph(false), REVIEW_ACCOUNT_LINE, "Keep a copy", "Download everything", "What is deleted", "All 1,234 of your items", "within about a day", "can't be called back"];
    let at = 0;
    for (const part of order) {
      const found = text.indexOf(part, at);
      expect(found, part).toBeGreaterThanOrEqual(at);
      at = found;
    }
    const line = screen.getByText(REVIEW_ACCOUNT_LINE).closest("p")!;
    expect(line.className).toBe("flex items-start gap-2 text-body-sm mt-4");
    expect(line.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    // The export, and the top bar's Back: no code line, check, buttons, error area or status.
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Back", "Download everything"]);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(text).not.toContain("We'll email a code");
    expect(document.querySelector('[role="alert"], [role="status"], [aria-live]')).toBeNull();
    expect(line.getAttribute("tabindex")).toBeNull();
  });

  // USE-47's backups words follow the deployment's setting here too.
  it("says what the backups keep only while backups are kept", () => {
    const kept = page({ reviewAccount: true, backups: true });
    expect(document.body.textContent).toContain(pageParagraph(true));
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getAllByRole("listitem").at(-1)?.textContent).toBe(BACKUPS_LINE);
    expect(screen.getByText(REVIEW_ACCOUNT_LINE)).toBeTruthy();
    kept.unmount();
    page({ reviewAccount: true });
    expect(document.body.textContent).toContain(pageParagraph(false));
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(document.body.textContent).not.toContain("backups");
  });

  it("loads no security check and asks the server nothing, even with a site key", () => {
    const fake = installFakeTurnstile({ tokens: ["never-used"] });
    try {
      page({ reviewAccount: true, checkSiteKey: "1x00000000000000000000BB" });
      expect(fake.renders).toBe(0);
      expect(sent).toEqual([]);
    } finally {
      delete window.turnstile;
    }
  });

  it("is the out-of-date notice when the tab is another account's now", () => {
    render(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, stale: true } }, createElement(DeleteAccountScreen, { owner: OWNER, email: EMAIL, items: 3, authenticator: false, reviewAccount: true })));
    expect(screen.getByRole("heading", { name: "This tab is out of date" })).toBeTruthy();
    expect(document.body.textContent).not.toContain(REVIEW_ACCOUNT_LINE);
  });

  it("says why, as information in the error area, when the account was marked after the page loaded", async () => {
    mocks.deleteAccount.mockResolvedValue({ ok: false, error: "review_account" });
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    const area = screen.getByRole("button", { name: "Delete account" }).parentElement!.previousElementSibling!;
    await vi.waitFor(() => expect(area.textContent).toBe(REVIEW_ACCOUNT_TEXT));
    const line = area.querySelector("p")!;
    expect(line.className).toBe("flex items-start gap-2 text-label text-foreground");
    expect(area.innerHTML).not.toContain("danger");
    expect(within(area as HTMLElement).queryByRole("button")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(mocks.markSignedOut).not.toHaveBeenCalled();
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
    await vi.waitFor(() => expect(button.textContent).toBe("Email me a code in 0:49"));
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
    expect(screen.getByRole("button", { name: /Send a new code/ }).textContent).toBe("Send a new code in 0:49");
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
    expect(resend.textContent).toBe("Send a new code in 0:06");
    await act(async () => void (await vi.advanceTimersByTimeAsync(7_000)));
    expect(resend.textContent).toBe("Send a new code");
    expect(document.querySelector('p[role="status"]')?.textContent).toBe("You can send a new code now.");
    otpReply = () => new Response("{}", { status: 200 });
    const before = sent.length;
    await user.click(resend);
    await vi.waitFor(() => expect(sent.length).toBe(before + 2));
  });
});

// USE-103: Cloudflare's widget, stood in for by tests/fake-turnstile.ts.
describe("the security check", () => {
  const SITE_KEY = "1x00000000000000000000BB";
  const BUSY_WORDS = "Couldn't send a code right now. Nothing was deleted. Wait a few minutes, then try again.";
  const captchaFailed = () => Response.json({ code: 400, error_code: "captcha_failed", msg: "captcha protection: request disallowed" }, { status: 400 });

  afterEach(() => {
    delete window.turnstile;
  });

  it("has no slot, and sends no token, without a site key", async () => {
    const fake = installFakeTurnstile({ tokens: ["never-used"] });
    await toCodeView();
    expect(fake.renders).toBe(0);
    expect(otpBodies).toEqual([{ email: EMAIL, create_user: false }]);
  });

  it("draws the widget once, with the delete action, below the code line and then below the warning line, sending a fresh token each time", async () => {
    const fake = installFakeTurnstile({ tokens: ["first-token", "second-token"] });
    const user = userEvent.setup();
    page({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    expect(fake.options?.action).toBe("delete_account");
    const slot = fake.containers[0].parentElement!;
    // Hidden: no room, no tab stop, and at most 400px from 768px when it shows.
    expect(slot.hasAttribute("inert")).toBe(true);
    expect(slot.className).not.toContain("mt-4");
    expect(slot.className).toContain("md:max-w-[400px]");
    // View 1: after the code line, before the error area and "Email me a code".
    const codeLine = screen.getByText(/We'll email a code to/);
    const ask = screen.getByRole("button", { name: "Email me a code" });
    expect(codeLine.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.nextElementSibling?.getAttribute("role")).toBe("alert");

    await user.click(ask);
    await screen.findByRole("heading", { level: 1, name: "Enter the code from your email" });
    expect(otpBodies[0]).toEqual({ email: EMAIL, create_user: false, gotrue_meta_security: { captcha_token: "first-token" } });
    // View 2: the same widget, never drawn again, after the warning line and above the whole button group.
    expect(fake.renders).toBe(1);
    expect(fake.removes).toBe(0);
    expect(fake.containers[0].parentElement).toBe(slot);
    expect(screen.getByText("This can't be undone.").compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.nextElementSibling?.getAttribute("role")).toBe("alert");
    expect(slot.compareDocumentPosition(screen.getByRole("button", { name: "Delete account" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // "Send a new code" takes a fresh one.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    const resend = await screen.findByRole("button", { name: "Send a new code" });
    await user.click(resend);
    await waitFor(() => expect(otpBodies).toHaveLength(2));
    expect(otpBodies[1]).toEqual({ email: EMAIL, create_user: false, gotrue_meta_security: { captcha_token: "second-token" } });
    expect(fake.renders).toBe(1);
  });

  it.each([
    ["a failed security check, with a token sent", captchaFailed, ["a-token"], false, BUSY_WORDS],
    ["the network address's limit, with a token sent", () => Response.json({ error_code: "over_request_rate_limit" }, { status: 429 }), ["a-token"], false, BUSY_WORDS],
    ["a failed security check, the check didn't load", captchaFailed, [], true, DELETE_CHECK_UNAVAILABLE_MESSAGE],
    ["the network address's limit, the check didn't load", () => Response.json({ error_code: "over_request_rate_limit" }, { status: 429 }), [], true, DELETE_CHECK_UNAVAILABLE_MESSAGE],
    // Read after the address: the service's own busy, whatever the widget did.
    ["the hour's emails used up, the check didn't load", () => Response.json({ error_code: "over_email_send_rate_limit", msg: "Email rate limit exceeded" }, { status: 429 }), [], true, BUSY_WORDS],
  ] as const)("on view 1, answers %s in the error area, with focus kept on Email me a code", async (_name, reply, tokens, fails, words) => {
    otpReply = reply;
    const fake = installFakeTurnstile({ tokens: [...tokens] });
    const user = userEvent.setup();
    page({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    if (fails) fake.fail();
    const ask = screen.getByRole("button", { name: "Email me a code" });
    await user.click(ask);
    const area = await screen.findByRole("alert");
    await waitFor(() => expect(area.textContent).toBe(words));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Delete your account");
    expect(document.activeElement).toBe(ask);
    expect(otpBodies).toHaveLength(1);
    expect("gotrue_meta_security" in otpBodies[0]).toBe(tokens.length > 0);
  });

  it("on view 2, a refused Send a new code answers in view 2's error area, keeps the typed code, and doesn't say again that a new code can be sent", async () => {
    const fake = installFakeTurnstile({ tokens: ["first-token"] });
    const user = userEvent.setup();
    page({ checkSiteKey: SITE_KEY });
    await waitFor(() => expect(fake.renders).toBe(1));
    await user.click(screen.getByRole("button", { name: "Email me a code" }));
    await screen.findByRole("heading", { level: 1, name: "Enter the code from your email" });
    const field = screen.getByLabelText("10-digit code");
    await user.type(field, "01234");

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    const resend = await screen.findByRole("button", { name: "Send a new code" });
    const said = document.querySelector<HTMLElement>('p[role="status"]')!;
    await waitFor(() => expect(said.textContent).toBe("You can send a new code now."));
    const heard: string[] = [];
    new MutationObserver(() => heard.push(said.textContent ?? "")).observe(said, { childList: true, characterData: true, subtree: true });

    fake.fail();
    otpReply = captchaFailed;
    await user.click(resend);
    expect(await screen.findByText(DELETE_CHECK_UNAVAILABLE_MESSAGE)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Enter the code from your email");
    expect(screen.getByLabelText("10-digit code")).toBe(field);
    expect((field as HTMLInputElement).value).toBe("01234");
    expect(document.activeElement).toBe(resend);
    expect(resend.textContent).toBe("Send a new code");
    expect(heard).toEqual([]);
    expect(said.textContent).toBe("You can send a new code now.");
  });

  it("marks Email me a code busy while a press waits on a box that isn't finished, says what to do, and then that the check wasn't finished", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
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
    otpReply = captchaFailed;
    const fake = installFakeTurnstile();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({ checkSiteKey: SITE_KEY });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    vi.spyOn(fake.containers[0], "getBoundingClientRect").mockReturnValue({ height: 65 } as DOMRect);
    act(() => {
      fake.options?.["before-interactive-callback"]();
      measure();
    });
    const group = screen.getByRole("group", { name: "Security check" });
    expect(group.className).toContain("mt-4");

    const ask = screen.getByRole("button", { name: "Email me a code" });
    await user.click(ask);
    expect(within(group).getByRole("status").textContent).toBe(CHECK_WAITING_MESSAGE);
    expect(ask.textContent).toBe("Sending…");
    expect(ask.getAttribute("aria-disabled")).toBe("true");
    expect(ask.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(ask);
    expect(sent).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(otpBodies).toEqual([{ email: EMAIL, create_user: false }]);
    expect(await screen.findByText(DELETE_CHECK_UNFINISHED_MESSAGE)).toBeTruthy();
    expect(within(group).getByRole("status").textContent).toBe("");
    expect(document.activeElement).toBe(ask);
    vi.useRealTimers();
  });
});

// The out-of-date notice in place of the page (USE-248, docs/DESIGN.md
// "Out-of-date notice"): focus goes to its heading in the task that puts it
// up, and the heading is read with the paragraph as its description, which
// says that no account was deleted, so the notice is no alert as well.
describe("the out-of-date notice in place of the page", () => {
  /** Focused on its heading, described by the paragraph with the page's sentence at its end, and no alert besides. */
  function expectReadFromHeading(focused: Element | null) {
    const heading = screen.getByRole("heading", { name: "This tab is out of date" });
    expect(focused).toBe(heading);
    expect(document.activeElement).toBe(heading);
    expect(
      screen.getByRole("heading", {
        name: "This tab is out of date",
        description: "You're signed in to a different account now. Reload to see that account's items. No account was deleted.",
      }),
    ).toBe(heading);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  }

  it('after "Email me a code": focus is on its heading from the task that puts it up', async () => {
    sessionReply = () => new Response("{}", { status: 409 });
    page();
    const send = screen.getByRole("button", { name: "Email me a code" });
    send.focus();
    expectReadFromHeading(await focusWhenGone(send, () => send.click()));
  });

  it('after "Delete account" on the code view: focus is on its heading from the task that puts it up', async () => {
    let finish!: (result: DeleteAccountResult) => void;
    mocks.deleteAccount.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = await toCodeView();
    await user.type(screen.getByLabelText("10-digit code"), CODE);
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    const busy = await screen.findByRole("button", { name: "Deleting…" });
    expect(document.activeElement).toBe(busy);
    expectReadFromHeading(await focusWhenGone(busy, () => finish({ ok: false, error: "account_changed" })));
  });
});
