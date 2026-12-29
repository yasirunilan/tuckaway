import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SignOutEverywhereResult } from "@/lib/auth/actions";
import { BUSY_SIGN_OUT_EVERYWHERE_TEXT } from "@/lib/auth/busy-words";
import { PROBLEM_TEXT } from "@/lib/auth/sign-out-everywhere";

import { focusWhenDrawn } from "../../../../tests/focus-when-gone";
import { renderKept } from "../../../../tests/kept-page";
import { STEP_MARK } from "../page-change";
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
//
// USE-201: a sheet whose call is out keeps its state through the hide, and
// one whose failure lands while it is closed keeps that failure. Shown again,
// it opens by itself: busy, on "Signing out…", or with the failure, on
// "Cancel" and with its words a moment later (docs/DESIGN.md, "Sign out
// everywhere (USE-48)").

const server = vi.hoisted(() => ({
  answer: null as ((result: SignOutEverywhereResult) => void) | null,
  fail: null as ((error: Error) => void) | null,
}));
vi.mock("@/lib/auth/actions", () => ({
  signOutEverywhere: () =>
    new Promise<SignOutEverywhereResult>((resolve, reject) => {
      server.answer = resolve;
      server.fail = reject;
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
  server.fail = null;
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

  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  /** The sheet's own alert region, which holds its failure line. */
  const alertIn = (dialog: HTMLElement) => within(dialog).getByRole("alert");

  it.each([
    ["a server error", () => server.answer?.({ ok: false, error: "failed" }), PROBLEM_TEXT.server_error],
    ["Tuckaway being busy (B24)", () => server.fail?.(new Error("session_busy")), BUSY_SIGN_OUT_EVERYWHERE_TEXT],
  ])("leaves no dialog open while the page is hidden, also when signing out then fails with %s; shown again, the sheet opens by itself with the failure, on Cancel, and its words a moment after", async (_how, fail, words) => {
    const view = render(page("visible", strict));
    await signOutEverywhere();
    await go(view, "hidden");
    expect(openDialogs()).toEqual([]);

    await act(async () => {
      fail();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(openDialogs()).toEqual([]);

    await go(view, "visible");
    const [dialog] = openDialogs();
    expect(dialog).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(alertIn(dialog).textContent).toBe("");
    await wait(100);
    expect(alertIn(dialog).textContent).toContain(words);
    expect(within(dialog).getByRole("button", { name: "Sign out everywhere" }).getAttribute("aria-disabled")).toBeNull();

    // Seen and closed, it is not kept again: not even once it is opened afresh, and left untouched.
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await go(view, "hidden");
    await go(view, "visible");
    await wait(1_000);
    expect(openDialogs()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    expect(openDialogs()).toHaveLength(1);
    expect(alertIn(openDialogs()[0]).textContent).toBe("");
    await go(view, "hidden");
    await go(view, "visible");
    await wait(1_000);
    expect(openDialogs()).toEqual([]);
  });

  it("shown again while it signs out: opens by itself on Signing out…, and a failure then lands in it as on a page never left", async () => {
    const view = render(page("visible", strict));
    await signOutEverywhere();
    await go(view, "hidden");
    expect(openDialogs()).toEqual([]);

    await go(view, "visible");
    const [dialog] = openDialogs();
    expect(dialog).toBeTruthy();
    const busy = within(dialog).getByRole("button", { name: "Signing out…" });
    expect(document.activeElement).toBe(busy);

    await act(async () => {
      server.answer?.({ ok: false, error: "failed" });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(dialog.open).toBe(true);
    // Seen as it lands: at once, and focus stays on the button, which is the retry.
    expect(alertIn(dialog).textContent).toContain(PROBLEM_TEXT.server_error);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Sign out everywhere" }));
  });

  it("Back and Forward within a frame, its failure still unanswered: the hide's close event, come once the page is shown, leaves it to open by itself again", async () => {
    const view = render(page("visible", strict));
    await signOutEverywhere();
    await go(view, "hidden");
    await act(async () => {
      server.answer?.({ ok: false, error: "failed" });
      await vi.advanceTimersByTimeAsync(10);
    });
    await go(view, "visible");
    await wait(100);
    expect(openDialogs()).toHaveLength(1);

    await act(async () => {
      flushSync(() => view.rerender(page("hidden", strict)));
      flushSync(() => view.rerender(page("visible", strict)));
      await vi.advanceTimersByTimeAsync(10);
    });
    const [dialog] = openDialogs();
    expect(dialog).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    await wait(100);
    expect(alertIn(dialog).textContent).toContain(PROBLEM_TEXT.server_error);
  });

  it("a failure that lands while the sheet is waiting to open, as a step's fade runs, is shown a moment after it opens", async () => {
    const view = render(page("visible", strict));
    await signOutEverywhere();
    await go(view, "hidden");
    document.documentElement.setAttribute(STEP_MARK, "");
    try {
      await go(view, "visible");
      expect(openDialogs()).toEqual([]);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sign out everywhere" }));
      await act(async () => {
        server.answer?.({ ok: false, error: "failed" });
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(openDialogs()).toEqual([]);
      await act(async () => {
        document.documentElement.removeAttribute(STEP_MARK);
        await vi.advanceTimersByTimeAsync(0);
      });
    } finally {
      document.documentElement.removeAttribute(STEP_MARK);
    }
    const [dialog] = openDialogs();
    expect(dialog).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(alertIn(dialog).textContent).toBe("");
    await wait(100);
    expect(alertIn(dialog).textContent).toContain(PROBLEM_TEXT.server_error);
  });

  it("its button pressed while the kept failure waits for a step's fade: the sheet opens on Cancel with its words a moment after, as without the press", async () => {
    const view = render(page("visible", strict));
    await signOutEverywhere();
    await go(view, "hidden");
    await act(async () => {
      server.answer?.({ ok: false, error: "failed" });
      await vi.advanceTimersByTimeAsync(10);
    });
    document.documentElement.setAttribute(STEP_MARK, "");
    try {
      await go(view, "visible");
      expect(openDialogs()).toEqual([]);
      const opener = screen.getByRole("button", { name: "Sign out everywhere" });
      expect(document.activeElement).toBe(opener);
      await act(async () => {
        opener.click();
        await vi.advanceTimersByTimeAsync(10);
      });
      await act(async () => {
        document.documentElement.removeAttribute(STEP_MARK);
        await vi.advanceTimersByTimeAsync(0);
      });
    } finally {
      document.documentElement.removeAttribute(STEP_MARK);
    }
    const [dialog] = openDialogs();
    expect(dialog).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(alertIn(dialog).textContent).toBe("");
    await wait(100);
    expect(alertIn(dialog).textContent).toContain(PROBLEM_TEXT.server_error);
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

// USE-399, docs/DESIGN.md, Accessibility checks: a page shown again has focus
// nowhere, and the sheet opens by itself only in a later task.
describe("Sign out everywhere, on a page shown again while it signs out", () => {
  it("has focus on its button from the task that shows the page, then on Signing out… in the sheet", async () => {
    const show = renderKept((mode) => page(mode, false));
    const button = screen.getByRole("button", { name: "Sign out everywhere" });
    const dialog = await signOutEverywhere();
    act(() => show("hidden"));
    expect(button.closest<HTMLElement>('[style*="none"]')).not.toBeNull();
    // As a browser does when what has focus is hidden.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    const focused = await focusWhenDrawn(() => button.closest('[style*="none"]') === null, () => show("visible"));
    expect(focused).toBe(button);
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Signing out…" }));
  });
});
