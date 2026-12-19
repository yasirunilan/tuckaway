import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SignOutEverywhereResult } from "@/lib/auth/actions";

import { SignOutEverywhere } from "./sign-out-everywhere";

// USE-187: "Sign out everywhere" on a settings page that is left while
// "Signing out…" shows. The router hides the page, and the sheet's clean-up
// closes its dialog. Chrome sends that close's `close` event later, as a task
// of its own: after the commit that hid the page, and before React draws the
// hidden page again, so the dialog's close handler still sees the sheet open
// and at work. Opened again there, the dialog stayed open for good, since a
// hidden page runs no effects: modal over the whole document, with the page
// shown next inert behind it. happy-dom sends `close` at once, inside that
// commit, where React hands it to no handler, so here close() sends it later,
// as Chrome does.

const server = vi.hoisted(() => ({ answer: null as ((result: SignOutEverywhereResult) => void) | null }));
vi.mock("@/lib/auth/actions", () => ({
  signOutEverywhere: () =>
    new Promise<SignOutEverywhereResult>((resolve) => {
      server.answer = resolve;
    }),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const noop = () => {};

const page = (mode: "visible" | "hidden", strict: boolean) => {
  const kept = createElement(
    Activity,
    { mode } as ActivityProps,
    createElement(SignOutEverywhere, { owner: OWNER, activeTokens: 0, importOnDevice: false, authenticator: "off", onAccountChanged: noop, onSeeTokens: noop }),
  );
  return strict ? createElement(StrictMode, null, kept) : kept;
};
// Opened by showModal() only, so an open one is modal: everything outside it is inert.
const openDialogs = () => [...document.querySelectorAll("dialog")].filter((dialog) => dialog.open);

beforeEach(() => {
  vi.useFakeTimers();
  server.answer = null;
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
    if (!this.open) return;
    this.removeAttribute("open");
    setTimeout(() => {
      this.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
      this.dispatchEvent(new Event("close"));
    }, 0);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Opens the sheet and presses its "Sign out everywhere": the call is on its way. */
async function signOutEverywhere() {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  const [dialog] = openDialogs();
  await user.click(within(dialog).getByRole("button", { name: "Sign out everywhere" }));
  expect(within(dialog).getByRole("button", { name: "Signing out…" })).toBeTruthy();
  expect(server.answer).not.toBeNull();
  return dialog;
}

describe.each([
  ["without Strict Mode", false],
  ["in Strict Mode", true],
])("Sign out everywhere, on a page left while it signs out, %s", (_mode, strict) => {
  /** Back or Forward: the router hides or shows the page in one commit, the dialog's events come next, and then React draws the hidden page. */
  async function go(view: ReturnType<typeof render>, mode: "visible" | "hidden") {
    await act(async () => {
      flushSync(() => view.rerender(page(mode, strict)));
      await vi.advanceTimersByTimeAsync(10);
    });
  }

  it("leaves no dialog open, also when signing out then fails", async () => {
    const view = render(page("visible", strict));
    await signOutEverywhere();
    await go(view, "hidden");
    expect(openDialogs()).toEqual([]);

    await act(async () => {
      server.answer?.({ ok: false, error: "failed" });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(openDialogs()).toEqual([]);

    await go(view, "visible");
    expect(openDialogs()).toEqual([]);
    expect(screen.getByRole("button", { name: "Sign out everywhere" })).toBeTruthy();
  });

  // What the close handler is for, which stays: on a page that is shown, the
  // browser closes the dialog itself while it signs out, as after a second
  // close request with no press in between. The sheet comes back, also once
  // the page has been left and shown again.
  it("closed by the browser on a page shown again, comes back while it signs out", async () => {
    const view = render(page("visible", strict));
    await go(view, "hidden");
    await go(view, "visible");
    const dialog = await signOutEverywhere();
    await act(async () => {
      dialog.close();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(dialog.open).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Signing out…" })).toBeTruthy();
  });
});
