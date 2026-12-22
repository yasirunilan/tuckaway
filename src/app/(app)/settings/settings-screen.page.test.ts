import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MyLimits } from "@/lib/limits/limits";

import { focusWhenGone } from "../../../../tests/focus-when-gone";
import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// The out-of-date notice in place of Settings (USE-248, docs/DESIGN.md
// "Out-of-date notice"). A press that finds the browser signed in to another
// account takes the whole screen down, a sheet and what had focus in it
// included, and focus goes to the notice's heading in the task that puts the
// notice up. The heading is read with the paragraph, and the sentence the
// press adds to it, as its description, so the notice is no alert as well.

// Each server function answers only when the test lets it.
const server = vi.hoisted(() => ({ waiting: [] as ((result: unknown) => void)[] }));
const held = () => new Promise((resolve) => server.waiting.push(resolve));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: () => held() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: () => held(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const LIMITS: MyLimits = { items: 3, itemsMax: 500, itemsToday: 1, itemsPerDay: 50, importCap: 40, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-06T00:00:00.000Z" };
const PARAGRAPH = "You're signed in to a different account now. Reload to see that account's items.";

/** The settings page as it is first drawn: no tokens, the setting off, the authenticator app off. */
function draw() {
  render(
    createElement(
      SaveProvider,
      null,
      createElement(
        "main",
        null,
        createElement(SettingsScreen, {
          owner: OWNER,
          email: "owner@example.com",
          initial: [],
          skipAiByDefault: false,
          searchSendsQueries: false,
          secondStep: { on: false, since: null },
          signedInAt: null,
          serverNow: Date.parse("2026-12-05T12:00:00Z"),
          limits: LIMITS,
          importOnDevice: false,
        }),
      ),
    ),
  );
}

/** The server's answer to the press that is waiting: the session is another account's now. */
const accountChanged = () => server.waiting.shift()?.({ ok: false, error: "account_changed" });

/** Focused on its heading, described by the paragraph with `added` at its end, and no alert besides. */
function expectReadFromHeading(focused: Element | null, added: string) {
  const heading = screen.getByRole("heading", { name: "This tab is out of date" });
  expect(focused).toBe(heading);
  expect(document.activeElement).toBe(heading);
  expect(screen.getByRole("heading", { name: "This tab is out of date", description: `${PARAGRAPH}${added}` })).toBe(heading);
  expect(document.querySelector('[role="alert"]')).toBeNull();
}

beforeEach(() => {
  server.waiting.length = 0;
});

describe("the out-of-date notice in place of Settings", () => {
  it('after "Sign out everywhere" in its sheet: focus is on its heading from the task that puts it up, and it says no device was signed out', async () => {
    const user = userEvent.setup();
    draw();
    await user.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    const sheet = [...document.querySelectorAll("dialog")].find((dialog) => dialog.open)!;
    await user.click(within(sheet).getByRole("button", { name: "Sign out everywhere" }));
    expect(sheet.contains(document.activeElement)).toBe(true);
    expect(server.waiting).toHaveLength(1);
    expectReadFromHeading(await focusWhenGone(sheet, accountChanged), " No device was signed out.");
  });

  it('after the "Don\'t analyze new items" switch, outside any sheet: the same, with nothing added', async () => {
    const user = userEvent.setup();
    draw();
    const setting = screen.getByRole("switch");
    await user.click(setting);
    expect(document.activeElement).toBe(setting);
    expect(server.waiting).toHaveLength(1);
    expectReadFromHeading(await focusWhenGone(setting, accountChanged), "");
  });
});
