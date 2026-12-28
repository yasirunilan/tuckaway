import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import type { TokenSummary } from "@/lib/tokens/types";

import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// The handle at the top of Settings' sheets (USE-320; docs/DESIGN.md, A3's
// "Sheet"): there while a tap on the dimmed page closes the sheet, gone while
// the sheet works, back when it stays open, and never on a new token's sheet
// or while the authenticator app's key shows. Sizes are checked in Chrome, in
// tests/built/control-shapes.test.ts.

const server = vi.hoisted(() => ({
  createToken: vi.fn(),
  listTokens: vi.fn(),
  revokeToken: vi.fn(),
  startSecondStep: vi.fn(),
  signOutEverywhere: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, replace() {}, push() {} }) }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: server.createToken, listTokens: server.listTokens, revokeToken: server.revokeToken }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: server.signOutEverywhere, signInAgain: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: server.startSecondStep, confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-28T12:00:00Z");
const TOKEN: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-12-01T09:00:00Z", lastUsedAt: null, revokedAt: null };

function draw() {
  const props = { owner: OWNER, email: "owner@example.com", initial: [TOKEN], skipAiByDefault: false, searchSendsQueries: false, secondStep: { on: false, since: null }, signedInAt: NOW, serverNow: NOW, limits: null };
  render(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(SettingsScreen, props)));
}

/** A server function that answers only when told to. */
function held(call: ReturnType<typeof vi.fn>) {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  call.mockImplementation(() => promise);
  return { answer: (value: unknown) => act(async () => resolve(value)), fail: () => act(async () => reject(new Error("made up"))) };
}

const sheet = () => document.querySelector<HTMLElement>("dialog[open]")!;
const handle = () => sheet().querySelector("[data-sheet-handle]");

beforeEach(() => {
  for (const call of Object.values(server)) call.mockReset();
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => new Response(null, { status: 204 })));
  return () => vi.unstubAllGlobals();
});

describe("the handle on Settings' sheets", () => {
  it("creating a token: there, gone while it works, back after a failure, and none once the token shows", async () => {
    const user = userEvent.setup();
    draw();
    await user.click(screen.getByRole("button", { name: "Create a token" }));
    // Decoration: a screen reader skips it and the keyboard never stops there.
    expect(handle()?.getAttribute("aria-hidden")).toBe("true");
    expect(handle()?.hasAttribute("tabindex")).toBe(false);
    await user.type(within(sheet()).getByRole("textbox"), "Made-up tablet");

    const failing = held(server.createToken);
    await user.click(screen.getByRole("button", { name: "Create token" }));
    expect(screen.getByRole("button", { name: "Creating…" })).toBeTruthy();
    expect(handle()).toBeNull();
    await failing.fail();
    expect(handle()).not.toBeNull();

    server.createToken.mockResolvedValue({ ok: true, id: "00000000-0000-4000-8000-000000000002", token: "a made-up token" });
    await user.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByRole("button", { name: "Copy token" });
    expect(handle()).toBeNull();
  });

  it("revoking a token and signing out everywhere: gone while they work, back after a failure", async () => {
    const user = userEvent.setup();
    draw();
    for (const [opener, confirm, call] of [
      [/^Revoke/, "Revoke token", server.revokeToken],
      ["Sign out everywhere", "Sign out everywhere", server.signOutEverywhere],
    ] as const) {
      await user.click(screen.getByRole("button", { name: opener }));
      expect(handle()).not.toBeNull();
      const failing = held(call);
      await user.click(within(sheet()).getByRole("button", { name: confirm }));
      expect(call).toHaveBeenCalledTimes(1);
      expect(handle()).toBeNull();
      await failing.fail();
      expect(handle()).not.toBeNull();
      await user.click(within(sheet()).getByRole("button", { name: "Cancel" }));
    }
  });
});
