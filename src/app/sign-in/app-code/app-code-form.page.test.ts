import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APP_CODE_BUSY_MESSAGE, APP_CODE_VIEWS, APP_CODE_WRONG_MESSAGE } from "@/lib/auth/second-step-state";
import { FakeCacheStorage } from "@/lib/share/fake-caches";
import { allOf, FIRST, keepFor, remember, REMEMBERED, SECOND } from "@/lib/share/fake-kept";
import { SHARE_CACHE } from "@/lib/share/store";

import { focusWhenGone } from "../../../../tests/focus-when-gone";
import { clickTwiceAtOnce, enterTwiceAtOnce, holdReplies } from "../../../../tests/quick-second-press";

import { AppCodeForm } from "./app-code-form";

// The app-code step of sign-in on a simulated page. Its words and fields, as
// the browser is first sent them, are checked in app-code-form.test.ts.

const auth = vi.hoisted(() => ({ verifyAppCode: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ verifyAppCode: auth.verifyAppCode, signInAgain: auth.signInAgain }));

// USE-278: "Sign in" is a busy button while the code is checked
// (docs/DESIGN.md, "Busy button"). A second press sends nothing, even one
// that comes before "Signing in…" is drawn: it would check the code again,
// and its answer could replace the first one's.
describe("the app-code step, a quick second press on Sign in", () => {
  let check: ReturnType<typeof holdReplies>;
  beforeEach(() => {
    auth.verifyAppCode.mockReset();
    check = holdReplies(auth.verifyAppCode);
  });
  afterEach(async () => {
    while (check.waiting > 0) await check.answer({ answer: "busy" });
  });

  async function draw() {
    const user = userEvent.setup();
    render(createElement(AppCodeForm, { next: "/", email: "someone@example.com", timedOut: false, contactEmail: null }));
    const field = screen.getByRole("textbox", { name: "6-digit code" }) as HTMLInputElement;
    await user.type(field, "123456");
    return { user, field };
  }

  it("checks the code once for two clicks, and again for a press after the answer, with focus on Sign in", async () => {
    const { user } = await draw();
    const button = screen.getByRole("button", { name: "Sign in" });
    button.focus();
    await clickTwiceAtOnce(button);
    expect(auth.verifyAppCode).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe("Signing in…");
    expect(button.getAttribute("aria-disabled")).toBe("true");

    // React would have queued a second check behind the first: none was.
    await check.answer({ answer: "busy" });
    expect(auth.verifyAppCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(APP_CODE_BUSY_MESSAGE)).toBeTruthy();
    expect(button.textContent).toBe("Sign in");
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(button);

    await user.click(button);
    expect(auth.verifyAppCode).toHaveBeenCalledTimes(2);
  });

  it("checks the code once for Enter twice in the field, and again for Enter after the answer, a wrong code that puts focus in the field", async () => {
    const { user, field } = await draw();
    await enterTwiceAtOnce(field);
    expect(auth.verifyAppCode).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Signing in…" }).getAttribute("aria-disabled")).toBe("true");

    await check.answer({ answer: "wrong" });
    expect(auth.verifyAppCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(APP_CODE_WRONG_MESSAGE)).toBeTruthy();
    expect(document.activeElement).toBe(field);

    await user.keyboard("{Enter}");
    expect(auth.verifyAppCode).toHaveBeenCalledTimes(2);
  });
});

// USE-399, docs/DESIGN.md, Accessibility checks: focus moves in the task that
// draws the change. The form's button goes with the form.
describe("the app-code step, when a view takes the form's place", () => {
  it.each(["too_late", "ended"] as const)("has focus on its heading from the task that draws it: %s", async (answer) => {
    let reply: (value: unknown) => void = () => {};
    auth.verifyAppCode.mockReset().mockImplementation(() => new Promise((resolve) => (reply = resolve)));
    const user = userEvent.setup();
    render(createElement(AppCodeForm, { next: "/", email: "someone@example.com", timedOut: false, contactEmail: null }));
    await user.type(screen.getByRole("textbox", { name: "6-digit code" }), "123456");
    const button = screen.getByRole("button", { name: "Sign in" });
    await user.click(button);
    act(() => button.focus());
    const focused = await focusWhenGone(button, () => reply({ answer }));
    expect(focused).toBe(screen.getByRole("heading", { level: 1, name: APP_CODE_VIEWS[answer].heading }));
    expect(document.activeElement).toBe(focused);
  });
});

// USE-389: the same person signs straight back in, so what this phone keeps to
// be saved later waits for them. Only which account was signed in is forgotten,
// before the session ends.
describe("the app-code step, leaving it for the email step", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["Use a different account", false],
    ["Start again", true],
  ])("%s forgets which account was signed in here, and nothing else goes", async (label, timedOut) => {
    const storage = new FakeCacheStorage();
    const cache = await storage.open(SHARE_CACHE);
    const kept = [...allOf(await keepFor(cache, FIRST, Date.now())), ...allOf(await keepFor(cache, SECOND, Date.now()))].sort();
    await remember(cache, FIRST);
    expect(cache.paths()).toContain(REMEMBERED);
    vi.stubGlobal("caches", storage);
    let asItEnds: string[] = [];
    auth.signInAgain.mockReset().mockImplementation(async () => void (asItEnds = cache.paths()));

    render(createElement(AppCodeForm, { next: "/", email: "someone@example.com", timedOut, contactEmail: null }));
    await userEvent.setup().click(screen.getByRole("button", { name: label }));
    await vi.waitFor(() => expect(auth.signInAgain).toHaveBeenCalledOnce());
    expect(asItEnds).toEqual(kept);
    expect(cache.paths()).toEqual(kept);
  });
});
