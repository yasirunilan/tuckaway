import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TokenSummary } from "@/lib/tokens/types";

import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// USE-201, "Done when" 4: the capture token sheet and the authenticator app's
// sheet, on a settings page left while a step shows that may not be closed.
// The router hides the page, and each sheet's clean-up marks it hidden and
// closes the dialog. Chrome sends that close's `close` event later, as a task
// of its own, before React draws the hidden page again, so the close handler
// still sees the step open. Its guard, the hidden mark, keeps it closed:
// without it, the handler opened the dialog again, modal on a page that runs
// no effects, over the page shown next (USE-187). happy-dom sends `close` at
// once, inside the commit, where React hands it to no handler, so here
// close() sends it later, as Chrome does.

const server = vi.hoisted(() => ({ createToken: vi.fn(), startSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: unknown; children?: ReactNode }) => createElement("a", { href: String(href) }, children) }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: server.createToken, listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: server.startSecondStep, confirmSecondStep: vi.fn(), cancelSecondStepSetup: server.cancelSecondStepSetup, turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const PHONE: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-11-28T09:00:00Z", lastUsedAt: null, revokedAt: null };
const TOKEN = "made-up-token-shown-once";
const SETUP = { ok: true, factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", qrSvg: "<svg xmlns='http://www.w3.org/2000/svg'/>", link: null, replacedUnfinished: false };
const KEY_SHOWN = "JBSW Y3DP EHPK 3PXP";

const page = (mode: "visible" | "hidden", strict: boolean) => {
  const screen = createElement(SettingsScreen, {
    owner: OWNER,
    email: "owner@example.com",
    initial: [PHONE],
    skipAiByDefault: false,
    searchSendsQueries: false,
    secondStep: { on: false, since: null },
    signedInAt: Date.now(),
    serverNow: Date.now(),
    limits: null,
    importOnDevice: false,
    phone: false,
  });
  const kept = createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement("main", null, screen)));
  return strict ? createElement(StrictMode, null, kept) : kept;
};
// Opened by showModal() only, so an open one is modal: everything outside it is inert.
const openDialogs = () => [...document.querySelectorAll("dialog")].filter((dialog) => dialog.open);

beforeEach(() => {
  vi.useFakeTimers();
  server.createToken.mockReset();
  server.startSecondStep.mockReset();
  server.cancelSecondStepSetup.mockReset().mockReturnValue(new Promise(() => {}));
  // The setup's key picture is drawn from an object URL, which the simulated page lacks.
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:made-up", revokeObjectURL: () => {} }));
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
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function press(button: HTMLElement) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(button);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** "Create a token", a label, "Create token": the token, shown once. */
async function showToken() {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  server.createToken.mockResolvedValue({ ok: true, id: "00000000-0000-4000-8000-000000000002", token: TOKEN });
  await press(screen.getByRole("button", { name: "Create a token" }));
  const [sheet] = openDialogs();
  await user.type(within(sheet).getByRole("textbox"), "Made-up tablet");
  await press(within(sheet).getByRole("button", { name: "Create token" }));
  return TOKEN;
}

/** "Turn on authenticator app", "Continue": the setup key. */
async function showSetupKey() {
  server.startSecondStep.mockResolvedValue(SETUP);
  await press(screen.getByRole("button", { name: "Turn on authenticator app" }));
  await press(screen.getByRole("button", { name: "Continue" }));
  return KEY_SHOWN;
}

describe.each([
  ["without Strict Mode", false],
  ["in Strict Mode", true],
])("a settings sheet that may not be closed, on a page left, %s", (_mode, strict) => {
  /** Back or Forward: the router hides or shows the page in one commit, the dialog's events come next, and then React draws the hidden page. */
  async function go(view: ReturnType<typeof render>, mode: "visible" | "hidden") {
    await act(async () => {
      flushSync(() => view.rerender(page(mode, strict)));
      await vi.advanceTimersByTimeAsync(10);
    });
  }

  it.each([
    ["the capture token sheet, showing the token once", showToken],
    ["the authenticator app's sheet, showing its setup key", showSetupKey],
  ])("%s: stays closed while the page is hidden and when it is shown again, and what it showed is gone", async (_sheet, show) => {
    const view = render(page("visible", strict));
    const secret = await show();
    // The positive case: the step is open, and shows what it holds.
    expect(openDialogs()).toHaveLength(1);
    expect(openDialogs()[0].textContent).toContain(secret);

    await go(view, "hidden");
    expect(openDialogs()).toEqual([]);

    await go(view, "visible");
    expect(openDialogs()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(openDialogs()).toEqual([]);
    expect(document.body.textContent).not.toContain(secret);
  });

  it("the authenticator app's setup, answered once the page is hidden: never shown, and removed", async () => {
    let answer: (value: typeof SETUP) => void = () => {};
    server.startSecondStep.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = render(page("visible", strict));
    await press(screen.getByRole("button", { name: "Turn on authenticator app" }));
    await press(screen.getByRole("button", { name: "Continue" }));
    expect(server.startSecondStep).toHaveBeenCalledTimes(1);

    await go(view, "hidden");
    await act(async () => {
      answer(SETUP);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(server.cancelSecondStepSetup).toHaveBeenCalledWith(OWNER, SETUP.factorId);
    await go(view, "visible");
    expect(openDialogs()).toEqual([]);
    expect(document.body.textContent).not.toContain(KEY_SHOWN);
  });
});
