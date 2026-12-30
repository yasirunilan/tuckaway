import { act, render, within } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_SETTING_LOAD_TEXT } from "@/lib/auth/busy-words";

import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// What is said when "Try again" in Settings brings another failure, or finds
// the session gone (USE-392). Focus goes to a button or a link as the answer
// shows (./try-again-focus.page.test.ts), and TalkBack drops what waits to be
// said as it lands there. So the message is said by a hidden alert 2 seconds
// later (src/components/late-alert.tsx), once for each press. Whether TalkBack
// says it is heard on a phone or an emulator, never here.

// Each server function answers only when the test lets it.
const server = vi.hoisted(() => ({ waiting: [] as ((result: unknown) => void)[] }));
const held = () => new Promise((resolve) => server.waiting.push(resolve));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: () => held(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: () => held(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: () => held() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: () => held(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const NOW = Date.parse("2026-12-05T12:00:00Z");
const SIGNED_OUT = "You've been signed out. Sign in again to continue.";
const UNREADABLE = "Couldn't load this setting. Check your connection and try again.";

/** The settings page with nothing that could be read, and the section under `heading`. */
function draw(heading: string): HTMLElement {
  render(
    createElement(
      SaveProvider,
      null,
      createElement(SettingsScreen, {
        owner: "11111111-1111-4111-8111-111111111111",
        email: "owner@example.com",
        initial: null,
        skipAiByDefault: null,
        searchSendsQueries: false,
        secondStep: null,
        signedInAt: null,
        serverNow: NOW,
        limits: null,
        importOnDevice: false,
      }),
    ),
  );
  return document.querySelector<HTMLElement>(`section[aria-labelledby="${heading}"]`)!;
}

const settle = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** For 10 seconds nothing is said: in steps, so that each text is drawn. */
async function expectSilence(section: HTMLElement) {
  for (let step = 0; step < 40; step += 1) {
    await settle(250);
    expect(said(section)).toBe("");
  }
}
/** What the section's alerts hold now. */
const said = (section: HTMLElement) => [...section.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent).join("");

/** "Try again" pressed with focus on it, and answered. */
async function press(section: HTMLElement, result: unknown) {
  const button = within(section).getByRole("button", { name: /^Try again/ });
  act(() => button.focus());
  act(() => button.click());
  expect(server.waiting).toHaveLength(1);
  await act(async () => server.waiting.shift()!(result));
}

/** Nothing for 2 seconds, then the words for 1.5, and never again. */
async function expectSaidOnce(section: HTMLElement, words: string) {
  expect(within(section).getByText(words).closest('[role="alert"]')).toBeNull();
  await settle(1_900);
  expect(said(section)).toBe("");
  await settle(200);
  expect(said(section)).toBe(words);
  await settle(1_500);
  await expectSilence(section);
}

beforeEach(() => {
  server.waiting.length = 0;
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

describe('what "Try again" in Settings says (USE-392)', () => {
  it.each([
    ["Don't analyze new items", "new-items-heading"],
    ["capture tokens", "tokens-heading"],
    ["limits", "limits-heading"],
    ["the authenticator app", "sign-in-heading"],
  ])("signed out, in %s: the message, once, after focus has gone to the link", async (_name, heading) => {
    const section = draw(heading);
    await press(section, { ok: false, error: "signed_out" });
    expect(document.activeElement).toBe(within(section).getByRole("link", { name: "Sign in again" }));
    await expectSaidOnce(section, SIGNED_OUT);
  });

  it.each([
    ["another failure", { ok: false, error: "failed" }, UNREADABLE],
    ["a busy answer", { ok: false, error: "session_busy" }, BUSY_SETTING_LOAD_TEXT],
  ])("Don't analyze new items, %s: the message, once for each press, after focus has gone back to the button", async (_name, result, words) => {
    const section = draw("new-items-heading");
    for (let presses = 0; presses < 2; presses += 1) {
      await press(section, result);
      expect(document.activeElement).toBe(within(section).getByRole("button", { name: /^Try again/ }));
      await expectSaidOnce(section, words);
    }
  });

  it("Don't analyze new items says nothing of what the page came with", async () => {
    const section = draw("new-items-heading");
    expect(within(section).getByText(UNREADABLE)).toBeTruthy();
    await expectSilence(section);
  });
});
