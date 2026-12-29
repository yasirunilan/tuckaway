import { fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SaveProvider } from "../save-provider";
import { SettingsLoading, SettingsScreen } from "./settings-screen";

// "Sign out" in Settings: a plain form post that clears this device as it
// leaves (threat 106), and has the share worker empty what this phone keeps
// for the account, which goes on once the page is gone (USE-389; in a browser:
// tests/built/sign-out-empties.test.ts).

const steps = vi.hoisted((): string[] => []);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("@/lib/import/writer", () => ({ markSignedOut: (now: number) => steps.push(`mark ${typeof now}`) }));
vi.mock("@/lib/import/manifest", async (original) => ({ ...(await original<typeof import("@/lib/import/manifest")>()), clearAllImportRecords: async () => void steps.push("clear") }));
vi.mock("@/lib/share/sign-out", () => ({ emptyKept: async (account: string | null) => void steps.push(`empty ${account}`) }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";

function pressSignOut() {
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Sign out" });
  expect(button.form?.getAttribute("action")).toBe("/api/sign-out");
  expect(button.form?.method).toBe("post");
  // The post itself isn't sent here. Nothing on the page holds it back.
  expect(fireEvent.submit(button.form!)).toBe(true);
}

beforeEach(() => {
  steps.length = 0;
});

describe("Sign out", () => {
  it("leaves at once, with the marker set first, this device's import records cleared, and the share worker asked to empty this account", () => {
    render(
      createElement(
        SaveProvider,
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
          limits: { items: 3, itemsMax: 500, itemsToday: 1, itemsPerDay: 50, importCap: 40, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-06T00:00:00.000Z" },
          importOnDevice: false,
        }),
      ),
    );
    pressSignOut();
    expect(steps).toEqual(["mark number", "clear", `empty ${OWNER}`]);
  });

  it("does the same while the page is read, for the account this phone remembers", () => {
    render(createElement(SaveProvider, null, createElement(SettingsLoading)));
    pressSignOut();
    expect(steps).toEqual(["mark number", "clear", "empty null"]);
  });
});
