import { act, render, screen, within } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TokenSummary } from "@/lib/tokens/types";

import { focusWhenDrawn, focusWhenGone } from "../../../../tests/focus-when-gone";
import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// Where focus is as each answer about a capture token is drawn (USE-399,
// docs/DESIGN.md, Accessibility checks): in its new place by the end of the
// task that draws it. The step the answer replaces takes its button with it,
// and in a sheet that closes nothing can have focus.

// Each server function answers only when the test lets it.
const server = vi.hoisted(() => ({ waiting: [] as ((result: unknown) => void)[] }));
const held = () => new Promise((resolve) => server.waiting.push(resolve));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: unknown; children?: ReactNode }) => createElement("a", { href: String(href) }, children) }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: () => held(), listTokens: vi.fn(), revokeToken: () => held() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const PHONE: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-11-28T09:00:00Z", lastUsedAt: null, revokedAt: null };

const openSheet = () => [...document.querySelectorAll("dialog")].find((dialog) => dialog.open)!;
const answer = (result: unknown) => () => server.waiting.shift()!(result);
const press = (element: HTMLElement) => act(async () => (element.focus(), element.click()));

beforeEach(() => {
  server.waiting = [];
  render(
    createElement(
      SaveProvider,
      null,
      createElement(SettingsScreen, {
        owner: "11111111-1111-4111-8111-111111111111",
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
      }),
    ),
  );
});

describe("the capture token's sheet moves focus in the task that draws the change (USE-399)", () => {
  it("to the heading over the new token, which takes the place of the button that made it", async () => {
    await press(screen.getByRole("button", { name: "Create a token" }));
    const field = within(openSheet()).getByRole("textbox");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Made-up tablet");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const create = within(openSheet()).getByRole("button", { name: "Create token" });
    await press(create);
    const focused = await focusWhenGone(create, answer({ ok: true, id: "00000000-0000-4000-8000-000000000002", token: "made-up-token" }));
    expect(focused).toBe(within(openSheet()).getByRole("heading"));
    expect(focused?.textContent).toBe("Copy your token");
    expect(document.activeElement).toBe(focused);
  });

  it.each([
    ["the row of the token that was revoked", { ok: true }, () => document.getElementById(`token-row-${PHONE.id}`)],
    ['"Create a token", when the token was already gone', { ok: false, error: "not_found" }, () => screen.getByRole("button", { name: "Create a token" })],
  ])("as the sheet closes, to %s", async (_where, result, target) => {
    await press(screen.getByRole("button", { name: "Revoke Made-up phone" }));
    const sheet = openSheet();
    await press(within(sheet).getByRole("button", { name: /^Revoke/ }));
    expect(server.waiting).toHaveLength(1);
    // Closing, the sheet is inert at once: a browser takes focus from the button in it.
    let open: boolean | null = null;
    const focused = await focusWhenDrawn(() => sheet.inert && ((open ??= sheet.open), true), answer(result));
    expect(open).toBe(false);
    expect(focused).not.toBeNull();
    expect(focused).toBe(target());
    expect(document.activeElement).toBe(focused);
  });
});
